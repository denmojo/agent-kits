import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BlankDescriptionRefusedError, Store } from "./store.js";
import type { TransferResult } from "./store.js";
import type { Card, Project } from "./types.js";

let store: Store;

beforeEach(() => {
  store = new Store({ dbPath: ":memory:" });
});

afterEach(() => {
  store.close();
});

function seed(): { project: Project; todo: string; done: string; card: Card } {
  const project = store.createProject("Kanban Devtool", "kdev")!;
  const board = store.getBoard("kdev")!;
  const todo = board.columns[0].id;
  const done = board.columns[board.columns.length - 1].id;
  const card = store.createCard(
    project.id,
    todo,
    "First card",
    "original description",
  ) as Card;
  return { project, todo, done, card };
}

describe("projects", () => {
  it("creates a project with four default columns and nextTicket 1", () => {
    const project = store.createProject("Kanban Devtool", "kdev");
    expect(project).not.toBeNull();
    const board = store.getBoard("kdev")!;
    expect(board.columns.map((c) => c.title)).toEqual([
      "To Do",
      "In Progress",
      "On Hold",
      "Done",
    ]);
    expect(board.nextTicket).toBe(1);
  });

  it("refuses a duplicate slug", () => {
    store.createProject("One", "kdev");
    expect(store.createProject("Two", "kdev")).toBeNull();
  });

  it("resolves projects by slug and by GUID", () => {
    const p = store.createProject("One", "kdev")!;
    expect(store.getProject("kdev")?.id).toBe(p.id);
    expect(store.getProject(p.id)?.slug).toBe("kdev");
    expect(store.getProject("nope")).toBeNull();
  });

  it("complete sets completedAt, reopen clears it, events survive deletion", () => {
    const p = store.createProject("One", "kdev")!;
    expect(store.completeProject("kdev")?.completedAt).toBeTruthy();
    expect(store.reopenProject("kdev")?.completedAt).toBeNull();
    expect(store.deleteProject("kdev")).toBe(true);
    // Events outlive the project (no FK, no purge).
    const events = store.history(p.id, {});
    expect(events).toBeNull(); // project row gone, key no longer resolves
    const legacy = store.toLegacyObject();
    expect(legacy.events.some((e) => e.type === "project.deleted")).toBe(true);
    expect(legacy.events.some((e) => e.type === "project.created")).toBe(true);
  });

  it("lists lastModified as the newest event, bumped by card work", () => {
    const { project, card, done } = seed();
    const before = store.listProjects().find((p) => p.id === project.id)!;
    const created = store
      .history(project.id, { type: "card.created" })!
      .find((e) => e.cardId === card.id)!;
    expect(before.lastModified).toBe(created.at);

    store.updateCard(project.id, "kdev", card.id, { columnId: done });
    const after = store.listProjects().find((p) => p.id === project.id)!;
    expect(after.lastModified >= before.lastModified).toBe(true);
    const moved = store.history(project.id, { type: "card.moved" })!.at(0)!;
    expect(after.lastModified).toBe(moved.at);
  });

  it("falls back to createdAt when a project has no events", () => {
    const p = store.createProject("One", "kdev")!;
    // Import the board into a fresh store with an empty event log: nothing to
    // take MAX(at) from, so the tile must fall back to the creation time.
    const empty = new Store({ dbPath: ":memory:" });
    empty.importLegacy({
      projects: [p],
      boards: { [p.id]: store.getBoard(p.id)! },
      events: [],
    });
    expect(empty.listProjects()[0].lastModified).toBe(p.createdAt);
    empty.close();
  });
});

describe("cards", () => {
  it("assigns sequential ticket numbers", () => {
    const { project, todo } = seed();
    const b = store.createCard(project.id, todo, "Second", "") as Card;
    const c = store.createCard(project.id, todo, "Third", "") as Card;
    expect([b.number, c.number]).toEqual([2, 3]);
    expect(store.getBoard("kdev")!.nextTicket).toBe(4);
  });

  it("resolves ticket id, bare number, and GUID; rejects wrong prefix", () => {
    const { card } = seed();
    expect(store.getCardDetail("kdev", "kdev-1")?.id).toBe(card.id);
    expect(store.getCardDetail("kdev", "1")?.id).toBe(card.id);
    expect(store.getCardDetail("kdev", card.id)?.ticket).toBe("kdev-1");
    expect(store.getCardDetail("kdev", "mshop-1")).toBeNull();
    expect(store.getCardDetail("kdev", "kdev-999")).toBeNull();
  });

  it("refuses to create a card with a blank title (engine CHECK)", () => {
    const { project, todo } = seed();
    expect(() => store.createCard(project.id, todo, "   ", "")).toThrow();
  });

  it("move appends to the target column and compacts the source", () => {
    const { project, todo, done } = seed();
    const b = store.createCard(project.id, todo, "Second", "") as Card;
    store.createCard(project.id, done, "Parked", "");
    const moved = store.updateCard(project.id, "kdev", "kdev-1", {
      columnId: done,
    })!;
    expect(moved.columnId).toBe(done);
    expect(moved.order).toBe(1); // appended after "Parked"
    const board = store.getBoard("kdev")!;
    const source = board.cards.filter((c) => c.columnId === todo);
    expect(source.map((c) => c.id)).toEqual([b.id]);
    expect(source[0].order).toBe(0); // compacted
  });

  it("delete compacts the column and records a before-image", () => {
    const { project, todo } = seed();
    const b = store.createCard(project.id, todo, "Second", "") as Card;
    expect(store.deleteCard(project.id, "kdev", "kdev-1")).toBe(true);
    const board = store.getBoard("kdev")!;
    expect(board.cards.map((c) => c.id)).toEqual([b.id]);
    expect(board.cards[0].order).toBe(0);
    const versions = store.listVersions("kdev", "kdev-1")!;
    expect(versions[0].op).toBe("delete");
    expect(versions[0].description).toBe("original description");
  });
});

