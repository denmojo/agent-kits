/** The human display id for a card. */
export function formatTicket(slug: string, num: number): string {
  return `${slug}-${num}`;
}

/**
 * Parse a card key into a ticket number. Accepts a bare `<n>` or the exact
 * ticket `<slug>-<n>`; a `<prefix>-<n>` whose prefix is not this project's
 * slug is rejected (prevents `mshop-7` resolving on the kdev board). Returns
 * null if neither form matches. Raw-GUID resolution happens in the store's
 * SQL lookup, not here.
 */
export function parseTicketNumber(slug: string, key: string): number | null {
  if (/^\d+$/.test(key)) return Number(key);
  const m = key.match(/^(.+)-(\d+)$/);
  if (!m) return null;
  if (m[1] !== slug) return null;
  return Number(m[2]);
}
