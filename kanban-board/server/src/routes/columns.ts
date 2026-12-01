import { Router } from "express";
import { getStore } from "../store.js";

export const columnsRouter = Router({ mergeParams: true });

columnsRouter.post("/", (req, res) => {
  // Canonical projectId from req.project (set by the resolveProjectParam
  // middleware); req.params.projectId is the raw slug-or-GUID from the URL and
  // is NOT rewritten for mergeParams sub-routers.
  const projectId = req.project!.id;
  const title = String(req.body?.title ?? "").trim();
  if (!title) return res.status(400).json({ error: "title is required" });

  // Optional 0-based insertion point. Omitted = append to the end.
  const rawPosition = req.body?.position;
  let position: number | undefined;
  if (rawPosition !== undefined && rawPosition !== null) {
    position = Number(rawPosition);
    if (!Number.isInteger(position) || position < 0) {
      return res
        .status(400)
        .json({ error: "position must be a non-negative integer" });
    }
  }

  const col = getStore().createColumn(projectId, title, position);
  res.status(201).json(col);
});

columnsRouter.patch("/:id", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  const projectId = req.project!.id;

  // title is optional; when present it must be a non-empty string.
  const hasTitle = req.body?.title !== undefined && req.body?.title !== null;
  let title: string | undefined;
  if (hasTitle) {
    if (typeof req.body.title !== "string" || !req.body.title.trim()) {
      return res.status(400).json({ error: "title must be a non-empty string" });
    }
    title = req.body.title.trim();
  }

  // order is optional; when present it must be a non-negative integer.
  const rawOrder = req.body?.order;
  let order: number | undefined;
  if (rawOrder !== undefined && rawOrder !== null) {
    order = Number(rawOrder);
    if (!Number.isInteger(order) || order < 0) {
      return res
        .status(400)
        .json({ error: "order must be a non-negative integer" });
    }
  }

  if (title === undefined && order === undefined) {
    return res.status(400).json({ error: "nothing to update" });
  }

  const updated = getStore().updateColumn(projectId, id, { title, order });
  if (!updated) return res.status(404).json({ error: "column not found" });
  res.json(updated);
});

columnsRouter.delete("/:id", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  const ok = getStore().deleteColumn(req.project!.id, id);
  if (!ok) return res.status(404).json({ error: "column not found" });
  res.status(204).end();
});