describe("blank-description guard", () => {
  it("refuses blanking a non-empty description", () => {
    const { project } = seed();
    expect(() =>
      store.updateCard(project.id, "kdev", "kdev-1", { description: "" }),
    ).toThrow(BlankDescriptionRefusedError);
    expect(store.getCardDetail("kdev", "kdev-1")!.description).toBe(
      "original description",
    );
  });

  it("refuses whitespace-only replacements too", () => {
    const { project } = seed();
    expect(() =>
      store.updateCard(project.id, "kdev", "kdev-1", { description: "  \n " }),
    ).toThrow(BlankDescriptionRefusedError);
  });

  it("allows blanking with force, and clears the flag afterwards", () => {
    const { project } = seed();
    const updated = store.updateCard(project.id, "kdev", "kdev-1", {
      description: "",
      force: true,
    })!;
    expect(updated.description).toBe("");
    // Refill, then verify the force flag did not leak past its transaction.
    store.updateCard(project.id, "kdev", "kdev-1", { description: "refilled" });
    expect(() =>
      store.updateCard(project.id, "kdev", "kdev-1", { description: "" }),
    ).toThrow(BlankDescriptionRefusedError);
  });

  it("allows writing a first description onto an empty card", () => {
    const { project, todo } = seed();
    store.createCard(project.id, todo, "Empty card", "");
    const updated = store.updateCard(project.id, "kdev", "kdev-2", {
      description: "now filled",
    })!;
    expect(updated.description).toBe("now filled");
  });
});

describe("versions and restore", () => {
  it("one combined patch writes exactly one before-image", () => {
    const { project } = seed();
    store.updateCard(project.id, "kdev", "kdev-1", {
      title: "Renamed",
      description: "changed",
    });
    const versions = store.listVersions("kdev", "kdev-1")!;
    expect(versions).toHaveLength(1);
    expect(versions[0].title).toBe("First card");
    expect(versions[0].description).toBe("original description");
  });

  it("order-only changes write no before-image", () => {
    const { project } = seed();
    store.updateCard(project.id, "kdev", "kdev-1", { order: 5 });
    expect(store.listVersions("kdev", "kdev-1")).toHaveLength(0);
  });

  it("restores the latest before-image by default", () => {
    const { project } = seed();
    store.updateCard(project.id, "kdev", "kdev-1", { description: "v2" });
    store.updateCard(project.id, "kdev", "kdev-1", { description: "v3" });
    const restored = store.restoreCard("kdev", "kdev-1")!;
    expect(restored.description).toBe("v2"); // before-image of the last change
  });

  it("restores a specific version", () => {
    const { project } = seed();
    store.updateCard(project.id, "kdev", "kdev-1", { description: "v2" });
    store.updateCard(project.id, "kdev", "kdev-1", { description: "v3" });
    const versions = store.listVersions("kdev", "kdev-1")!;
    const oldest = versions[versions.length - 1].seq;
    const restored = store.restoreCard("kdev", "kdev-1", oldest)!;
    expect(restored.description).toBe("original description");
    expect(store.restoreCard("kdev", "kdev-1", 9999)).toBeNull();
  });

  it("resurrects a deleted card with its id and number, into its last column", () => {
    const { project, card } = seed();
    store.deleteCard(project.id, "kdev", "kdev-1");
    const restored = store.restoreCard("kdev", "kdev-1")!;
    expect(restored.id).toBe(card.id);
    expect(restored.number).toBe(1);
    expect(restored.ticket).toBe("kdev-1");
    expect(restored.description).toBe("original description");
    expect(restored.columnTitle).toBe("To Do");
    // Ticket numbering continues past the resurrected card.
    expect(store.getBoard("kdev")!.nextTicket).toBe(2);
  });

  it("resurrects into the first column when the original column is gone", () => {
    const { project, done } = seed();
    const parked = store.createCard(project.id, done, "Parked", "x") as Card;
    store.deleteColumn(project.id, done);
    const restored = store.restoreCard("kdev", parked.id)!;
    expect(restored.columnTitle).toBe("To Do");
    expect(restored.title).toBe("Parked");
  });

  it("emits card.restored events", () => {
    const { project } = seed();
    store.updateCard(project.id, "kdev", "kdev-1", { description: "v2" });
    store.restoreCard("kdev", "kdev-1");
    const events = store.history("kdev", { type: "card.restored" })!;
    expect(events).toHaveLength(1);
    expect(events[0].data.resurrected).toBe(false);
  });
});

describe("columns", () => {
  it("inserts at a position and shifts the rest", () => {
    const { project } = seed();
    const col = store.createColumn(project.id, "Blocked", 1);
    expect(col.order).toBe(1);
    const board = store.getBoard("kdev")!;
    expect(board.columns.map((c) => c.title)).toEqual([
      "To Do",
      "Blocked",
      "In Progress",
      "On Hold",
      "Done",
    ]);
  });

  it("moves a column and keeps orders contiguous", () => {
    const { project } = seed();
    const board = store.getBoard("kdev")!;
    const done = board.columns[board.columns.length - 1];
    store.updateColumn(project.id, done.id, { order: 0 });
    const after = store.getBoard("kdev")!;
    expect(after.columns.map((c) => c.title)).toEqual([
      "Done",
      "To Do",
      "In Progress",
      "On Hold",
    ]);
    expect(after.columns.map((c) => c.order)).toEqual([0, 1, 2, 3]);
  });

  it("delete cascades to cards and captures their before-images", () => {
    const { project, todo } = seed();
    store.createCard(project.id, todo, "Second", "also doomed");
    expect(store.deleteColumn(project.id, todo)).toBe(true);
    expect(store.getBoard("kdev")!.cards).toHaveLength(0);
    const v1 = store.listVersions("kdev", "kdev-1")!;
    const v2 = store.listVersions("kdev", "kdev-2")!;
    expect(v1[0].op).toBe("delete");
    expect(v2[0].description).toBe("also doomed");
  });
});

