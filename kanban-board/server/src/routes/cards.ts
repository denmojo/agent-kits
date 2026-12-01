import { Router } from "express";
import { BlankDescriptionRefusedError, getStore } from "../store.js";
import type { DepFailure, TransferFailure, UpdateCardPatch } from "../store.js";

export const cardsRouter = Router({ mergeParams: true });

cardsRouter.get("/:id", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  // projectId comes from req.project (set by resolveProjectParam middleware):
  // Express re-derives req.params.projectId from the raw URL for mergeParams
  // sub-routers, clobbering any rewrite, so we read the stashed project.
  const card = getStore().getCardDetail(req.project!.id, id);
  if (!card) return res.status(404).json({ error: "card not found" });
  res.json(card);
});

cardsRouter.post("/", (req, res) => {
  const projectId = req.project!.id;
  const columnId = String(req.body?.columnId ?? "");
  const title = String(req.body?.title ?? "").trim();
  const description = String(req.body?.description ?? "");
  if (!columnId || !title) {
    return res.status(400).json({ error: "columnId and title are required" });
  }
  const result = getStore().createCard(projectId, columnId, title, description);
  if (result === "no-column") {
    return res.status(400).json({ error: "column not found" });
  }
  res.status(201).json(result);
});

cardsRouter.patch("/:id", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  const patch: UpdateCardPatch = {};
  if (typeof req.body?.title === "string" && req.body.title.trim()) {
    patch.title = req.body.title.trim();
  }
  if (typeof req.body?.description === "string") {
    patch.description = req.body.description;
  }
  if (typeof req.body?.columnId === "string") {
    patch.columnId = req.body.columnId;
  }
  if (typeof req.body?.order === "number") {
    patch.order = req.body.order;
  }
  if (req.body?.force === true) {
    patch.force = true;
  }
  try {
    const updated = getStore().updateCard(
      req.project!.id,
      req.project!.slug,
      id,
      patch,
    );
    if (!updated) return res.status(404).json({ error: "card not found" });
    res.json(updated);
  } catch (err) {
    if (err instanceof BlankDescriptionRefusedError) {
      return res.status(400).json({ error: err.message });
    }
    throw err;
  }
});

cardsRouter.delete("/:id", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  const force = req.query.force === "true";
  const result = getStore().deleteCard(
    req.project!.id,
    req.project!.slug,
    id,
    force,
  );
  if (result === false) return res.status(404).json({ error: "card not found" });
  if (result !== true) {
    return res.status(409).json({
      error:
        `refusing to delete: ${result.blocked.length} card(s) still depend on this one (` +
        result.blocked.map((d) => d.ticket).join(", ") +
        "). Remove the dependencies or pass --force.",
      dependents: result.blocked,
    });
  }
  res.status(204).end();
});

// ---- cross-board transfer -----------------------------------------

cardsRouter.post("/:id/transfer", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  const toProject = String(req.body?.toProject ?? "").trim();
  if (!toProject) {
    return res.status(400).json({ error: "toProject is required" });
  }
  const column =
    typeof req.body?.column === "string" && req.body.column.trim()
      ? String(req.body.column).trim()
      : undefined;
  const result = getStore().transferCard(
    req.project!.id,
    id,
    toProject,
    column,
    req.body?.force === true,
  );
  if (!result) return res.status(404).json({ error: "project not found" });
  if (result.ok) return res.json(result);
  return res
    .status(transferStatus(result))
    .json({ error: transferMessage(result), ...transferDetail(result) });
});

function transferStatus(failure: TransferFailure): number {
  switch (failure.reason) {
    case "no-card":
    case "no-target":
      return 404;
    case "no-column":
      return 400;
    default:
      return 409;
  }
}

function transferMessage(failure: TransferFailure): string {
  switch (failure.reason) {
    case "no-card":
      return `card not found: ${failure.key}`;
    case "no-target":
      return `no such project: ${failure.key}`;
    case "same-project":
      return "that card is already on this board";
    case "no-column":
      return (
        `no column matches "${failure.key}" on the target board. Columns there: ` +
        (failure.titles.length
          ? failure.titles.map((t) => `"${t}"`).join(", ")
          : "(none)")
      );
    case "deps": {
      const refs = [...failure.blockers, ...failure.dependents].map((d) => d.ticket);
      return (
        `refusing to move: the card carries ${refs.length} dependency relation(s) that do not cross boards (` +
        refs.join(", ") +
        "). Remove them or pass --force to drop them."
      );
    }
  }
}

function transferDetail(failure: TransferFailure): Record<string, unknown> {
  if (failure.reason === "no-column") return { titles: failure.titles };
  if (failure.reason === "deps") {
    return { blockers: failure.blockers, dependents: failure.dependents };
  }
  return {};
}

// ---- dependencies -------------------------------------------------

cardsRouter.get("/:id/deps", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  const deps = getStore().listDeps(req.project!.id, id);
  if (!deps) return res.status(404).json({ error: "card not found" });
  res.json(deps);
});

cardsRouter.post("/:id/deps", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  const blockedBy = String(req.body?.blockedBy ?? "").trim();
  if (!blockedBy) {
    return res.status(400).json({ error: "blockedBy is required" });
  }
  const result = getStore().addDep(req.project!.id, id, blockedBy);
  if (!result) return res.status(404).json({ error: "project not found" });
  if (result.ok) return res.status(201).json(result.dep);
  return res.status(depStatus(result)).json({ error: depMessage(result) });
});

cardsRouter.delete("/:id/deps/:blockerId", (req, res) => {
  const { id, blockerId } = req.params as unknown as {
    id: string;
    blockerId: string;
  };
  const result = getStore().removeDep(req.project!.id, id, blockerId);
  if (!result) return res.status(404).json({ error: "project not found" });
  if (result.ok) return res.status(204).end();
  return res.status(depStatus(result)).json({ error: depMessage(result) });
});

/**
 * A missing card is a 404, a request that contradicts itself (self-reference,
 * a cycle, unlinking an edge that was never there) is a 409: the board is
 * fine, the asked-for state is the impossible part.
 */
function depStatus(failure: DepFailure): number {
  return failure.reason === "no-card" || failure.reason === "no-blocker"
    ? 404
    : 409;
}

function depMessage(failure: DepFailure): string {
  switch (failure.reason) {
    case "no-card":
      return `card not found: ${failure.key}`;
    case "no-blocker":
      return `blocker card not found on this board: ${failure.key}`;
    case "self":
      return "a card cannot block itself";
    case "cycle":
      return `that would close a dependency cycle: ${failure.chain.join(" -> ")}`;
    case "not-linked":
      return "no such dependency to remove";
  }
}

cardsRouter.get("/:id/versions", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  const versions = getStore().listVersions(req.project!.id, id);
  if (versions === null) {
    return res.status(404).json({ error: "card not found" });
  }
  res.json(versions);
});

cardsRouter.post("/:id/restore", (req, res) => {
  const { id } = req.params as unknown as { id: string };
  const rawVersion = req.body?.version;
  let version: number | undefined;
  if (rawVersion !== undefined && rawVersion !== null) {
    version = Number(rawVersion);
    if (!Number.isInteger(version) || version < 1) {
      return res
        .status(400)
        .json({ error: "version must be a positive integer" });
    }
  }
  const restored = getStore().restoreCard(req.project!.id, id, version);
  if (!restored) {
    return res.status(404).json({ error: "card or version not found" });
  }
  res.json(restored);
});
