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

// One blocked-by edge: cardId cannot start until blockerId closes.
export type CardDep = {
  cardId: string;
  blockerId: string;
  createdAt: string;
};

// A dependency edge rendered for display: the other card's ticket, title, and
// column, plus whether it counts as closed (sitting in the board's last column).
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

// Card enriched by GET /cards/:id with its display ticket id and column title,
// so a single request carries everything `cards show` prints.
export type CardDetail = Card & {
  ticket: string;
  columnTitle: string | null;
  blockers: DepRef[];
  dependents: DepRef[];
};

// A card on the ready frontier, as GET /ready returns it.
export type ReadyCard = Card & { ticket: string; columnTitle: string };

// Where a card came from and where it landed, as POST /cards/:id/transfer
// returns it. The two tickets differ: a cross-board move is the one
// move that changes a card's ticket id.
export type TransferEnd = {
  projectSlug: string;
  ticket: string;
  columnTitle: string | null;
};

export type TransferResult = {
  ok: true;
  card: Card;
  from: TransferEnd;
  to: TransferEnd;
  droppedDeps: number;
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

export type EventType =
  | "card.created"
  | "card.moved"
  | "card.renamed"
  | "card.description_changed"
  | "card.deleted"
  | "card.restored"
  | "card.dep_added"
  | "card.dep_removed"
  | "column.created"
  | "column.renamed"
  | "column.moved"
  | "column.deleted"
  | "project.created"
  | "project.renamed"
  | "project.completed"
  | "project.reopened"
  | "project.deleted";

// One before-image row from the server's card_history table (newest first).
export type CardVersion = {
  seq: number;
  at: string;
  op: "update" | "delete";
  title: string;
  description: string;
  columnId: string;
  order: number;
};

export type Event = {
  id: string;
  at: string;
  projectId: string;
  type: EventType;
  cardId?: string;
  columnId?: string;
  data: Record<string, unknown>;
};

// Highlight markers wrapping each matched term in a lexical hit's snippet.
// Mirrors SNIPPET_MARK_START/END in server/src/types.ts; keep in sync.
export const SNIPPET_MARK_START = "\u0001";
export const SNIPPET_MARK_END = "\u0002";

export type SearchHit = {
  cardId: string;
  ticket: string;
  projectSlug: string;
  projectName: string;
  columnTitle: string;
  title: string;
  description: string;
  updatedAt: string;
  score: number;
  snippet: string;
};

export type SearchResponse = {
  hits: SearchHit[];
};