describe("history", () => {
  it("filters by type, cardId, and limit, newest first", () => {
    const { project, card, done } = seed();
    store.updateCard(project.id, "kdev", "kdev-1", { title: "Renamed" });
    store.updateCard(project.id, "kdev", "kdev-1", { columnId: done });
    const all = store.history("kdev", {})!;
    expect(all.length).toBeGreaterThanOrEqual(4); // project.created, card.created, renamed, moved
    const renames = store.history("kdev", { type: "card.renamed" })!;
    expect(renames).toHaveLength(1);
    const byCard = store.history("kdev", { cardId: card.id })!;
    expect(byCard.every((e) => e.cardId === card.id)).toBe(true);
    const limited = store.history("kdev", { limit: 2 })!;
    expect(limited).toHaveLength(2);
  });
});

describe("legacy import round-trip", () => {
  it("imports a legacy object and exports it back identically", () => {
    const legacy = {
      projects: [
        {
          id: "p1",
          slug: "kdev",
          name: "Kanban",
          createdAt: "2026-05-28T00:00:00.000Z",
          completedAt: null,
        },
      ],
      boards: {
        p1: {
          nextTicket: 3,
          columns: [
            { id: "c1", title: "To Do", order: 0 },
            { id: "c2", title: "Done", order: 1 },
          ],
          cards: [
            {
              id: "k1",
              number: 1,
              columnId: "c1",
              title: "A",
              description: "alpha",
              order: 0,
              createdAt: "2026-05-28T01:00:00.000Z",
              updatedAt: "2026-05-28T01:00:00.000Z",
            },
            {
              id: "k2",
              number: 2,
              columnId: "c2",
              title: "B",
              description: "",
              order: 0,
              createdAt: "2026-05-28T02:00:00.000Z",
              updatedAt: "2026-05-28T02:30:00.000Z",
            },
          ],
        },
      },
      events: [
        {
          id: "e1",
          at: "2026-05-28T01:00:00.000Z",
          projectId: "p1",
          type: "card.created" as const,
          cardId: "k1",
          columnId: "c1",
          data: { title: "A" },
        },
        {
          id: "e2",
          at: "2026-05-28T03:00:00.000Z",
          projectId: "gone-project",
          type: "project.deleted" as const,
          data: { name: "Old" },
        },
      ],
    };
    store.importLegacy(legacy);
    const out = store.toLegacyObject();
    expect(out.projects).toEqual(legacy.projects);
    expect(out.boards.p1.nextTicket).toBe(3);
    expect(out.boards.p1.columns).toEqual(legacy.boards.p1.columns);
    expect(
      [...out.boards.p1.cards].sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual(legacy.boards.p1.cards);
    expect([...out.events].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      legacy.events,
    );
    // Imported cards carry no synthetic history.
    expect(store.listVersions("kdev", "kdev-1")).toHaveLength(0);
    // And the constraints are live on imported data.
    expect(() =>
      store.updateCard("p1", "kdev", "kdev-1", { description: " " }),
    ).toThrow(BlankDescriptionRefusedError);
  });

  it("rejects a duplicate ticket number at the engine", () => {
    expect(() =>
      store.importLegacy({
        projects: [
          {
            id: "p1",
            slug: "kdev",
            name: "Kanban",
            createdAt: "2026-05-28T00:00:00.000Z",
            completedAt: null,
          },
        ],
        boards: {
          p1: {
            nextTicket: 2,
            columns: [{ id: "c1", title: "To Do", order: 0 }],
            cards: [
              {
                id: "k1",
                number: 1,
                columnId: "c1",
                title: "A",
                description: "",
                order: 0,
                createdAt: "x",
                updatedAt: "x",
              },
              {
                id: "k2",
                number: 1,
                columnId: "c1",
                title: "B",
                description: "",
                order: 1,
                createdAt: "x",
                updatedAt: "x",
              },
            ],
          },
        },
        events: [],
      }),
    ).toThrow();
  });
});

describe("search schema", () => {
  it("indexes a new card into cards_fts", () => {
    seed();
    expect(store.searchLexical({ query: "First", limit: 10 })).toHaveLength(1);
  });

  it("reindexes fts when a card's title changes", () => {
    const { project, card } = seed();
    store.updateCard(project.id, "kdev", card.id, { title: "Renamed widget" });
    expect(store.searchLexical({ query: "Renamed", limit: 10 })).toHaveLength(1);
    expect(store.searchLexical({ query: "First", limit: 10 })).toHaveLength(0);
  });

  it("drops a deleted card from cards_fts", () => {
    const { project, card } = seed();
    store.deleteCard(project.id, "kdev", card.id);
    expect(store.searchLexical({ query: "First", limit: 10 })).toHaveLength(0);
  });

});

describe("search primitives", () => {
  it("scopes lexical search to a project", () => {
    seed();
    const other = store.createProject("Other", "oth")!;
    const board = store.getBoard("oth")!;
    store.createCard(other.id, board.columns[0].id, "First card", "elsewhere");

    expect(store.searchLexical({ query: "First", limit: 10 })).toHaveLength(2);
    expect(
      store.searchLexical({ query: "First", projectId: other.id, limit: 10 }),
    ).toHaveLength(1);
  });

  it("returns display details for a set of card ids", () => {
    const { card } = seed();
    const hit = store.searchHitDetails([card.id]).get(card.id)!;
    expect(hit.ticket).toBe("kdev-1");
    expect(hit.projectSlug).toBe("kdev");
    expect(hit.columnTitle).toBe("To Do");
    expect(hit.title).toBe("First card");
  });

  // A bare `until=YYYY-MM-DD` compares lexicographically less than every
  // `YYYY-MM-DDTHH:MM:SSZ` timestamp on the same day, so an unnormalized
  // comparison drops every card updated that day -- the disaster-recovery
  // reader almost always wants "through the end of that day", not "before
  // midnight at its start".
  it("normalizes a bare until date to end-of-day so cards updated that day are included", () => {
    const { card } = seed();
    const today = card.updatedAt.slice(0, 10);
    expect(store.cardsInScope({ until: today }).map((c) => c.cardId)).toContain(
      card.id,
    );
  });

  it("still excludes a card updated after a full ISO until timestamp", () => {
    const { card } = seed();
    const before = new Date(new Date(card.updatedAt).getTime() - 1000).toISOString();
    expect(
      store.cardsInScope({ until: before }).map((c) => c.cardId),
    ).not.toContain(card.id);
  });

  it("still includes a card updated at or before a full ISO until timestamp", () => {
    const { card } = seed();
    const after = new Date(new Date(card.updatedAt).getTime() + 1000).toISOString();
    expect(store.cardsInScope({ until: after }).map((c) => c.cardId)).toContain(
      card.id,
    );
  });
});

describe("fts backfill on reopen", () => {
  // cards_fts is an external-content FTS5 table: COUNT(*) on it reads through
  // to the content table (`cards`), so it can never be used to detect an
  // empty index. These tests reproduce the real upgrade path: a database
  // that already has cards but whose FTS index (and its sync triggers) does
  // not exist yet, the shape a pre-existing production database is in the
  // moment `CREATE VIRTUAL TABLE IF NOT EXISTS cards_fts` first runs against
  // it. A temp *file* database is required (not :memory:) because the
  // scenario depends on closing and reopening the same on-disk database.
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "kdev-fts-test-"));
    dbPath = path.join(dir, "kanban.db");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function stripFtsIndex(dbFile: string): void {
    const db = new DatabaseSync(dbFile);
    db.exec(`
      DROP TRIGGER IF EXISTS trg_cards_fts_insert;
      DROP TRIGGER IF EXISTS trg_cards_fts_delete;
      DROP TRIGGER IF EXISTS trg_cards_fts_update;
      DROP TABLE IF EXISTS cards_fts;
      DELETE FROM meta WHERE key = 'fts_built';
    `);
    db.close();
  }

  it("backfills a pre-existing database whose FTS index doesn't exist yet", () => {
    const seedStore = new Store({ dbPath });
    const project = seedStore.createProject("Kanban Devtool", "kdev")!;
    const board = seedStore.getBoard("kdev")!;
    seedStore.createCard(project.id, board.columns[0].id, "First card", "original description");
    seedStore.createCard(project.id, board.columns[0].id, "Second card", "another one");
    seedStore.createCard(project.id, board.columns[0].id, "Third card", "yet another");
    seedStore.close();

    stripFtsIndex(dbPath);

    const reopened = new Store({ dbPath });
    try {
      expect(reopened.searchLexical({ query: "First", limit: 10 })).toHaveLength(1);
      expect(reopened.searchLexical({ query: "Second", limit: 10 })).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });

  it("does not rebuild twice, and does not corrupt or empty the index on a second reopen", () => {
    const seedStore = new Store({ dbPath });
    const project = seedStore.createProject("Kanban Devtool", "kdev")!;
    const board = seedStore.getBoard("kdev")!;
    seedStore.createCard(project.id, board.columns[0].id, "First card", "original description");
    seedStore.close();

    stripFtsIndex(dbPath);

    const firstReopen = new Store({ dbPath });
    expect(firstReopen.searchLexical({ query: "First", limit: 10 })).toHaveLength(1);
    firstReopen.close();

    const secondReopen = new Store({ dbPath });
    try {
      expect(secondReopen.searchLexical({ query: "First", limit: 10 })).toHaveLength(1);
    } finally {
      secondReopen.close();
    }
  });
});

