import { DatabaseSync } from "node:sqlite";
import { promises as fsp, mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  Board,
  Card,
  CardDep,
  CardDeps,
  CardScope,
  CardTextRow,
  Column,
  DepRef,
  Event,
  EventType,
  LexicalHit,
  LexicalQuery,
  Project,
  ProjectSummary,
  SearchHitDetail,
} from "./types.js";
import { SNIPPET_MARK_END, SNIPPET_MARK_START } from "./types.js";
import { publishChange } from "./bus.js";
import { parseTicketNumber } from "./tickets.js";
import { toMatchQuery } from "./rank.js";

// Refusal sentinel thrown by updateCard when the blank-description trigger
// aborts the write. Routes map it to a 400 with a --force hint.
export class BlankDescriptionRefusedError extends Error {
  constructor() {
    super(
      "refusing to blank a non-empty description; pass --force to override",
    );
    this.name = "BlankDescriptionRefusedError";
  }
}

const EVENT_TYPES: EventType[] = [
  "card.created",
  "card.moved",
  "card.renamed",
  "card.description_changed",
  "card.deleted",
  "card.restored",
  "card.dep_added",
  "card.dep_removed",
  "card.transferred",
  "column.created",
  "column.renamed",
  "column.moved",
  "column.deleted",
  "project.created",
  "project.renamed",
  "project.completed",
  "project.reopened",
  "project.deleted",
];

// The trigger raises with this exact message; updateCard matches on it.
const BLANK_GUARD_MSG = "blank description refused";

/**
 * The events table definition, parameterized by name so the live schema and
 * the widen-the-CHECK migration are generated from one source. The CHECK
 * enumerates EVENT_TYPES, and `CREATE TABLE IF NOT EXISTS` cannot widen a
 * CHECK on a table that already exists: adding an event type to a database
 * created before it therefore needs the rebuild in ensureEventTypesCurrent.
 */
function eventsTableDDL(table: string): string {
  return `CREATE TABLE IF NOT EXISTS ${table} (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN (${EVENT_TYPES.map((t) => `'${t}'`).join(",")})),
  card_id TEXT,
  column_id TEXT,
  at TEXT NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data))
);`;
}

// SQLite's trim() strips spaces only; give it the full whitespace set so a
// "\n" or "\t" payload can't slip past the blank checks.
const WS = `' ' || char(9) || char(10) || char(13)`;

// updated_at is stored as an ISO-8601 instant (`...T...Z`) and compared as a
// plain string, so a bare `YYYY-MM-DD` from a caller (e.g. `?until=` on the
// search API) sorts lexicographically *before* every timestamp on that same
// day and silently drops it from an inclusive "through this date" query.
// Normalize a bare date to the end of that day; anything already carrying a
// time component is passed through unchanged.
const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;
function normalizeUntil(until: string): string {
  return BARE_DATE.test(until) ? `${until}T23:59:59.999Z` : until;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (slug <> ''),
  name TEXT NOT NULL CHECK (trim(name, ${WS}) <> ''),
  created_at TEXT NOT NULL,
  completed_at TEXT,
  next_ticket INTEGER NOT NULL DEFAULT 1 CHECK (next_ticket >= 1)
);

CREATE TABLE IF NOT EXISTS columns (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (trim(title, ${WS}) <> ''),
  ord INTEGER NOT NULL CHECK (ord >= 0)
);
CREATE INDEX IF NOT EXISTS idx_columns_project ON columns(project_id, ord);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  column_id TEXT NOT NULL REFERENCES columns(id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number >= 1),
  title TEXT NOT NULL CHECK (trim(title, ${WS}) <> ''),
  description TEXT NOT NULL DEFAULT '',
  ord INTEGER NOT NULL CHECK (ord >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, number)
);
CREATE INDEX IF NOT EXISTS idx_cards_column ON cards(column_id, ord);
CREATE INDEX IF NOT EXISTS idx_cards_project_number ON cards(project_id, number);

-- No FK on project_id: events deliberately outlive their project.
${eventsTableDDL("events")}
CREATE INDEX IF NOT EXISTS idx_events_project_at ON events(project_id, at);

-- Before-images of card changes. Populated by triggers only.
CREATE TABLE IF NOT EXISTS card_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  card_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  at TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('update','delete')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  column_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_card ON card_history(card_id, seq);
CREATE INDEX IF NOT EXISTS idx_history_number ON card_history(project_id, number, seq);

-- Blocked-by edges: card_id cannot start until blocker_id closes.
-- Both FKs cascade, so a deleted card can never leave a dangling edge behind;
-- deleteCard's refusal is the guard that stops that cascade happening by
-- accident, not the thing that keeps the table consistent. The CHECK kills
-- self-reference at the engine level; longer cycles need the walk in addDep.
CREATE TABLE IF NOT EXISTS card_deps (
  card_id    TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  blocker_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (card_id, blocker_id),
  CHECK (card_id <> blocker_id)
);
CREATE INDEX IF NOT EXISTS idx_card_deps_blocker ON card_deps(blocker_id);

-- Transaction-scoped flags (e.g. 'force_blank' set by deliberate overrides).
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

