import { Router } from "express";
import { getStore } from "../store.js";
import { isValidSlug } from "../slug.js";

export const projectsRouter = Router();

projectsRouter.get("/", (_req, res) => {
  res.json(getStore().listProjects());
});

projectsRouter.post("/", (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  if (!name) return res.status(400).json({ error: "name is required" });
  const slug = String(req.body?.slug ?? "").trim();
  if (!isValidSlug(slug)) {
    return res.status(400).json({
      error:
        "slug must match ^[a-z0-9][a-z0-9-]*$, be non-reserved, and is required",
    });
  }
  const project = getStore().createProject(name, slug);
  if (!project) return res.status(409).json({ error: "slug already in use" });
  res.status(201).json(project);
});

projectsRouter.patch("/:id", (req, res) => {
  const name = req.body?.name;
  if (typeof name !== "string" || !name.trim()) {
    return res.status(400).json({ error: "name is required" });
  }
  const updated = getStore().renameProject(req.params.id, name.trim());
  if (!updated) return res.status(404).json({ error: "project not found" });
  res.json(updated);
});

projectsRouter.post("/:id/complete", (req, res) => {
  const updated = getStore().completeProject(req.params.id);
  if (!updated) return res.status(404).json({ error: "project not found" });
  res.json(updated);
});

projectsRouter.post("/:id/reopen", (req, res) => {
  const updated = getStore().reopenProject(req.params.id);
  if (!updated) return res.status(404).json({ error: "project not found" });
  res.json(updated);
});

projectsRouter.delete("/:id", (req, res) => {
  const ok = getStore().deleteProject(req.params.id);
  if (!ok) return res.status(404).json({ error: "project not found" });
  res.status(204).end();
});

projectsRouter.get("/:id/board", (req, res) => {
  const board = getStore().getBoard(req.params.id);
  if (!board) return res.status(404).json({ error: "project not found" });
  res.json(board);
});

// The claimable frontier. `pool` and `closed` override the default
// positional anchors (first column, last column) for a board whose flow does
// not run left to right; each takes a column id or title.
projectsRouter.get("/:id/ready", (req, res) => {
  const anchors: { pool?: string; closed?: string } = {};
  if (typeof req.query.pool === "string") anchors.pool = req.query.pool;
  if (typeof req.query.closed === "string") anchors.closed = req.query.closed;
  const result = getStore().ready(req.params.id, anchors);
  if (result === null) return res.status(404).json({ error: "project not found" });
  if ("bad" in result) {
    return res
      .status(400)
      .json({ error: `no column matches "${result.bad}" on this board` });
  }
  res.json(result);
});