describe("dependencies", () => {
  function seedThree() {
    const project = store.createProject("Kanban Devtool", "kdev")!;
    const board = store.getBoard("kdev")!;
    const ids = board.columns.map((c) => c.id);
    const [todo, doing] = ids;
    const done = ids[ids.length - 1];
    const a = store.createCard(project.id, todo, "A", "") as Card;
    const b = store.createCard(project.id, todo, "B", "") as Card;
    const c = store.createCard(project.id, todo, "C", "") as Card;
    return { project, todo, doing, done, a, b, c };
  }

  it("records a blocked-by edge and reads it back from both ends", () => {
    seedThree();
    const result = store.addDep("kdev", "kdev-1", "kdev-2");
    expect(result?.ok).toBe(true);

    const forward = store.listDeps("kdev", "kdev-1")!;
    expect(forward.blockers.map((d) => d.ticket)).toEqual(["kdev-2"]);
    expect(forward.blockers[0].closed).toBe(false);
    expect(forward.blockers[0].columnTitle).toBe("To Do");
    expect(forward.dependents).toEqual([]);

    const back = store.listDeps("kdev", "kdev-2")!;
    expect(back.dependents.map((d) => d.ticket)).toEqual(["kdev-1"]);
    expect(back.blockers).toEqual([]);
  });

  it("re-adding an existing edge succeeds without a duplicate row or a second event", () => {
    seedThree();
    store.addDep("kdev", "kdev-1", "kdev-2");
    expect(store.addDep("kdev", "kdev-1", "kdev-2")?.ok).toBe(true);
    expect(store.listDeps("kdev", "kdev-1")!.blockers).toHaveLength(1);
    expect(
      store.history("kdev", { type: "card.dep_added" })!,
    ).toHaveLength(1);
  });

  it("removes an edge, and refuses to remove one that was never there", () => {
    seedThree();
    store.addDep("kdev", "kdev-1", "kdev-2");
    expect(store.removeDep("kdev", "kdev-1", "kdev-2")?.ok).toBe(true);
    expect(store.listDeps("kdev", "kdev-1")!.blockers).toEqual([]);
    const second = store.removeDep("kdev", "kdev-1", "kdev-2");
    expect(second).toEqual({ ok: false, reason: "not-linked" });
  });

  it("refuses self-reference", () => {
    seedThree();
    expect(store.addDep("kdev", "kdev-1", "kdev-1")).toEqual({
      ok: false,
      reason: "self",
    });
  });

  it("refuses a card or blocker that is not on this board", () => {
    seedThree();
    expect(store.addDep("kdev", "kdev-99", "kdev-1")).toEqual({
      ok: false,
      reason: "no-card",
      key: "kdev-99",
    });
    expect(store.addDep("kdev", "kdev-1", "mshop-3")).toEqual({
      ok: false,
      reason: "no-blocker",
      key: "mshop-3",
    });
  });

  it("refuses a two-card cycle and names the chain", () => {
    seedThree();
    store.addDep("kdev", "kdev-1", "kdev-2");
    const result = store.addDep("kdev", "kdev-2", "kdev-1");
    expect(result).toEqual({
      ok: false,
      reason: "cycle",
      chain: ["kdev-2", "kdev-1", "kdev-2"],
    });
    expect(store.listDeps("kdev", "kdev-2")!.blockers).toEqual([]);
  });

  it("refuses a longer cycle and names the whole chain", () => {
    seedThree();
    store.addDep("kdev", "kdev-1", "kdev-2");
    store.addDep("kdev", "kdev-2", "kdev-3");
    const result = store.addDep("kdev", "kdev-3", "kdev-1");
    expect(result).toMatchObject({ ok: false, reason: "cycle" });
    expect((result as { chain: string[] }).chain).toEqual([
      "kdev-3",
      "kdev-1",
      "kdev-2",
      "kdev-3",
    ]);
  });

  it("logs dep add and remove in the card's own history", () => {
    seedThree();
    store.addDep("kdev", "kdev-1", "kdev-2");
    store.removeDep("kdev", "kdev-1", "kdev-2");
    const events = store.history("kdev", {
      cardId: store.getCardDetail("kdev", "kdev-1")!.id,
    })!;
    const types = events.map((e) => e.type);
    expect(types).toContain("card.dep_added");
    expect(types).toContain("card.dep_removed");
    const added = events.find((e) => e.type === "card.dep_added")!;
    expect(added.data).toMatchObject({
      ticket: "kdev-1",
      blockerTicket: "kdev-2",
      blockerTitle: "B",
    });
  });

  it("cards show carries blockers and dependents with their columns", () => {
    const { project, doing } = seedThree();
    store.addDep("kdev", "kdev-1", "kdev-2");
    store.updateCard(project.id, "kdev", "kdev-2", { columnId: doing });
    const detail = store.getCardDetail("kdev", "kdev-1")!;
    expect(detail.blockers).toHaveLength(1);
    expect(detail.blockers[0]).toMatchObject({
      ticket: "kdev-2",
      title: "B",
      columnTitle: "In Progress",
      closed: false,
    });
    expect(store.getCardDetail("kdev", "kdev-2")!.dependents[0].ticket).toBe(
      "kdev-1",
    );
  });
});

