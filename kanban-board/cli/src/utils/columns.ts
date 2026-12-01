import { api } from "../api.js";
import type { Board, Column } from "../types.js";

export type ColumnRow = Column & { cardCount: number };

/** Columns in board order, each carrying its card count. */
export function columnRows(board: Board): ColumnRow[] {
  return [...board.columns]
    .sort((a, b) => a.order - b.order)
    .map((col) => ({
      ...col,
      cardCount: board.cards.filter((c) => c.columnId === col.id).length,
    }));
}

export async function listColumns(projectId: string): Promise<ColumnRow[]> {
  return columnRows(await api.getBoard(projectId));
}

/**
 * Accept either a column GUID or a column title wherever the CLI takes a
 * columnId, so the common case ("move this to In Progress") needs no lookup.
 * Title matching is case-insensitive and trims surrounding space; an ambiguous
 * title is an error rather than a guess.
 */
export async function resolveColumnId(
  projectId: string,
  token: string
): Promise<string> {
  const cols = await listColumns(projectId);
  const exact = cols.find((c) => c.id === token);
  if (exact) return exact.id;

  const needle = token.trim().toLowerCase();
  const byTitle = cols.filter((c) => c.title.trim().toLowerCase() === needle);
  if (byTitle.length === 1) return byTitle[0].id;

  if (byTitle.length > 1) {
    throw new Error(
      `Column title "${token}" is ambiguous in this project (${byTitle.length} columns share it). Pass the id instead: ` +
        byTitle.map((c) => c.id).join(", ")
    );
  }

  throw new Error(
    `No column matches "${token}". Columns in this project: ` +
      (cols.length
        ? cols.map((c) => `"${c.title}"`).join(", ")
        : "(none)") +
      ". List them with: kanban columns list " +
      projectId
  );
}
