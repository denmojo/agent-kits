import type { Store } from "./store.js";
import type { CardScope, SearchHitDetail } from "./types.js";

export type SearchRequest = CardScope & {
  q: string;
  limit?: number;
};

export type SearchHit = SearchHitDetail & {
  score: number;
  snippet: string;
};

export type SearchResponse = {
  hits: SearchHit[];
};

export const DEFAULT_LIMIT = 20;
// Upper bound on how many hits a single search can return, regardless of what
// a caller asks for. Guards against an absurd or malicious ?limit= value
// forcing a huge slice/hydration pass.
export const MAX_LIMIT = 100;
const SNIPPET_LEN = 200;

// `??` only substitutes on null/undefined, not on NaN, 0, or a negative
// number, so an unvalidated `req.limit` can zero out a search (NaN/0) or turn
// a "limit" into a "drop the last N" (negative). Every caller of search() -
// the HTTP route, the CLI, the UI - funnels through here, so this is the one
// place that needs to guard against a bad value rather than each call site.
export function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) {
    return DEFAULT_LIMIT;
  }
  const truncated = Math.trunc(limit);
  return Math.min(Math.max(truncated, 1), MAX_LIMIT);
}

function snippet(detail: SearchHitDetail): string {
  const text = detail.description.trim();
  if (text.length <= SNIPPET_LEN) return text;
  return `${text.slice(0, SNIPPET_LEN).trimEnd()}...`;
}

// Keyword search over card titles and descriptions (SQLite FTS5, ranked by
// BM25). FTS5's snippet() windows each hit around its match with the matched
// terms marked; the plain description prefix is the fallback for a hit whose
// snippet came back empty.
export function search(store: Store, req: SearchRequest): SearchResponse {
  const limit = normalizeLimit(req.limit);
  const lexical = store.searchLexical({
    projectId: req.projectId,
    columnId: req.columnId,
    since: req.since,
    until: req.until,
    query: req.q,
    limit,
  });
  const details = store.searchHitDetails(lexical.map((h) => h.cardId));

  const hits: SearchHit[] = [];
  for (const h of lexical) {
    const detail = details.get(h.cardId);
    if (!detail) continue; // deleted between ranking and hydration
    hits.push({
      ...detail,
      // bm25() is lower-is-better; flip it so a larger score is a better hit.
      score: -h.score,
      snippet: h.snippet || snippet(detail),
    });
  }
  return { hits };
}