describe("ready frontier", () => {
  function seedThree() {
    const project = store.createProject("Kanban Devtool", "kdev")!;
    const board = store.getBoard("kdev")!;
    const ids = board.columns.map((c) => c.id);
    const [todo, doing] = ids;
    const done = ids[ids.length - 1];
    store.createCard(project.id, todo, "A", "");
    store.createCard(project.id, todo, "B", "");
    store.createCard(project.id, todo, "C", "");
    return { project, todo, doing, done };
  }

  it("lists every pool card in board order when nothing is blocked", () => {
    seedThree();
    const ready = store.ready("kdev") as { ticket: string }[];
    expect(ready.map((c) => c.ticket)).toEqual(["kdev-1", "kdev-2", "kdev-3"]);
  });

  it("drops a card while its blocker is open, and surfaces it once the blocker closes", () => {
    const { project, done } = seedThree();
    store.addDep("kdev", "kdev-1", "kdev-2");
    expect((store.ready("kdev") as { ticket: string }[]).map((c) => c.ticket)).toEqual([
      "kdev-2",
      "kdev-3",
    ]);

    store.updateCard(project.id, "kdev", "kdev-2", { columnId: done });
    expect((store.ready("kdev") as { ticket: string }[]).map((c) => c.ticket)).toEqual([
      "kdev-1",
      "kdev-3",
    ]);
  });

  it("counts a blocker parked in a middle column as still open", () => {
    const { project, doing } = seedThree();
    store.addDep("kdev", "kdev-1", "kdev-2");
    store.updateCard(project.id, "kdev", "kdev-2", { columnId: doing });
    expect((store.ready("kdev") as { ticket: string }[]).map((c) => c.ticket)).toEqual([
      "kdev-3",
    ]);
  });

  it("needs every blocker closed, not just one", () => {
    const { project, done } = seedThree();
    store.addDep("kdev", "kdev-1", "kdev-2");
    store.addDep("kdev", "kdev-1", "kdev-3");
    store.updateCard(project.id, "kdev", "kdev-2", { columnId: done });
    expect((store.ready("kdev") as { ticket: string }[]).map((c) => c.ticket)).toEqual([
      "kdev-3",
    ]);
    store.updateCard(project.id, "kdev", "kdev-3", { columnId: done });
    expect((store.ready("kdev") as { ticket: string }[]).map((c) => c.ticket)).toEqual([
      "kdev-1",
    ]);
  });

  it("anchors on position, so renaming the columns changes nothing", () => {
    const { project, todo, done } = seedThree();
    store.updateColumn(project.id, todo, { title: "Backlog" });
    store.updateColumn(project.id, done, { title: "Shipped" });
    store.addDep("kdev", "kdev-1", "kdev-2");
    store.updateCard(project.id, "kdev", "kdev-2", { columnId: done });
    expect((store.ready("kdev") as { ticket: string }[]).map((c) => c.ticket)).toEqual([
      "kdev-1",
      "kdev-3",
    ]);
  });

  it("honours pool and closed overrides by title", () => {
    const { project, doing } = seedThree();
    store.updateCard(project.id, "kdev", "kdev-1", { columnId: doing });
    const ready = store.ready("kdev", { pool: "In Progress" }) as {
      ticket: string;
    }[];
    expect(ready.map((c) => c.ticket)).toEqual(["kdev-1"]);

    // With "In Progress" treated as closed, a blocker parked there is closed.
    store.addDep("kdev", "kdev-2", "kdev-1");
    const withClosed = store.ready("kdev", { closed: "In Progress" }) as {
      ticket: string;
    }[];
    expect(withClosed.map((c) => c.ticket)).toEqual(["kdev-2", "kdev-3"]);
  });

  it("reports an override that matches no column instead of silently emptying", () => {
    seedThree();
    expect(store.ready("kdev", { pool: "Nowhere" })).toEqual({ bad: "Nowhere" });
    expect(store.ready("nope")).toBeNull();
  });
});

