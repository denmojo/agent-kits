export type Column = {
  id: string;
  title: string;
  order: number;
};

export type Card = {
  id: string;
  number: number;            // per-project monotonic ticket number; display id = `${slug}-${number}`
  columnId: string;
  title: string;
  description: string;
  order: number;
  createdAt: string;
  updatedAt: string;
};

/**
 * One blocked-by edge: `cardId` cannot start until `blockerId` closes. Both
 * cards always belong to the same project; there are no cross-board edges.
 */
export type CardDep = {
  cardId: string;
  blockerId: string;
  createdAt: string;
};

/**
 * A dependency edge rendered for display: the other card's ticket, title, and
 * column, plus whether it counts as closed (in the board's closed column).
 */
export type DepRef = {
  cardId: string;
  ticket: string;
  title: string;
  columnId: string;
  columnTitle: string;
  closed: boolean;
};

export type CardDeps = {
  blockers: DepRef[];
  dependents: DepRef[];
};

export type Board = {
  columns: Column[];
  cards: Card[];
  nextTicket: number;        // next ticket number to assign on this board (starts at 1)
  deps: CardDep[];           // blocked-by edges among this board's cards
};

export type Project = {
  id: string;
  slug: string;              // unique human id; URL identifier + ticket prefix; immutable
  name: string;
  createdAt: string;
  completedAt: string | null;
};

/**
 * A project plus its derived last-activity timestamp: the newest event in its
 * log, falling back to createdAt when the log is empty. Derived on read, never
 * stored and never written to the JSON export (the events are the source of
 * truth). Returned by the projects list endpoint only.
 */
export type ProjectSummary = Project & { lastModified: string };

export type EventType =
  | "card.created"
  | "card.moved"
  | "card.renamed"
  | "card.description_changed"
  | "card.deleted"
  | "card.restored"
  | "card.dep_added"
  | "card.dep_removed"
  | "card.transferred"
  | "column.created"
  | "column.renamed"
  | "column.moved"
  | "column.deleted"
  | "project.created"
  | "project.renamed"
  | "project.completed"
  | "project.reopened"
  | "project.deleted";

export type Event = {
  id: string;
  at: string;
  projectId: string;
  type: EventType;
  cardId?: string;
  columnId?: string;
  data: Record<string, unknown>;
};

export type Database = {
  projects: Project[];
  boards: Record<string, Board>;
  events: Event[];
};

export type CardScope = {
  projectId?: string;
  columnId?: string;
  since?: string;
  until?: string;
};

export type LexicalQuery = CardScope & { query: string; limit: number };

// Highlight markers wrapping each matched term in a lexical snippet. Control
// characters rather than markup: card text can legitimately contain any
// printable sequence, but never these bytes, so consumers (the CLI, the
// palette) can split on them without an escaping scheme. The client keeps its
// own copy in src/lib/api.ts; keep the values in sync.
export const SNIPPET_MARK_START = "\u0001";
export const SNIPPET_MARK_END = "\u0002";

export type LexicalHit = { cardId: string; score: number; snippet: string };
export type CardTextRow = { cardId: string; title: string; description: string };
export type SearchHitDetail = {
  cardId: string;
  ticket: string;
  projectSlug: string;
  projectName: string;
  columnTitle: string;
  title: string;
  description: string;
  updatedAt: string;
};
