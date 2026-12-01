import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "./store.js";
import { DEFAULT_LIMIT, MAX_LIMIT, normalizeLimit, search } from "./search.js";
import { SNIPPET_MARK_END, SNIPPET_MARK_START } from "./types.js";

let store: Store;

beforeEach(() => {
  store = new Store({ dbPath: ":memory:" });
  const project = store.createProject("Kanban Devtool", "kdev")!;
  const board = store.getBoard("kdev")!;
  const todo = board.columns[0].id;
  store.createCard(project.id, todo, "Backup SQLite databases", "nightly snapshot rotation");
  store.createCard(project.id, todo, "Radio digital modes", "winlink and js8call setup");
});

afterEach(() => {
  store.close();
});

describe("search", () => {
  it("finds a card by an exact word in its title", async () => {
    const res = await search(store, { q: "radio" });
    expect(res.hits.map((h) => h.title)).toEqual(["Radio digital modes"]);
  });

  it("returns no hits and does not throw for a query of only punctuation", async () => {
    const res = await search(store, { q: "!!!" });
    expect(res.hits).toEqual([]);
  });

  it("scopes results to a project when one is given", async () => {
    const other = store.createProject("Other", "oth")!;
    const board = store.getBoard("oth")!;
    store.createCard(other.id, board.columns[0].id, "Backup the truck", "unrelated");

    const res = await search(store, { q: "backup", projectId: other.id });
    expect(res.hits.map((h) => h.title)).toEqual(["Backup the truck"]);
  });

});

describe("limit validation", () => {
  // 25 extra cards + the "Backup SQLite databases" seed card = 26 lexical
  // matches for "backup", comfortably more than DEFAULT_LIMIT (20) so an
  // unvalidated limit's effect (zero, distorted, or uncapped) is observable
  // rather than accidentally masked by a small corpus.
  beforeEach(() => {
    const project = store.getProject("kdev")!;
    const board = store.getBoard("kdev")!;
    const todo = board.columns[0].id;
    for (let i = 0; i < 25; i++) {
      store.createCard(project.id, todo, `Backup task ${i}`, "routine");
    }
  });

  it("falls back to the default limit when limit is NaN, not zero", async () => {
    const baseline = await search(store, { q: "backup" });
    const res = await search(
      store,
      { q: "backup", limit: Number("abc") },
    );
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.length).toBe(baseline.hits.length);
    expect(res.hits.length).toBe(DEFAULT_LIMIT);
  });

  it("falls back to the default limit for a zero or negative limit, not a distorted slice", async () => {
    const baseline = await search(store, { q: "backup" });

    const zero = await search(store, { q: "backup", limit: 0 });
    expect(zero.hits.length).toBe(baseline.hits.length);

    // A negative limit isn't "zero results", it's Array.slice(0, -5) silently
    // becoming "all but the last 5" -- also wrong, and different from both
    // zero and the default, so assert it lands back on the same default too.
    const negative = await search(
      store,
      { q: "backup", limit: -5 },
    );
    expect(negative.hits.length).toBe(baseline.hits.length);
  });

  it("respects an explicit, in-range limit exactly", async () => {
    const res = await search(store, { q: "backup", limit: 3 });
    expect(res.hits).toHaveLength(3);
  });

  it("clamps a limit above MAX_LIMIT rather than honoring it verbatim", () => {
    expect(normalizeLimit(100_000)).toBe(MAX_LIMIT);
    expect(normalizeLimit(MAX_LIMIT)).toBe(MAX_LIMIT);
    expect(normalizeLimit(MAX_LIMIT - 1)).toBe(MAX_LIMIT - 1);
  });

  it("truncates a fractional limit to an integer and returns at least one hit, not zero", async () => {
    const res = await search(store, { q: "backup", limit: 0.5 });
    expect(res.hits.length).toBeGreaterThanOrEqual(1);
    expect(res.hits.length).toBeLessThanOrEqual(1); // 0.5 truncates to 0, clamped to 1
  });

  it("truncates a fractional limit toward zero without rounding up", async () => {
    const res = await search(store, { q: "backup", limit: 3.7 });
    expect(res.hits).toHaveLength(3);
  });

  it("ensures normalizeLimit always returns a positive integer", () => {
    expect(Number.isInteger(normalizeLimit(0.5))).toBe(true);
    expect(normalizeLimit(0.5)).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(normalizeLimit(3.7))).toBe(true);
    expect(normalizeLimit(3.7)).toBe(3);
    expect(Number.isInteger(normalizeLimit(50))).toBe(true);
  });

  // An explicit limit above the default has to be honored up to MAX_LIMIT.
  it("returns as many hits as an explicit limit asks for when that many match", async () => {
    const project = store.getProject("kdev")!;
    const board = store.getBoard("kdev")!;
    const todo = board.columns[0].id;
    // 25 already added above + 55 more + 1 seed = 81 lexical matches for
    // "backup", comfortably more than the default limit.
    for (let i = 25; i < 80; i++) {
      store.createCard(project.id, todo, `Backup task ${i}`, "routine");
    }
    const res = await search(store, { q: "backup", limit: 80 });
    expect(res.hits).toHaveLength(80);
  });
});

describe("match snippets", () => {
  // An earlier snippet was the first 200 chars of the description, so a
  // match at character 900 rendered an opening paragraph containing none of
  // the query. The snippet has to be a window around the match itself, with
  // the matched terms marked for the CLI and the palette to highlight.
  it("windows a lexical snippet around a match deep in the description, terms marked", async () => {
    const project = store.getProject("kdev")!;
    const board = store.getBoard("kdev")!;
    const todo = board.columns[0].id;
    const filler = Array.from({ length: 80 }, (_, i) => `filler word ${i}`).join(" ");
    store.createCard(
      project.id,
      todo,
      "Long ledger note",
      `${filler} and at the very end the goldback ledger appears`,
    );

    const res = await search(store, { q: "goldback" });
    const hit = res.hits.find((h) => h.title === "Long ledger note")!;

    expect(hit.snippet).toContain(`${SNIPPET_MARK_START}goldback${SNIPPET_MARK_END}`);
    expect(hit.snippet).not.toContain("filler word 0");
  });

  it("marks a title-only match in the snippet rather than showing an unmatched description head", async () => {
    const res = await search(store, { q: "radio" });
    const hit = res.hits.find((h) => h.title === "Radio digital modes")!;
    expect(hit.snippet).toContain(`${SNIPPET_MARK_START}Radio${SNIPPET_MARK_END}`);
  });

});