describe("delete guard for dependents", () => {
  function seedTwo() {
    const project = store.createProject("Kanban Devtool", "kdev")!;
    const board = store.getBoard("kdev")!;
    const todo = board.columns[0].id;
    store.createCard(project.id, todo, "A", "");
    store.createCard(project.id, todo, "B", "");
    return { project, todo };
  }

  it("refuses to delete a card other cards still depend on, naming them", () => {
    const { project } = seedTwo();
    store.addDep("kdev", "kdev-1", "kdev-2");
    const result = store.deleteCard(project.id, "kdev", "kdev-2");
    expect(result).not.toBe(true);
    expect((result as { blocked: { ticket: string }[] }).blocked.map((d) => d.ticket)).toEqual([
      "kdev-1",
    ]);
    expect(store.getCardDetail("kdev", "kdev-2")).not.toBeNull();
  });

  it("deletes with force, and the edge goes with it", () => {
    const { project } = seedTwo();
    store.addDep("kdev", "kdev-1", "kdev-2");
    expect(store.deleteCard(project.id, "kdev", "kdev-2", true)).toBe(true);
    expect(store.getCardDetail("kdev", "kdev-2")).toBeNull();
    expect(store.listDeps("kdev", "kdev-1")!.blockers).toEqual([]);
    expect((store.ready("kdev") as { ticket: string }[]).map((c) => c.ticket)).toEqual([
      "kdev-1",
    ]);
  });

  it("does not refuse over the card's own blockers", () => {
    const { project } = seedTwo();
    store.addDep("kdev", "kdev-1", "kdev-2");
    expect(store.deleteCard(project.id, "kdev", "kdev-1")).toBe(true);
    expect(store.listDeps("kdev", "kdev-2")!.dependents).toEqual([]);
  });

  it("still 404s on a card that does not exist", () => {
    const { project } = seedTwo();
    expect(store.deleteCard(project.id, "kdev", "kdev-99")).toBe(false);
  });
});

describe("deps in the board payload and the JSON export", () => {
  it("getBoard carries every edge on the board", () => {
    const project = store.createProject("Kanban Devtool", "kdev")!;
    const todo = store.getBoard("kdev")!.columns[0].id;
    const a = store.createCard(project.id, todo, "A", "") as Card;
    const b = store.createCard(project.id, todo, "B", "") as Card;
    store.addDep("kdev", "kdev-1", "kdev-2");
    const board = store.getBoard("kdev")!;
    expect(board.deps).toHaveLength(1);
    expect(board.deps[0]).toMatchObject({ cardId: a.id, blockerId: b.id });
  });

  it("survives an export/import round trip", () => {
    const project = store.createProject("Kanban Devtool", "kdev")!;
    const todo = store.getBoard("kdev")!.columns[0].id;
    store.createCard(project.id, todo, "A", "");
    store.createCard(project.id, todo, "B", "");
    store.addDep("kdev", "kdev-1", "kdev-2");
    const exported = store.toLegacyObject();

    const fresh = new Store({ dbPath: ":memory:" });
    try {
      fresh.importLegacy(exported);
      expect(fresh.listDeps("kdev", "kdev-1")!.blockers.map((d) => d.ticket)).toEqual([
        "kdev-2",
      ]);
      expect((fresh.ready("kdev") as { ticket: string }[]).map((c) => c.ticket)).toEqual([
        "kdev-2",
      ]);
    } finally {
      fresh.close();
    }
  });

  it("imports an export written before deps existed", () => {
    const project = store.createProject("Kanban Devtool", "kdev")!;
    const todo = store.getBoard("kdev")!.columns[0].id;
    store.createCard(project.id, todo, "A", "");
    const exported = store.toLegacyObject();
    for (const board of Object.values(exported.boards)) {
      delete (board as { deps?: unknown }).deps;
    }

    const fresh = new Store({ dbPath: ":memory:" });
    try {
      expect(() => fresh.importLegacy(exported)).not.toThrow();
      expect(fresh.listDeps("kdev", "kdev-1")!.blockers).toEqual([]);
    } finally {
      fresh.close();
    }
  });
});

