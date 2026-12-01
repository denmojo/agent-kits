// Pure query helper: no database, no network. Deterministic and unit-testable
// on its own.

// FTS5 MATCH has its own syntax (OR, NEAR, quotes, wildcards, column filters),
// and raw user input routinely contains characters that are syntax errors there
// ("kdev-12" parses as a NOT). Reduce the query to bare tokens, quote each one,
// and add a trailing wildcard so a partial word still matches while typing.
export function toMatchQuery(raw: string): string | null {
  const tokens = raw
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t}"*`).join(" ");
}
