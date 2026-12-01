import { Router } from "express";
import { getStore } from "../store.js";
import { search } from "../search.js";

export const searchRouter = Router();

searchRouter.get("/search", (req, res, next) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    if (q.trim() === "") return res.json({ hits: [] });

    const store = getStore();

    // The project filter takes a slug or a GUID, like every other route; an
    // unknown one is a 404 rather than a silent search of every board.
    let projectId: string | undefined;
    if (typeof req.query.project === "string" && req.query.project !== "") {
      const project = store.getProject(req.query.project);
      if (!project) return res.status(404).json({ error: "project not found" });
      projectId = project.id;
    }

    const result = search(store, {
      q,
      projectId,
      columnId: typeof req.query.column === "string" ? req.query.column : undefined,
      since: typeof req.query.since === "string" ? req.query.since : undefined,
      until: typeof req.query.until === "string" ? req.query.until : undefined,
      limit: typeof req.query.limit === "string" ? Number(req.query.limit) : undefined,
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});