describe("cross-board transfer", () => {
  type Ok = Extract<TransferResult, { ok: true }>;

  function twoBoards() {
    const kdev = store.createProject("Kanban Devtool", "kdev")!;
    const shop = store.createProject("Model Shop", "mshop")!;
    const kdevCols = store.getBoard("kdev")!.columns;
    const shopCols = store.getBoard("mshop")!.columns;
    return {
      kdev,
      shop,
      kdevTodo: kdevCols[0].id,
      kdevDone: kdevCols[kdevCols.length - 1].id,
      shopTodo: shopCols[0].id,
      shopDoing: shopCols[1].id,
    };
  }

  it("moves the live row to the target board, keeping its GUID", () => {
    const { kdev, kdevTodo } = twoBoards();
    const card = store.createCard(kdev.id, kdevTodo, "Filed wrong", "body") as Card;

    const result = store.transferCard("kdev", "kdev-1", "mshop") as Ok;

    expect(result.ok).toBe(true);
    expect(result.card.id).toBe(card.id);
    expect(result.from.ticket).toBe("kdev-1");
    expect(result.to.ticket).toBe("mshop-1");
    expect(store.getCardDetail("kdev", "kdev-1")).toBeNull();
    expect(store.getCardDetail("mshop", "mshop-1")!.id).toBe(card.id);
  });

  it("takes the target's next number, advances it, and leaves the source's alone", () => {
    const { kdev, shop, kdevTodo, shopTodo } = twoBoards();
    store.createCard(shop.id, shopTodo, "Already here", "");
    store.createCard(kdev.id, kdevTodo, "Filed wrong", "");

    const result = store.transferCard("kdev", "kdev-1", "mshop") as Ok;

    expect(result.to.ticket).toBe("mshop-2");
    expect(store.getBoard("mshop")!.nextTicket).toBe(3);
    // The vacated source number is not recycled: the next card takes 2.
    expect(store.getBoard("kdev")!.nextTicket).toBe(2);
    const next = store.createCard(kdev.id, kdevTodo, "Next", "") as Card;
    expect(next.number).toBe(2);
  });

  it("lands at the end of the target's first column when no column is named", () => {
    const { kdev, shop, kdevTodo, shopTodo } = twoBoards();
    store.createCard(shop.id, shopTodo, "One", "");
    store.createCard(shop.id, shopTodo, "Two", "");
    store.createCard(kdev.id, kdevTodo, "Filed wrong", "");

    const result = store.transferCard("kdev", "kdev-1", "mshop") as Ok;

    expect(result.to.columnTitle).toBe("To Do");
    expect(result.card.order).toBe(2);
  });

  it("resolves a named target column by title or by id", () => {
    const { kdev, kdevTodo, shopDoing } = twoBoards();
    store.createCard(kdev.id, kdevTodo, "By title", "");
    store.createCard(kdev.id, kdevTodo, "By id", "");

    const byTitle = store.transferCard("kdev", "kdev-1", "mshop", "In Progress") as Ok;
    expect(byTitle.to.columnTitle).toBe("In Progress");

    const byId = store.transferCard("kdev", "kdev-2", "mshop", shopDoing) as Ok;
    expect(byId.to.columnTitle).toBe("In Progress");
    expect(byId.card.order).toBe(1);
  });

  it("refuses a column that is not on the target board, listing the ones that are", () => {
    const { kdev, kdevTodo, kdevDone } = twoBoards();
    store.createCard(kdev.id, kdevTodo, "Filed wrong", "");

    const byForeignId = store.transferCard("kdev", "kdev-1", "mshop", kdevDone);
    expect(byForeignId).toMatchObject({
      ok: false,
      reason: "no-column",
      titles: ["To Do", "In Progress", "On Hold", "Done"],
    });

    expect(store.transferCard("kdev", "kdev-1", "mshop", "Nowhere")).toMatchObject({
      ok: false,
      reason: "no-column",
      key: "Nowhere",
    });
    // Refused means nothing moved.
    expect(store.getCardDetail("kdev", "kdev-1")).not.toBeNull();
  });

  it("carries the card's history across, re-pointed at the target board", () => {
    const { kdev, kdevTodo } = twoBoards();
    const card = store.createCard(kdev.id, kdevTodo, "Filed wrong", "first") as Card;
    store.updateCard(kdev.id, "kdev", "kdev-1", { description: "second" });

    store.transferCard("kdev", "kdev-1", "mshop", "In Progress");

    const versions = store.listVersions("mshop", "mshop-1")!;
    expect(versions.some((v) => v.description === "first")).toBe(true);
    expect(store.listVersions("kdev", "kdev-1")).toBeNull();

    const moved = store.history("mshop", { cardId: card.id })!;
    expect(moved.some((e) => e.type === "card.created")).toBe(true);
    expect(store.history("kdev", { cardId: card.id })).toEqual([]);
  });

  it("records a card.transferred event naming both tickets and both columns", () => {
    const { kdev, kdevTodo } = twoBoards();
    const card = store.createCard(kdev.id, kdevTodo, "Filed wrong", "") as Card;

    store.transferCard("kdev", "kdev-1", "mshop", "In Progress");

    const event = store
      .history("mshop", { cardId: card.id })!
      .find((e) => e.type === "card.transferred")!;
    expect(event.data).toMatchObject({
      fromTicket: "kdev-1",
      toTicket: "mshop-1",
      fromColumnTitle: "To Do",
      toColumnTitle: "In Progress",
      droppedDeps: 0,
    });
  });

  it("compacts the source column behind the departing card", () => {
    const { kdev, kdevTodo } = twoBoards();
    store.createCard(kdev.id, kdevTodo, "A", "");
    store.createCard(kdev.id, kdevTodo, "B", "");
    store.createCard(kdev.id, kdevTodo, "C", "");

    store.transferCard("kdev", "kdev-2", "mshop");

    const left = store
      .getBoard("kdev")!
      .cards.filter((c) => c.columnId === kdevTodo)
      .sort((a, b) => a.order - b.order);
    expect(left.map((c) => [c.title, c.order])).toEqual([
      ["A", 0],
      ["C", 1],
    ]);
  });

  it("refuses an unknown target, and a target equal to the source", () => {
    const { kdev, kdevTodo } = twoBoards();
    store.createCard(kdev.id, kdevTodo, "Filed wrong", "");

    expect(store.transferCard("kdev", "kdev-1", "nope")).toMatchObject({
      ok: false,
      reason: "no-target",
      key: "nope",
    });
    expect(store.transferCard("kdev", "kdev-1", "kdev")).toMatchObject({
      ok: false,
      reason: "same-project",
    });
    expect(store.transferCard("kdev", "kdev-99", "mshop")).toMatchObject({
      ok: false,
      reason: "no-card",
    });
    expect(store.transferCard("nope", "kdev-1", "mshop")).toBeNull();
  });

  it("refuses while the move would strand a dependency, naming the relations", () => {
    const { kdev, kdevTodo } = twoBoards();
    store.createCard(kdev.id, kdevTodo, "A", "");
    store.createCard(kdev.id, kdevTodo, "B", "");
    store.addDep("kdev", "kdev-1", "kdev-2");

    const asBlocked = store.transferCard("kdev", "kdev-1", "mshop");
    expect(asBlocked).toMatchObject({ ok: false, reason: "deps" });
    expect(
      (asBlocked as { blockers: { ticket: string }[] }).blockers.map((d) => d.ticket),
    ).toEqual(["kdev-2"]);

    const asBlocker = store.transferCard("kdev", "kdev-2", "mshop");
    expect(
      (asBlocker as { dependents: { ticket: string }[] }).dependents.map((d) => d.ticket),
    ).toEqual(["kdev-1"]);

    expect(store.getCardDetail("kdev", "kdev-1")).not.toBeNull();
    expect(store.listDeps("kdev", "kdev-1")!.blockers).toHaveLength(1);
  });

  it("drops the stranded relations under force and counts them in the event", () => {
    const { kdev, kdevTodo } = twoBoards();
    const card = store.createCard(kdev.id, kdevTodo, "A", "") as Card;
    store.createCard(kdev.id, kdevTodo, "B", "");
    store.addDep("kdev", "kdev-1", "kdev-2");

    const result = store.transferCard("kdev", "kdev-1", "mshop", undefined, true) as Ok;

    expect(result.ok).toBe(true);
    expect(result.droppedDeps).toBe(1);
    expect(store.listDeps("mshop", "mshop-1")!.blockers).toEqual([]);
    expect(store.listDeps("kdev", "kdev-2")!.dependents).toEqual([]);
    const event = store
      .history("mshop", { cardId: card.id })!
      .find((e) => e.type === "card.transferred")!;
    expect(event.data).toMatchObject({ droppedDeps: 1 });
  });

  it("keeps the card searchable, reported against the target board", () => {
    const { kdev, kdevTodo } = twoBoards();
    const card = store.createCard(
      kdev.id,
      kdevTodo,
      "Distinctive marmoset",
      "",
    ) as Card;

    store.transferCard("kdev", "kdev-1", "mshop");

    const hits = store.searchLexical({ query: "marmoset", limit: 5 });
    expect(hits.map((h) => h.cardId)).toContain(card.id);
    expect(store.searchHitDetails([card.id]).get(card.id)).toMatchObject({
      ticket: "mshop-1",
      projectSlug: "mshop",
    });
  });

  it("leaves the card where it was when the move fails partway", () => {
    const kdev = store.createProject("Kanban Devtool", "kdev")!;
    const kdevTodo = store.getBoard("kdev")!.columns[0].id;
    store.createCard(kdev.id, kdevTodo, "Filed wrong", "body");

    // A target whose nextTicket collides with a number already on its board:
    // the UNIQUE(project_id, number) violation lands mid-move.
    const at = new Date().toISOString();
    store.importLegacy({
      projects: [
        { id: "p-shop", slug: "mshop", name: "Shop", createdAt: at, completedAt: null },
      ],
      boards: {
        "p-shop": {
          columns: [{ id: "c-shop-todo", title: "To Do", order: 0 }],
          cards: [
            {
              id: "card-existing",
              number: 1,
              columnId: "c-shop-todo",
              title: "Existing",
              description: "",
              order: 0,
              createdAt: at,
              updatedAt: at,
            },
          ],
          nextTicket: 1,
        },
      },
      events: [],
    });

    expect(() => store.transferCard("kdev", "kdev-1", "mshop")).toThrow();

    const still = store.getCardDetail("kdev", "kdev-1")!;
    expect(still.title).toBe("Filed wrong");
    expect(still.columnId).toBe(kdevTodo);
    expect(store.getBoard("mshop")!.cards).toHaveLength(1);
  });
});

