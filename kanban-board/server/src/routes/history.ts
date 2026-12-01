import { Router } from "express";
import { getStore } from "../store.js";

export const historyRouter = Router({ mergeParams: true });

historyRouter.get("/projects/:projectId/history", (req, res) => {
  const store = getStore();
  const cardId =
    typeof req.query.cardId === "string" ? req.query.cardId : undefined;
  const type = typeof req.query.type === "string" ? req.query.type : undefined;
  const since =
    typeof req.query.since === "string" ? req.query.since : undefined;
  const limit =
    typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;

  const events = store.history(req.params.projectId, {
    cardId,
    type,
    since,
    limit,
  });
  if (events === null) {
    return res.status(404).json({ error: "project not found" });
  }
  res.json(events);
});

historyRouter.get("/projects/:projectId/cards/:cardId/history", (req, res) => {
  const store = getStore();
  // Resolve ticket ids and GUIDs, including for deleted cards (via the
  // before-image table); an unresolvable key falls back to the raw param so
  // old GUID references keep working.
  const cardId = store.resolveHistoryCardId(
    req.params.projectId,
    req.params.cardId,
  );
  const events = store.history(req.params.projectId, { cardId });
  if (events === null) {
    return res.status(404).json({ error: "project not found" });
  }
  res.json(events);
});