-- External-content FTS5 index over cards. Kept in sync by triggers only, the
-- same enforcement style as card_history: no code path can forget to update it.
CREATE VIRTUAL TABLE IF NOT EXISTS cards_fts USING fts5(
  title, description, content='cards', content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS trg_cards_fts_insert AFTER INSERT ON cards BEGIN
  INSERT INTO cards_fts(rowid, title, description)
  VALUES (NEW.rowid, NEW.title, NEW.description);
END;

CREATE TRIGGER IF NOT EXISTS trg_cards_fts_delete AFTER DELETE ON cards BEGIN
  INSERT INTO cards_fts(cards_fts, rowid, title, description)
  VALUES ('delete', OLD.rowid, OLD.title, OLD.description);
END;

CREATE TRIGGER IF NOT EXISTS trg_cards_fts_update
AFTER UPDATE OF title, description ON cards BEGIN
  INSERT INTO cards_fts(cards_fts, rowid, title, description)
  VALUES ('delete', OLD.rowid, OLD.title, OLD.description);
  INSERT INTO cards_fts(rowid, title, description)
  VALUES (NEW.rowid, NEW.title, NEW.description);
END;

CREATE TRIGGER IF NOT EXISTS trg_cards_history_update
AFTER UPDATE OF title, description, column_id ON cards
BEGIN
  INSERT INTO card_history
    (card_id, project_id, number, at, op, title, description, column_id, ord, created_at, updated_at)
  VALUES
    (OLD.id, OLD.project_id, OLD.number, strftime('%Y-%m-%dT%H:%M:%fZ','now'),
     'update', OLD.title, OLD.description, OLD.column_id, OLD.ord, OLD.created_at, OLD.updated_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_cards_history_delete
BEFORE DELETE ON cards
BEGIN
  INSERT INTO card_history
    (card_id, project_id, number, at, op, title, description, column_id, ord, created_at, updated_at)
  VALUES
    (OLD.id, OLD.project_id, OLD.number, strftime('%Y-%m-%dT%H:%M:%fZ','now'),
     'delete', OLD.title, OLD.description, OLD.column_id, OLD.ord, OLD.created_at, OLD.updated_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_cards_blank_guard
BEFORE UPDATE OF description ON cards
WHEN OLD.description <> '' AND trim(NEW.description, ${WS}) = ''
 AND NOT EXISTS (SELECT 1 FROM meta WHERE key = 'force_blank')
BEGIN
  SELECT RAISE(ABORT, '${BLANK_GUARD_MSG}');
END;
`;

export type CardDetail = Card & {
  ticket: string;
  columnTitle: string | null;
  blockers: DepRef[];
  dependents: DepRef[];
};

/** A card on the ready frontier: enough to print a line without a second read. */
export type ReadyCard = Card & { ticket: string; columnTitle: string };

export type CardVersion = {
  seq: number;
  at: string;
  op: "update" | "delete";
  title: string;
  description: string;
  columnId: string;
  order: number;
};

export type UpdateCardPatch = {
  title?: string;
  description?: string;
  columnId?: string;
  order?: number;
  force?: boolean;
};

/**
 * Which columns anchor the two ends of the flow for `ready` and for the
 * blocked/closed reckoning. Both default to position: the first
 * column is the claimable pool, the last column is closed. Titles are
 * renameable, so position is the durable reading; the overrides exist for a
 * board whose flow does not run left to right.
 */
export type ReadyAnchors = { pool?: string; closed?: string };

/** Refusal reasons from addDep/removeDep, mapped to HTTP status by the route. */
export type DepFailure =
  | { ok: false; reason: "no-card"; key: string }
  | { ok: false; reason: "no-blocker"; key: string }
  | { ok: false; reason: "self" }
  | { ok: false; reason: "cycle"; chain: string[] }
  | { ok: false; reason: "not-linked" };

export type DepResult = { ok: true; dep: CardDep } | DepFailure;

/** Refusal reasons from transferCard, mapped to HTTP status by the route. */
export type TransferFailure =
  | { ok: false; reason: "no-card"; key: string }
  | { ok: false; reason: "no-target"; key: string }
  | { ok: false; reason: "same-project" }
  | { ok: false; reason: "no-column"; key: string; titles: string[] }
  | { ok: false; reason: "deps"; blockers: DepRef[]; dependents: DepRef[] };

/** Where a transferred card came from and where it landed, for the printout. */
export type TransferEnd = {
  projectSlug: string;
  ticket: string;
  columnTitle: string | null;
};

export type TransferResult =
  | {
      ok: true;
      card: Card;
      from: TransferEnd;
      to: TransferEnd;
      droppedDeps: number;
    }
  | TransferFailure;

export type HistoryFilter = {
  cardId?: string;
  type?: string;
  since?: string;
  limit?: number;
};

type ProjectRow = {
  id: string;
  slug: string;
  name: string;
  created_at: string;
  completed_at: string | null;
  next_ticket: number;
};

type ColumnRow = { id: string; title: string; ord: number };

type CardRow = {
  id: string;
  project_id: string;
  column_id: string;
  number: number;
  title: string;
  description: string;
  ord: number;
  created_at: string;
  updated_at: string;
};

type EventRow = {
  id: string;
  project_id: string;
  type: string;
  card_id: string | null;
  column_id: string | null;
  at: string;
  data: string;
};

type HistoryRow = {
  seq: number;
  card_id: string;
  project_id: string;
  number: number;
  at: string;
  op: "update" | "delete";
  title: string;
  description: string;
  column_id: string;
  ord: number;
  created_at: string;
  updated_at: string;
};

function projectFromRow(r: ProjectRow): Project {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    createdAt: r.created_at,
    completedAt: r.completed_at,
  };
}

function columnFromRow(r: ColumnRow): Column {
  return { id: r.id, title: r.title, order: r.ord };
}

function cardFromRow(r: CardRow): Card {
  return {
    id: r.id,
    number: r.number,
    columnId: r.column_id,
    title: r.title,
    description: r.description,
    order: r.ord,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function eventFromRow(r: EventRow): Event {
  const e: Event = {
    id: r.id,
    at: r.at,
    projectId: r.project_id,
    type: r.type as EventType,
    data: JSON.parse(r.data) as Record<string, unknown>,
  };
  if (r.card_id !== null) e.cardId = r.card_id;
  if (r.column_id !== null) e.columnId = r.column_id;
  return e;
}

export type StoreOptions = {
  dbPath: string;
  exportPath?: string | null;
};

export class Store {
  private db: DatabaseSync;
  private exportPath: string | null;
  private exportTimer: NodeJS.Timeout | null = null;

  constructor(opts: StoreOptions) {
    if (opts.dbPath !== ":memory:") {
      mkdirSync(path.dirname(opts.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(opts.dbPath);
    this.exportPath = opts.exportPath ?? null;
    this.db.exec(SCHEMA);
    this.ensureEventTypesCurrent();
    this.ensureFtsBuilt();
  }

  /**
   * Widen the events.type CHECK on a database created before a new event type
   * existed. `CREATE TABLE IF NOT EXISTS` is a no-op against a live table, so
   * the dependency types card.dep_added / card.dep_removed would be rejected by
   * the old constraint on every database but a brand-new one -- a dependency
   * would silently fail to record its history. SQLite cannot alter a CHECK in
   * place, so rebuild: copy into a table carrying the current definition, drop
   * the original, rename in. Every existing type is still in the list, so no
   * stored row can fail the new constraint on the way across.
   */
  private ensureEventTypesCurrent(): void {
    const row = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'events'")
      .get() as { sql: string } | undefined;
    if (!row) return;
    const missing = EVENT_TYPES.filter((t) => !row.sql.includes(`'${t}'`));
    if (missing.length === 0) return;
    this.tx(() => {
      this.db.exec(eventsTableDDL("events_new"));
      this.db.exec(
        `INSERT INTO events_new (id, project_id, type, card_id, column_id, at, data)
         SELECT id, project_id, type, card_id, column_id, at, data FROM events`,
      );
      // Drops idx_events_project_at with it; recreated below against the
      // renamed table so the index never outlives the table it indexed.
      this.db.exec("DROP TABLE events");
      this.db.exec("ALTER TABLE events_new RENAME TO events");
      this.db.exec(
        "CREATE INDEX IF NOT EXISTS idx_events_project_at ON events(project_id, at)",
      );
    });
  }

  // cards_fts is an external-content FTS5 table (content='cards'): a plain
  // `SELECT count(*) FROM cards_fts` reads through to the content table, so
  // it is always equal to the card count and can never be used to detect an
  // empty index. A database created against a pre-existing cards table (the
  // real upgrade path) therefore starts with a fully populated `cards` count
  // but zero index postings, and a naive emptiness check never notices.
  //
  // Use a durable marker in `meta` instead: rebuild once, the first time this
  // database is ever opened, then record that it happened. Deterministic,
  // independent of FTS5 internals, and a no-op-safe rebuild on a brand-new
  // empty database (it still gets marked, so it's never rebuilt again).
  private ensureFtsBuilt(): void {
    const marker = this.db
      .prepare("SELECT 1 FROM meta WHERE key = 'fts_built'")
      .get();
    if (marker) return;
    // Rebuild and marker insert commit together: without this, a crash
    // between the two would leave the rebuild done but the marker unset,
    // which is harmless (the next open just reruns an idempotent rebuild),
    // but the reverse ordering (marker without rebuild) would silently skip
    // the backfill forever. tx() removes the ambiguity outright.
    this.tx(() => {
      this.rebuildFts();
      this.db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fts_built', '1')")
        .run();
    });
  }

  rebuildFts(): void {
    this.db.exec("INSERT INTO cards_fts(cards_fts) VALUES('rebuild')");
  }

  close(): void {
    if (this.exportTimer) {
      clearTimeout(this.exportTimer);
      this.exportTimer = null;
    }
    this.db.close();
  }

  // ---- internals ----------------------------------------------------------

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Mutation wrapper: transaction, then SSE publish + debounced JSON export. */
  private mutate<T>(projectId: string | null, fn: () => T): T {
    const result = this.tx(fn);
    publishChange(projectId ? { projectId } : undefined);
    this.scheduleExport();
    return result;
  }

  /**
   * Same as mutate for a change that lands on two boards at once:
   * both get a publish, so an open browser on either side reflects the move
   * without a reload.
   */
  private mutateEach<T>(projectIds: string[], fn: () => T): T {
    const result = this.tx(fn);
    for (const projectId of projectIds) publishChange({ projectId });
    this.scheduleExport();
    return result;
  }

  private emit(
    type: EventType,
    projectId: string,
    partial: { cardId?: string; columnId?: string; data: Record<string, unknown> },
  ): void {
    this.db
      .prepare(
        `INSERT INTO events (id, project_id, type, card_id, column_id, at, data)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        projectId,
        type,
        partial.cardId ?? null,
        partial.columnId ?? null,
        new Date().toISOString(),
        JSON.stringify(partial.data),
      );
  }

  private projectRow(key: string): ProjectRow | null {
    return (
      (this.db
        .prepare("SELECT * FROM projects WHERE slug = ?")
        .get(key) as ProjectRow | undefined) ??
      (this.db
        .prepare("SELECT * FROM projects WHERE id = ?")
        .get(key) as ProjectRow | undefined) ??
      null
    );
  }

  /**
   * Resolve a card key to its live row. Same semantics as the old
   * resolveCardId: raw GUID; exact `<slug>-<n>` (wrong prefix rejected);
   * bare number.
   */
  private cardRow(projectId: string, slug: string, key: string): CardRow | null {
    const byId = this.db
      .prepare("SELECT * FROM cards WHERE id = ? AND project_id = ?")
      .get(key, projectId) as CardRow | undefined;
    if (byId) return byId;
    const num = parseTicketNumber(slug, key);
    if (num === null) return null;
    return (
      (this.db
        .prepare("SELECT * FROM cards WHERE project_id = ? AND number = ?")
        .get(projectId, num) as CardRow | undefined) ?? null
    );
  }

  private columnRow(projectId: string, columnId: string): ColumnRow | null {
    return (
      (this.db
        .prepare("SELECT id, title, ord FROM columns WHERE id = ? AND project_id = ?")
        .get(columnId, projectId) as ColumnRow | undefined) ?? null
    );
  }

  /** Renumber a column's cards to a contiguous 0..n-1 sequence by current ord. */
  private compactColumn(columnId: string): void {
    const rows = this.db
      .prepare("SELECT id FROM cards WHERE column_id = ? ORDER BY ord")
      .all(columnId) as { id: string }[];
    const upd = this.db.prepare("UPDATE cards SET ord = ? WHERE id = ?");
    rows.forEach((r, i) => upd.run(i, r.id));
  }

  // ---- projects -----------------------------------------------------------

  /**
   * Projects with their derived last-activity time. The event log is
   * the source of truth for "last touched": every card, column, and project
   * mutation lands there, so MAX(at) needs no denormalized column and is exact
   * back through the migrated history. A project with no events (possible only
   * for an imported board whose creation predates the log) falls back to its
   * creation time.
   */
  listProjects(): ProjectSummary[] {
    const rows = this.db
      .prepare(
        `SELECT p.*,
                COALESCE(
                  (SELECT MAX(e.at) FROM events e WHERE e.project_id = p.id),
                  p.created_at
                ) AS last_modified
           FROM projects p
          ORDER BY p.created_at`,
      )
      .all() as (ProjectRow & { last_modified: string })[];
    return rows.map((r) => ({
      ...projectFromRow(r),
      lastModified: r.last_modified,
    }));
  }

  getProject(key: string): Project | null {
    const row = this.projectRow(key);
    return row ? projectFromRow(row) : null;
  }

  /** Returns null when the slug is already in use. */
  createProject(name: string, slug: string): Project | null {
    return this.mutate(null, () => {
      const exists = this.db
        .prepare("SELECT 1 FROM projects WHERE slug = ?")
        .get(slug);
      if (exists) return null;
      const project: Project = {
        id: randomUUID(),
        slug,
        name,
        createdAt: new Date().toISOString(),
        completedAt: null,
      };
      this.db
        .prepare(
          `INSERT INTO projects (id, slug, name, created_at, completed_at, next_ticket)
           VALUES (?, ?, ?, ?, NULL, 1)`,
        )
        .run(project.id, project.slug, project.name, project.createdAt);
      const insCol = this.db.prepare(
        "INSERT INTO columns (id, project_id, title, ord) VALUES (?, ?, ?, ?)",
      );
      ["To Do", "In Progress", "On Hold", "Done"].forEach((title, i) =>
        insCol.run(randomUUID(), project.id, title, i),
      );
      this.emit("project.created", project.id, {
        data: { name: project.name, slug: project.slug },
      });
      return project;
    });
  }

  renameProject(key: string, name: string): Project | null {
    return this.mutate(null, () => {
      const row = this.projectRow(key);
      if (!row) return null;
      if (name !== row.name) {
        this.db
          .prepare("UPDATE projects SET name = ? WHERE id = ?")
          .run(name, row.id);
        this.emit("project.renamed", row.id, {
          data: { from: row.name, to: name },
        });
      }
      return { ...projectFromRow(row), name };
    });
  }

  completeProject(key: string): Project | null {
    return this.mutate(null, () => {
      const row = this.projectRow(key);
      if (!row) return null;
      const completedAt = new Date().toISOString();
      this.db
        .prepare("UPDATE projects SET completed_at = ? WHERE id = ?")
        .run(completedAt, row.id);
      this.emit("project.completed", row.id, { data: { completedAt } });
      return { ...projectFromRow(row), completedAt };
    });
  }

  reopenProject(key: string): Project | null {
    return this.mutate(null, () => {
      const row = this.projectRow(key);
      if (!row) return null;
      this.db
        .prepare("UPDATE projects SET completed_at = NULL WHERE id = ?")
        .run(row.id);
      this.emit("project.reopened", row.id, { data: {} });
      return { ...projectFromRow(row), completedAt: null };
    });
  }

  /** Cascades to columns and cards (history captures before-images); events stay. */
  deleteProject(key: string): boolean {
    return this.mutate(null, () => {
      const row = this.projectRow(key);
      if (!row) return false;
      this.db.prepare("DELETE FROM projects WHERE id = ?").run(row.id);
      this.emit("project.deleted", row.id, { data: { name: row.name } });
      return true;
    });
  }

  // ---- board --------------------------------------------------------------

  getBoard(projectKey: string): Board | null {
    const project = this.projectRow(projectKey);
    if (!project) return null;
    const columns = (
      this.db
        .prepare("SELECT id, title, ord FROM columns WHERE project_id = ? ORDER BY ord")
        .all(project.id) as ColumnRow[]
    ).map(columnFromRow);
    const cards = (
      this.db
        .prepare("SELECT * FROM cards WHERE project_id = ? ORDER BY number")
        .all(project.id) as CardRow[]
    ).map(cardFromRow);
    return {
      columns,
      cards,
      nextTicket: project.next_ticket,
      deps: this.boardDeps(project.id),
    };
  }

  // ---- columns ------------------------------------------------------------

  createColumn(projectId: string, title: string, position?: number): Column {
    return this.mutate(projectId, () => {
      const count = (
        this.db
          .prepare("SELECT count(*) AS n FROM columns WHERE project_id = ?")
          .get(projectId) as { n: number }
      ).n;
      const ord = position === undefined ? count : Math.min(position, count);
      // Make room: shift every column at or after the insertion point right.
      this.db
        .prepare(
          "UPDATE columns SET ord = ord + 1 WHERE project_id = ? AND ord >= ?",
        )
        .run(projectId, ord);
      const col: Column = { id: randomUUID(), title, order: ord };
      this.db
        .prepare("INSERT INTO columns (id, project_id, title, ord) VALUES (?, ?, ?, ?)")
        .run(col.id, projectId, title, ord);
      this.emit("column.created", projectId, {
        columnId: col.id,
        data: { title, position: ord },
      });
      return col;
    });
  }

  updateColumn(
    projectId: string,
    columnId: string,
    patch: { title?: string; order?: number },
  ): Column | null {
    return this.mutate(projectId, () => {
      const col = this.columnRow(projectId, columnId);
      if (!col) return null;
      let title = col.title;
      let ord = col.ord;

      if (patch.title !== undefined && patch.title !== col.title) {
        this.db
          .prepare("UPDATE columns SET title = ? WHERE id = ?")
          .run(patch.title, col.id);
        this.emit("column.renamed", projectId, {
          columnId: col.id,
          data: { from: col.title, to: patch.title },
        });
        title = patch.title;
      }

      if (patch.order !== undefined) {
        const count = (
          this.db
            .prepare("SELECT count(*) AS n FROM columns WHERE project_id = ?")
            .get(projectId) as { n: number }
        ).n;
        const target = Math.min(patch.order, count - 1);
        const from = col.ord;
        if (target !== from) {
          if (from < target) {
            this.db
              .prepare(
                "UPDATE columns SET ord = ord - 1 WHERE project_id = ? AND id <> ? AND ord > ? AND ord <= ?",
              )
              .run(projectId, col.id, from, target);
          } else {
            this.db
              .prepare(
                "UPDATE columns SET ord = ord + 1 WHERE project_id = ? AND id <> ? AND ord >= ? AND ord < ?",
              )
              .run(projectId, col.id, target, from);
          }
          this.db
            .prepare("UPDATE columns SET ord = ? WHERE id = ?")
            .run(target, col.id);
          this.emit("column.moved", projectId, {
            columnId: col.id,
            data: { from, to: target },
          });
          ord = target;
        }
      }

      return { id: col.id, title, order: ord };
    });
  }

  /** Deletes the column and (via FK cascade) all cards in it. */
  deleteColumn(projectId: string, columnId: string): boolean {
    return this.mutate(projectId, () => {
      const col = this.columnRow(projectId, columnId);
      if (!col) return false;
      const cardCount = (
        this.db
          .prepare("SELECT count(*) AS n FROM cards WHERE column_id = ?")
          .get(col.id) as { n: number }
      ).n;
      this.emit("column.deleted", projectId, {
        columnId: col.id,
        data: { title: col.title, deletedCardCount: cardCount },
      });
      this.db.prepare("DELETE FROM columns WHERE id = ?").run(col.id);
      // Compact the remaining columns to a contiguous 0..n-1 sequence.
      const rest = this.db
        .prepare("SELECT id FROM columns WHERE project_id = ? ORDER BY ord")
        .all(projectId) as { id: string }[];
      const upd = this.db.prepare("UPDATE columns SET ord = ? WHERE id = ?");
      rest.forEach((r, i) => upd.run(i, r.id));
      return true;
    });
  }

  // ---- cards --------------------------------------------------------------

  /** Returns "no-column" when the target column doesn't belong to the project. */
  createCard(
    projectId: string,
    columnId: string,
    title: string,
    description: string,
  ): Card | "no-column" {
    return this.mutate(projectId, () => {
      const column = this.columnRow(projectId, columnId);
      if (!column) return "no-column" as const;
      const ord = (
        this.db
          .prepare("SELECT count(*) AS n FROM cards WHERE column_id = ?")
          .get(columnId) as { n: number }
      ).n;
      const project = this.db
        .prepare("SELECT next_ticket FROM projects WHERE id = ?")
        .get(projectId) as { next_ticket: number };
      const now = new Date().toISOString();
      const card: Card = {
        id: randomUUID(),
        number: project.next_ticket,
        columnId,
        title,
        description,
        order: ord,
        createdAt: now,
        updatedAt: now,
      };
      this.db
        .prepare(
          `INSERT INTO cards (id, project_id, column_id, number, title, description, ord, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          card.id,
          projectId,
          columnId,
          card.number,
          title,
          description,
          ord,
          now,
          now,
        );
      this.db
        .prepare("UPDATE projects SET next_ticket = next_ticket + 1 WHERE id = ?")
        .run(projectId);
      this.emit("card.created", projectId, {
        cardId: card.id,
        columnId,
        data: { title, columnTitle: column.title },
      });
      return card;
    });
  }

  getCardDetail(projectKey: string, key: string): CardDetail | null {
    const project = this.projectRow(projectKey);
    if (!project) return null;
    const row = this.cardRow(project.id, project.slug, key);
    if (!row) return null;
    const column = this.columnRow(project.id, row.column_id);
    const closed = this.closedColumnId(project.id);
    return {
      ...cardFromRow(row),
      ticket: `${project.slug}-${row.number}`,
      columnTitle: column?.title ?? null,
      blockers: this.blockerRefs(project.id, project.slug, row.id, closed),
      dependents: this.dependentRefs(project.id, row.id, closed),
    };
  }

  /**
   * Applies title/description/column/order changes in one UPDATE (one
   * before-image row). Throws BlankDescriptionRefusedError when the engine
   * trigger rejects blanking a non-empty description without force.
   */
  updateCard(
    projectId: string,
    slug: string,
    key: string,
    patch: UpdateCardPatch,
  ): Card | null {
    return this.mutate(projectId, () => {
      const card = this.cardRow(projectId, slug, key);
      if (!card) return null;

      let mutated = false;
      let title = card.title;
      let description = card.description;
      let columnId = card.column_id;
      let ord = card.ord;
      const moves: { from: ColumnRow | null; to: ColumnRow } | null = (() => {
        if (patch.columnId === undefined || patch.columnId === card.column_id)
          return null;
        const to = this.columnRow(projectId, patch.columnId);
        if (!to) return null; // unknown target column: ignored, as before
        return { from: this.columnRow(projectId, card.column_id), to };
      })();

      if (patch.title !== undefined && patch.title !== card.title) {
        this.emit("card.renamed", projectId, {
          cardId: card.id,
          data: { from: card.title, to: patch.title },
        });
        title = patch.title;
        mutated = true;
      }
      if (patch.description !== undefined && patch.description !== card.description) {
        this.emit("card.description_changed", projectId, {
          cardId: card.id,
          data: {
            fromLength: card.description.length,
            toLength: patch.description.length,
          },
        });
        description = patch.description;
        mutated = true;
      }
      if (moves) {
        this.emit("card.moved", projectId, {
          cardId: card.id,
          columnId: moves.to.id,
          data: {
            fromColumnId: card.column_id,
            toColumnId: moves.to.id,
            fromColumnTitle: moves.from?.title ?? null,
            toColumnTitle: moves.to.title,
          },
        });
        columnId = moves.to.id;
        if (patch.order === undefined) {
          // Append to the end of the target column.
          ord = (
            this.db
              .prepare(
                "SELECT count(*) AS n FROM cards WHERE column_id = ? AND id <> ?",
              )
              .get(columnId, card.id) as { n: number }
          ).n;
        }
        mutated = true;
      }
      if (patch.order !== undefined) {
        ord = patch.order;
      }

      const updatedAt = mutated ? new Date().toISOString() : card.updated_at;
      // Only changed columns go in the SET clause: an `UPDATE OF` trigger
      // fires for any column merely present in SET, so setting everything
      // would write a history row on every drag reorder.
      const sets: string[] = [];
      const params: (string | number)[] = [];
      if (title !== card.title) {
        sets.push("title = ?");
        params.push(title);
      }
      if (description !== card.description) {
        sets.push("description = ?");
        params.push(description);
      }
      if (columnId !== card.column_id) {
        sets.push("column_id = ?");
        params.push(columnId);
      }
      if (ord !== card.ord) {
        sets.push("ord = ?");
        params.push(ord);
      }
      if (mutated) {
        sets.push("updated_at = ?");
        params.push(updatedAt);
      }
      if (sets.length > 0) {
        if (patch.force) {
          this.db
            .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('force_blank', '1')")
            .run();
        }
        try {
          this.db
            .prepare(`UPDATE cards SET ${sets.join(", ")} WHERE id = ?`)
            .run(...params, card.id);
        } catch (err) {
          if (err instanceof Error && err.message.includes(BLANK_GUARD_MSG)) {
            throw new BlankDescriptionRefusedError();
          }
          throw err;
        } finally {
          if (patch.force) {
            this.db.prepare("DELETE FROM meta WHERE key = 'force_blank'").run();
          }
        }
      }
      if (moves) this.compactColumn(moves.from?.id ?? card.column_id);

      return {
        ...cardFromRow(card),
        title,
        description,
        columnId,
        order: ord,
        updatedAt,
      };
    });
  }

  /**
   * Deleting a card cascades its dependency edges away, which would silently
   * unblock whatever was waiting on it. Refuse while dependents exist, naming
   * them, unless the caller passes force. The card's own blockers are not a
   * reason to refuse: nothing downstream loses information when they go.
   */
  deleteCard(
    projectId: string,
    slug: string,
    key: string,
    force = false,
  ): boolean | { blocked: DepRef[] } {
    const pre = this.cardRow(projectId, slug, key);
    if (pre && !force) {
      const dependents = this.dependentRefs(projectId, pre.id);
      if (dependents.length > 0) return { blocked: dependents };
    }
    return this.deleteCardRow(projectId, slug, key);
  }

  private deleteCardRow(projectId: string, slug: string, key: string): boolean {
    return this.mutate(projectId, () => {
      const card = this.cardRow(projectId, slug, key);
      if (!card) return false;
      const lastCol = this.columnRow(projectId, card.column_id);
      this.emit("card.deleted", projectId, {
        cardId: card.id,
        columnId: card.column_id,
        data: {
          title: card.title,
          lastColumnId: card.column_id,
          lastColumnTitle: lastCol?.title ?? null,
        },
      });
      this.db.prepare("DELETE FROM cards WHERE id = ?").run(card.id);
      this.compactColumn(card.column_id);
      return true;
    });
  }

  // ---- cross-board transfer -------------------------------------

  private firstColumn(projectId: string): ColumnRow | null {
    return (
      (this.db
        .prepare(
          "SELECT id, title, ord FROM columns WHERE project_id = ? ORDER BY ord LIMIT 1",
        )
        .get(projectId) as ColumnRow | undefined) ?? null
    );
  }

  private columnTitles(projectId: string): string[] {
    return (
      this.db
        .prepare("SELECT title FROM columns WHERE project_id = ? ORDER BY ord")
        .all(projectId) as { title: string }[]
    ).map((r) => r.title);
  }

  /** A column on one board by GUID or by title; an ambiguous title matches none. */
  private columnByKey(projectId: string, key: string): ColumnRow | null {
    const byId = this.columnRow(projectId, key);
    if (byId) return byId;
    const needle = key.trim().toLowerCase();
    const matches = (
      this.db
        .prepare(
          "SELECT id, title, ord FROM columns WHERE project_id = ? ORDER BY ord",
        )
        .all(projectId) as ColumnRow[]
    ).filter((c) => c.title.trim().toLowerCase() === needle);
    return matches.length === 1 ? matches[0] : null;
  }

  /**
   * Move a card to another board, carrying its identity and its history.
   *
   * The row is updated rather than deleted and recreated, which is what keeps
   * the GUID and the FTS entry alive across the move -- a delete and recreate
   * would start the card's life over with a blank log. The number comes from the target's
   * next_ticket, so the source number is retired rather than recycled.
   *
   * Dependency edges are same-board by construction, so any edge the card sits
   * on would be stranded by the move: refuse while one exists, naming it,
   * unless force drops them. Everything below runs in one transaction, so a
   * failure anywhere leaves the card on its original board untouched.
   */
  transferCard(
    projectKey: string,
    cardKey: string,
    targetKey: string,
    columnKey?: string,
    force = false,
  ): TransferResult | null {
    const source = this.projectRow(projectKey);
    if (!source) return null;
    const target = this.projectRow(targetKey);
    if (!target) return { ok: false, reason: "no-target", key: targetKey };
    if (target.id === source.id) return { ok: false, reason: "same-project" };

    return this.mutateEach([source.id, target.id], () => {
      const card = this.cardRow(source.id, source.slug, cardKey);
      if (!card) return { ok: false, reason: "no-card", key: cardKey } as const;

      const column =
        columnKey === undefined
          ? this.firstColumn(target.id)
          : this.columnByKey(target.id, columnKey);
      if (!column) {
        return {
          ok: false,
          reason: "no-column",
          key: columnKey ?? "(first column)",
          titles: this.columnTitles(target.id),
        } as const;
      }

      const closed = this.closedColumnId(source.id);
      const blockers = this.blockerRefs(source.id, source.slug, card.id, closed);
      const dependents = this.dependentRefs(source.id, card.id, closed);
      if (!force && (blockers.length > 0 || dependents.length > 0)) {
        return { ok: false, reason: "deps", blockers, dependents } as const;
      }
      const droppedDeps = Number(
        this.db
          .prepare("DELETE FROM card_deps WHERE card_id = ? OR blocker_id = ?")
          .run(card.id, card.id).changes,
      );

      const fromColumn = this.columnRow(source.id, card.column_id);
      const number = (
        this.db
          .prepare("SELECT next_ticket FROM projects WHERE id = ?")
          .get(target.id) as { next_ticket: number }
      ).next_ticket;
      const ord = (
        this.db
          .prepare("SELECT count(*) AS n FROM cards WHERE column_id = ?")
          .get(column.id) as { n: number }
      ).n;
      const now = new Date().toISOString();

      this.db
        .prepare(
          `UPDATE cards SET project_id = ?, column_id = ?, number = ?, ord = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(target.id, column.id, number, ord, now, card.id);
      this.db
        .prepare("UPDATE projects SET next_ticket = next_ticket + 1 WHERE id = ?")
        .run(target.id);

      // Restamp every before-image, the one the UPDATE above just triggered
      // included, so `cards versions` on the new ticket reads the card's whole
      // life instead of starting blank. Events move with it for the same
      // reason: both are keyed by project, and the card no longer lives there.
      this.db
        .prepare(
          "UPDATE card_history SET project_id = ?, number = ? WHERE card_id = ?",
        )
        .run(target.id, number, card.id);
      this.db
        .prepare("UPDATE events SET project_id = ? WHERE card_id = ?")
        .run(target.id, card.id);

      this.compactColumn(card.column_id);

      const from: TransferEnd = {
        projectSlug: source.slug,
        ticket: `${source.slug}-${card.number}`,
        columnTitle: fromColumn?.title ?? null,
      };
      const to: TransferEnd = {
        projectSlug: target.slug,
        ticket: `${target.slug}-${number}`,
        columnTitle: column.title,
      };
      this.emit("card.transferred", target.id, {
        cardId: card.id,
        columnId: column.id,
        data: {
          fromProjectId: source.id,
          toProjectId: target.id,
          fromTicket: from.ticket,
          toTicket: to.ticket,
          fromColumnTitle: from.columnTitle,
          toColumnTitle: to.columnTitle,
          droppedDeps,
        },
      });

      return {
        ok: true,
        card: {
          ...cardFromRow(card),
          number,
          columnId: column.id,
          order: ord,
          updatedAt: now,
        },
        from,
        to,
        droppedDeps,
      } as const;
    });
  }

  // ---- dependencies ---------------------------------------------

  /**
   * The two ends of a board's flow. Position is the default reading: the
   * first column is the claimable pool, the last is closed. Column titles are
   * renameable, so matching on "To Do" and "Done" would quietly empty the
   * ready set the day a board renames one; an override takes a column id or
   * title for a board whose flow does not run left to right. Returns null when
   * an override names no column on this board.
   */
  private anchorColumns(
    projectId: string,
    anchors: ReadyAnchors = {},
  ): { pool: ColumnRow; closed: ColumnRow } | { bad: string } | null {
    const cols = this.db
      .prepare("SELECT id, title, ord FROM columns WHERE project_id = ? ORDER BY ord")
      .all(projectId) as ColumnRow[];
    if (cols.length === 0) return null;
    const pick = (token: string): ColumnRow | undefined => {
      const needle = token.trim().toLowerCase();
      return (
        cols.find((c) => c.id === token) ??
        cols.find((c) => c.title.trim().toLowerCase() === needle)
      );
    };
    let pool = cols[0];
    let closed = cols[cols.length - 1];
    if (anchors.pool !== undefined) {
      const found = pick(anchors.pool);
      if (!found) return { bad: anchors.pool };
      pool = found;
    }
    if (anchors.closed !== undefined) {
      const found = pick(anchors.closed);
      if (!found) return { bad: anchors.closed };
      closed = found;
    }
    return { pool, closed };
  }

  /** The closed-column id under the default (positional) reading. */
  private closedColumnId(projectId: string): string | null {
    const row = this.db
      .prepare(
        "SELECT id FROM columns WHERE project_id = ? ORDER BY ord DESC LIMIT 1",
      )
      .get(projectId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  private depRefRows(
    projectId: string,
    slug: string,
    closedColumnId: string | null,
    sql: string,
    param: string,
  ): DepRef[] {
    const rows = this.db.prepare(sql).all(param) as (CardRow & {
      column_title: string;
    })[];
    return rows.map((r) => ({
      cardId: r.id,
      ticket: `${slug}-${r.number}`,
      title: r.title,
      columnId: r.column_id,
      columnTitle: r.column_title,
      closed: r.column_id === closedColumnId,
    }));
  }

  private blockerRefs(
    projectId: string,
    slug: string,
    cardId: string,
    closedColumnId: string | null,
  ): DepRef[] {
    return this.depRefRows(
      projectId,
      slug,
      closedColumnId,
      `SELECT c.*, col.title AS column_title
         FROM card_deps d
         JOIN cards c ON c.id = d.blocker_id
         JOIN columns col ON col.id = c.column_id
        WHERE d.card_id = ?
        ORDER BY c.number`,
      cardId,
    );
  }

  private dependentRefs(
    projectId: string,
    cardId: string,
    closedColumnId?: string | null,
  ): DepRef[] {
    const project = this.db
      .prepare("SELECT slug FROM projects WHERE id = ?")
      .get(projectId) as { slug: string } | undefined;
    if (!project) return [];
    return this.depRefRows(
      projectId,
      project.slug,
      closedColumnId === undefined ? this.closedColumnId(projectId) : closedColumnId,
      `SELECT c.*, col.title AS column_title
         FROM card_deps d
         JOIN cards c ON c.id = d.card_id
         JOIN columns col ON col.id = c.column_id
        WHERE d.blocker_id = ?
        ORDER BY c.number`,
      cardId,
    );
  }

  /** Direct blockers of a card, as ids. The walk in wouldCycle rides this. */
  private blockerIds(cardId: string): string[] {
    return (
      this.db
        .prepare("SELECT blocker_id FROM card_deps WHERE card_id = ?")
        .all(cardId) as { blocker_id: string }[]
    ).map((r) => r.blocker_id);
  }

  /**
   * Would adding "card is blocked by blocker" close a loop? It would exactly
   * when card is already reachable from blocker along blocked-by edges, so
   * walk out from blocker and see whether card turns up. Returns the offending
   * chain as ticket ids (card -> blocker -> ... -> card) so the refusal can
   * name it rather than just asserting a cycle exists.
   */
  private wouldCycle(
    slug: string,
    cardId: string,
    blockerId: string,
  ): string[] | null {
    const parent = new Map<string, string>();
    const seen = new Set<string>([blockerId]);
    const stack = [blockerId];
    while (stack.length > 0) {
      const current = stack.pop()!;
      for (const next of this.blockerIds(current)) {
        if (seen.has(next)) continue;
        parent.set(next, current);
        if (next === cardId) {
          // Walk the parent links back to blockerId, reverse into forward
          // order (blocker ... card), then front the card so the chain reads
          // as the loop the edge would close: card -> blocker -> ... -> card.
          const path = [next];
          let step: string | undefined = current;
          while (step !== undefined) {
            path.push(step);
            step = parent.get(step);
          }
          path.reverse();
          return [cardId, ...path].map((id) => this.ticketFor(slug, id));
        }
        seen.add(next);
        stack.push(next);
      }
    }
    return null;
  }

  private ticketFor(slug: string, cardId: string): string {
    const row = this.db
      .prepare("SELECT number FROM cards WHERE id = ?")
      .get(cardId) as { number: number } | undefined;
    return row ? `${slug}-${row.number}` : cardId;
  }

  /**
   * Record that `cardKey` is blocked by `blockerKey`. Both must live on the
   * same board. Re-adding an edge that already exists is a success, not an
   * error: the requested state is the state that results.
   */
  addDep(projectKey: string, cardKey: string, blockerKey: string): DepResult | null {
    const project = this.projectRow(projectKey);
    if (!project) return null;
    return this.mutate(project.id, () => {
      const card = this.cardRow(project.id, project.slug, cardKey);
      if (!card) return { ok: false, reason: "no-card", key: cardKey } as const;
      const blocker = this.cardRow(project.id, project.slug, blockerKey);
      if (!blocker) {
        return { ok: false, reason: "no-blocker", key: blockerKey } as const;
      }
      if (card.id === blocker.id) return { ok: false, reason: "self" } as const;

      const existing = this.db
        .prepare(
          "SELECT created_at FROM card_deps WHERE card_id = ? AND blocker_id = ?",
        )
        .get(card.id, blocker.id) as { created_at: string } | undefined;
      if (existing) {
        return {
          ok: true,
          dep: {
            cardId: card.id,
            blockerId: blocker.id,
            createdAt: existing.created_at,
          },
        } as const;
      }

      const chain = this.wouldCycle(project.slug, card.id, blocker.id);
      if (chain) return { ok: false, reason: "cycle", chain } as const;

      const createdAt = new Date().toISOString();
      this.db
        .prepare(
          "INSERT INTO card_deps (card_id, blocker_id, created_at) VALUES (?, ?, ?)",
        )
        .run(card.id, blocker.id, createdAt);
      this.emit("card.dep_added", project.id, {
        cardId: card.id,
        data: {
          ticket: `${project.slug}-${card.number}`,
          blockerId: blocker.id,
          blockerTicket: `${project.slug}-${blocker.number}`,
          blockerTitle: blocker.title,
        },
      });
      return {
        ok: true,
        dep: { cardId: card.id, blockerId: blocker.id, createdAt },
      } as const;
    });
  }

  removeDep(
    projectKey: string,
    cardKey: string,
    blockerKey: string,
  ): DepResult | null {
    const project = this.projectRow(projectKey);
    if (!project) return null;
    return this.mutate(project.id, () => {
      const card = this.cardRow(project.id, project.slug, cardKey);
      if (!card) return { ok: false, reason: "no-card", key: cardKey } as const;
      const blocker = this.cardRow(project.id, project.slug, blockerKey);
      if (!blocker) {
        return { ok: false, reason: "no-blocker", key: blockerKey } as const;
      }
      const result = this.db
        .prepare("DELETE FROM card_deps WHERE card_id = ? AND blocker_id = ?")
        .run(card.id, blocker.id);
      if (result.changes === 0) {
        return { ok: false, reason: "not-linked" } as const;
      }
      this.emit("card.dep_removed", project.id, {
        cardId: card.id,
        data: {
          ticket: `${project.slug}-${card.number}`,
          blockerId: blocker.id,
          blockerTicket: `${project.slug}-${blocker.number}`,
          blockerTitle: blocker.title,
        },
      });
      return {
        ok: true,
        dep: { cardId: card.id, blockerId: blocker.id, createdAt: "" },
      } as const;
    });
  }

  listDeps(projectKey: string, cardKey: string): CardDeps | null {
    const project = this.projectRow(projectKey);
    if (!project) return null;
    const card = this.cardRow(project.id, project.slug, cardKey);
    if (!card) return null;
    const closed = this.closedColumnId(project.id);
    return {
      blockers: this.blockerRefs(project.id, project.slug, card.id, closed),
      dependents: this.dependentRefs(project.id, card.id, closed),
    };
  }

  /** Every dependency edge on a board, for the board payload and the export. */
  private boardDeps(projectId: string): CardDep[] {
    const rows = this.db
      .prepare(
        `SELECT d.card_id AS cardId, d.blocker_id AS blockerId, d.created_at AS createdAt
           FROM card_deps d
           JOIN cards c ON c.id = d.card_id
          WHERE c.project_id = ?
          ORDER BY c.number, d.created_at`,
      )
      .all(projectId) as CardDep[];
    return rows;
  }

  /**
   * The claimable frontier: cards sitting in the pool column with no open
   * blocker, in board order. A blocker is open until its card reaches the
   * closed column, so moving the last blocker to Done is all it takes for a
   * dependent to surface here on the next call.
   */
  ready(
    projectKey: string,
    anchors: ReadyAnchors = {},
  ): ReadyCard[] | { bad: string } | null {
    const project = this.projectRow(projectKey);
    if (!project) return null;
    const cols = this.anchorColumns(project.id, anchors);
    if (cols === null) return [];
    if ("bad" in cols) return cols;
    const rows = this.db
      .prepare(
        `SELECT c.*, col.title AS column_title
           FROM cards c
           JOIN columns col ON col.id = c.column_id
          WHERE c.column_id = ?
            AND NOT EXISTS (
              SELECT 1 FROM card_deps d
                JOIN cards b ON b.id = d.blocker_id
               WHERE d.card_id = c.id AND b.column_id <> ?
            )
          ORDER BY c.ord, c.number`,
      )
      .all(cols.pool.id, cols.closed.id) as (CardRow & { column_title: string })[];
    return rows.map((r) => ({
      ...cardFromRow(r),
      ticket: `${project.slug}-${r.number}`,
      columnTitle: r.column_title,
    }));
  }

  // ---- versions / restore -------------------------------------------------

  /**
   * Resolve a card key for history purposes: live card first, then (for
   * deleted cards) the most recent before-image matching the ticket number
   * or GUID.
   */
  private historyCardId(
    projectId: string,
    slug: string,
    key: string,
  ): string | null {
    const live = this.cardRow(projectId, slug, key);
    if (live) return live.id;
    const byId = this.db
      .prepare(
        "SELECT card_id FROM card_history WHERE card_id = ? AND project_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(key, projectId) as { card_id: string } | undefined;
    if (byId) return byId.card_id;
    const num = parseTicketNumber(slug, key);
    if (num === null) return null;
    const byNum = this.db
      .prepare(
        "SELECT card_id FROM card_history WHERE project_id = ? AND number = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(projectId, num) as { card_id: string } | undefined;
    return byNum?.card_id ?? null;
  }

  listVersions(projectKey: string, key: string): CardVersion[] | null {
    const project = this.projectRow(projectKey);
    if (!project) return null;
    const cardId = this.historyCardId(project.id, project.slug, key);
    if (!cardId) return null;
    const rows = this.db
      .prepare(
        "SELECT * FROM card_history WHERE card_id = ? ORDER BY seq DESC",
      )
      .all(cardId) as HistoryRow[];
    return rows.map((r) => ({
      seq: r.seq,
      at: r.at,
      op: r.op,
      title: r.title,
      description: r.description,
      columnId: r.column_id,
      order: r.ord,
    }));
  }

  /**
   * Restore a card's title + description from a before-image (default: the
   * most recent one). A deleted card is resurrected with its original id and
   * ticket number, into its last column (or the first column if that column
   * is gone). Returns null when the card or version can't be found.
   */
  restoreCard(
    projectKey: string,
    key: string,
    version?: number,
  ): CardDetail | null {
    const project = this.projectRow(projectKey);
    if (!project) return null;
    return this.mutate(project.id, () => {
      const cardId = this.historyCardId(project.id, project.slug, key);
      if (!cardId) return null;
      const image = (
        version === undefined
          ? this.db
              .prepare(
                "SELECT * FROM card_history WHERE card_id = ? ORDER BY seq DESC LIMIT 1",
              )
              .get(cardId)
          : this.db
              .prepare(
                "SELECT * FROM card_history WHERE card_id = ? AND seq = ?",
              )
              .get(cardId, version)
      ) as HistoryRow | undefined;
      if (!image) return null;

      const live = this.db
        .prepare("SELECT * FROM cards WHERE id = ?")
        .get(cardId) as CardRow | undefined;
      const now = new Date().toISOString();

      if (live) {
        // Restore content fields. The image may hold an empty description
        // (e.g. pre-first-write); restore is deliberate, so force past the
        // blank guard.
        this.db
          .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('force_blank', '1')")
          .run();
        try {
          this.db
            .prepare(
              "UPDATE cards SET title = ?, description = ?, updated_at = ? WHERE id = ?",
            )
            .run(image.title, image.description, now, cardId);
        } finally {
          this.db.prepare("DELETE FROM meta WHERE key = 'force_blank'").run();
        }
        this.emit("card.restored", project.id, {
          cardId,
          columnId: live.column_id,
          data: { fromVersion: image.seq, resurrected: false },
        });
      } else {
        // Resurrect into the image's column, or the board's first column.
        const column =
          this.columnRow(project.id, image.column_id) ??
          ((this.db
            .prepare(
              "SELECT id, title, ord FROM columns WHERE project_id = ? ORDER BY ord LIMIT 1",
            )
            .get(project.id) as ColumnRow | undefined) ?? null);
        if (!column) return null;
        const ord = (
          this.db
            .prepare("SELECT count(*) AS n FROM cards WHERE column_id = ?")
            .get(column.id) as { n: number }
        ).n;
        this.db
          .prepare(
            `INSERT INTO cards (id, project_id, column_id, number, title, description, ord, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            image.card_id,
            project.id,
            column.id,
            image.number,
            image.title,
            image.description,
            ord,
            image.created_at,
            now,
          );
        // Keep next_ticket ahead of the resurrected number (normally already is).
        this.db
          .prepare(
            "UPDATE projects SET next_ticket = max(next_ticket, ? + 1) WHERE id = ?",
          )
          .run(image.number, project.id);
        this.emit("card.restored", project.id, {
          cardId: image.card_id,
          columnId: column.id,
          data: { fromVersion: image.seq, resurrected: true },
        });
      }

      const row = this.db
        .prepare("SELECT * FROM cards WHERE id = ?")
        .get(cardId) as CardRow;
      const col = this.columnRow(project.id, row.column_id);
      const closed = this.closedColumnId(project.id);
      return {
        ...cardFromRow(row),
        ticket: `${project.slug}-${row.number}`,
        columnTitle: col?.title ?? null,
        // A resurrected card comes back with no edges: deleting it cascaded
        // them away, and a before-image records the card, not its relations.
        blockers: this.blockerRefs(project.id, project.slug, row.id, closed),
        dependents: this.dependentRefs(project.id, row.id, closed),
      };
    });
  }

  // ---- history ------------------------------------------------------------

  history(projectKey: string, filter: HistoryFilter): Event[] | null {
    const project = this.projectRow(projectKey);
    if (!project) return null;
    const clauses = ["project_id = ?"];
    const params: (string | number)[] = [project.id];
    if (filter.cardId) {
      clauses.push("card_id = ?");
      params.push(filter.cardId);
    }
    if (filter.type) {
      const types = filter.type.split(",");
      clauses.push(`type IN (${types.map(() => "?").join(",")})`);
      params.push(...types);
    }
    if (filter.since) {
      clauses.push("at >= ?");
      params.push(filter.since);
    }
    let sql = `SELECT * FROM events WHERE ${clauses.join(" AND ")} ORDER BY at DESC`;
    if (
      typeof filter.limit === "number" &&
      Number.isFinite(filter.limit) &&
      filter.limit > 0
    ) {
      sql += " LIMIT ?";
      params.push(filter.limit);
    }
    const rows = this.db.prepare(sql).all(...params) as EventRow[];
    return rows.map(eventFromRow);
  }

  /** History-tolerant card key resolution for the card-history endpoint. */
  resolveHistoryCardId(projectKey: string, key: string): string {
    const project = this.projectRow(projectKey);
    if (!project) return key;
    return this.historyCardId(project.id, project.slug, key) ?? key;
  }

  // ---- search primitives --------------------------------------------------

  // Turns a CardScope into a SQL fragment plus params. Shared by every search
  // path so every search filters the same way.
  private scopeClause(scope: CardScope): { sql: string; params: string[] } {
    const clauses: string[] = [];
    const params: string[] = [];
    if (scope.projectId) {
      clauses.push("c.project_id = ?");
      params.push(scope.projectId);
    }
    if (scope.columnId) {
      clauses.push("c.column_id = ?");
      params.push(scope.columnId);
    }
    if (scope.since) {
      clauses.push("c.updated_at >= ?");
      params.push(scope.since);
    }
    if (scope.until) {
      clauses.push("c.updated_at <= ?");
      params.push(normalizeUntil(scope.until));
    }
    return { sql: clauses.length ? `AND ${clauses.join(" AND ")}` : "", params };
  }

  searchLexical(opts: LexicalQuery): LexicalHit[] {
    const match = toMatchQuery(opts.query);
    if (match === null) return [];
    const scope = this.scopeClause(opts);
    // snippet() with column -1 windows the best-matching column (title or
    // description) around the match, wrapping each matched term in the
    // SNIPPET_MARK bytes for consumers to render as a highlight. 24 tokens
    // keeps it a one-liner in the CLI and the palette.
    return this.db
      .prepare(
        `SELECT c.id AS cardId, bm25(cards_fts) AS score,
                snippet(cards_fts, -1, ?, ?, '...', 24) AS snippet
           FROM cards_fts
           JOIN cards c ON c.rowid = cards_fts.rowid
          WHERE cards_fts MATCH ? ${scope.sql}
          ORDER BY score
          LIMIT ?`,
      )
      .all(
        SNIPPET_MARK_START,
        SNIPPET_MARK_END,
        match,
        ...scope.params,
        opts.limit,
      ) as LexicalHit[];
  }

  cardsInScope(scope: CardScope): CardTextRow[] {
    const s = this.scopeClause(scope);
    return this.db
      .prepare(
        `SELECT c.id AS cardId, c.title AS title, c.description AS description
           FROM cards c
          WHERE 1=1 ${s.sql}`,
      )
      .all(...s.params) as CardTextRow[];
  }

  searchHitDetails(cardIds: string[]): Map<string, SearchHitDetail> {
    const out = new Map<string, SearchHitDetail>();
    if (cardIds.length === 0) return out;
    const holes = cardIds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT c.id AS cardId, p.slug AS projectSlug, p.name AS projectName,
                c.number AS number, col.title AS columnTitle, c.title AS title,
                c.description AS description, c.updated_at AS updatedAt
           FROM cards c
           JOIN projects p ON p.id = c.project_id
           JOIN columns col ON col.id = c.column_id
          WHERE c.id IN (${holes})`,
      )
      .all(...cardIds) as (Omit<SearchHitDetail, "ticket"> & { number: number })[];

    for (const r of rows) {
      out.set(r.cardId, {
        cardId: r.cardId,
        ticket: `${r.projectSlug}-${r.number}`,
        projectSlug: r.projectSlug,
        projectName: r.projectName,
        columnTitle: r.columnTitle,
        title: r.title,
        description: r.description,
        updatedAt: r.updatedAt,
      });
    }
    return out;
  }

  // ---- import (migration) -------------------------------------------------

  /**
   * Bulk-insert a legacy JSON database. Used by migrate-sqlite only. `deps` is
   * optional on the way in: every export written before dependencies existed lacks the key
   * entirely, and a restore from one of those has to keep working.
   */
  importLegacy(legacy: {
    projects: Project[];
    boards: Record<string, Omit<Board, "deps"> & { deps?: CardDep[] }>;
    events: Event[];
  }): void {
    this.tx(() => {
      const insProject = this.db.prepare(
        `INSERT INTO projects (id, slug, name, created_at, completed_at, next_ticket)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const insColumn = this.db.prepare(
        "INSERT INTO columns (id, project_id, title, ord) VALUES (?, ?, ?, ?)",
      );
      const insCard = this.db.prepare(
        `INSERT INTO cards (id, project_id, column_id, number, title, description, ord, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of legacy.projects) {
        const board = legacy.boards[p.id];
        insProject.run(
          p.id,
          p.slug,
          p.name,
          p.createdAt,
          p.completedAt,
          board?.nextTicket ?? 1,
        );
        if (!board) continue;
        for (const c of board.columns) insColumn.run(c.id, p.id, c.title, c.order);
        for (const c of board.cards)
          insCard.run(
            c.id,
            p.id,
            c.columnId,
            c.number,
            c.title,
            c.description,
            c.order,
            c.createdAt,
            c.updatedAt,
          );
      }
      // Deps come after every card is in place: the FKs are enforced, so an
      // edge inserted before its endpoints exist would abort the import.
      const insDep = this.db.prepare(
        "INSERT OR IGNORE INTO card_deps (card_id, blocker_id, created_at) VALUES (?, ?, ?)",
      );
      for (const p of legacy.projects) {
        for (const d of legacy.boards[p.id]?.deps ?? []) {
          insDep.run(d.cardId, d.blockerId, d.createdAt);
        }
      }
      const insEvent = this.db.prepare(
        `INSERT INTO events (id, project_id, type, card_id, column_id, at, data)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const e of legacy.events)
        insEvent.run(
          e.id,
          e.projectId,
          e.type,
          e.cardId ?? null,
          e.columnId ?? null,
          e.at,
          JSON.stringify(e.data),
        );
    });
  }

  // ---- JSON export -------------------------------------------------------

  /** Full database in the legacy db.json shape (complete restore source). */
  toLegacyObject(): {
    projects: Project[];
    boards: Record<string, Board>;
    events: Event[];
  } {
    const projectRows = this.db
      .prepare("SELECT * FROM projects ORDER BY created_at")
      .all() as ProjectRow[];
    const boards: Record<string, Board> = {};
    for (const p of projectRows) {
      boards[p.id] = this.getBoard(p.id)!;
    }
    const events = (
      this.db
        .prepare("SELECT * FROM events ORDER BY at, rowid")
        .all() as EventRow[]
    ).map(eventFromRow);
    return { projects: projectRows.map(projectFromRow), boards, events };
  }

  private scheduleExport(): void {
    if (!this.exportPath || this.exportTimer) return;
    this.exportTimer = setTimeout(() => {
      this.exportTimer = null;
      this.exportNow().catch((err) =>
        console.error("[store] JSON export failed:", err),
      );
    }, 1000);
    this.exportTimer.unref?.();
  }

  async exportNow(): Promise<void> {
    if (!this.exportPath) return;
    const json = JSON.stringify(this.toLegacyObject(), null, 2);
    const tmp = `${this.exportPath}.tmp`;
    await fsp.writeFile(tmp, json, "utf8");
    await fsp.rename(tmp, this.exportPath);
  }
}

// ---- module singleton ------------------------------------------------------

let singleton: Store | null = null;

export function initStore(opts: StoreOptions): Store {
  if (singleton) singleton.close();
  singleton = new Store(opts);
  return singleton;
}

export function getStore(): Store {
  if (!singleton) throw new Error("store not initialized");
  return singleton;
}