describe("event-type CHECK migration", () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "kanban-evt-"));
    dbPath = path.join(dir, "kanban.db");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** An events table as it stood before the two dep types were added. */
  function seedNarrowEventsTable(): void {
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('card.created','card.moved','project.created')),
        card_id TEXT,
        column_id TEXT,
        at TEXT NOT NULL,
        data TEXT NOT NULL CHECK (json_valid(data))
      );
      CREATE INDEX idx_events_project_at ON events(project_id, at);
      INSERT INTO events VALUES
        ('e1','p1','card.created',NULL,NULL,'2026-05-28T00:00:00.000Z','{"title":"A"}');
    `);
    raw.close();
  }

  it("widens the constraint on an existing database and keeps the stored events", () => {
    seedNarrowEventsTable();
    const store = new Store({ dbPath });
    try {
      const project = store.createProject("Kanban Devtool", "kdev")!;
      const todo = store.getBoard("kdev")!.columns[0].id;
      store.createCard(project.id, todo, "A", "");
      store.createCard(project.id, todo, "B", "");

      // The write that the old CHECK would have aborted.
      expect(store.addDep("kdev", "kdev-1", "kdev-2")?.ok).toBe(true);
      expect(store.history("kdev", { type: "card.dep_added" })).toHaveLength(1);

      // The pre-existing row survived the rebuild. It belongs to no live
      // project, so read it off the export rather than the project history.
      const carried = store.toLegacyObject().events.find((e) => e.id === "e1")!;
      expect(carried).toMatchObject({
        projectId: "p1",
        type: "card.created",
        data: { title: "A" },
      });
    } finally {
      store.close();
    }
  });

  it("leaves an already-current database alone and does not rerun on reopen", () => {
    const first = new Store({ dbPath });
    const project = first.createProject("Kanban Devtool", "kdev")!;
    const todo = first.getBoard("kdev")!.columns[0].id;
    first.createCard(project.id, todo, "A", "");
    first.createCard(project.id, todo, "B", "");
    first.addDep("kdev", "kdev-1", "kdev-2");
    const before = first.history("kdev", {})!.length;
    first.close();

    const second = new Store({ dbPath });
    try {
      expect(second.history("kdev", {})!).toHaveLength(before);
      expect(second.listDeps("kdev", "kdev-1")!.blockers.map((d) => d.ticket)).toEqual([
        "kdev-2",
      ]);
    } finally {
      second.close();
    }
  });
});
