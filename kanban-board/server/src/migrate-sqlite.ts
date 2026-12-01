/**
 * One-shot migration: legacy JSON store (db.json + archive/*.json) into the
 * SQLite database. Refuses to run if the target already exists. Verifies the
 * import by regenerating the legacy shape from SQLite and deep-comparing it
 * against the source (archives fold into the events table).
 *
 * Usage: tsx src/migrate-sqlite.ts [path/to/db.json] [path/to/kanban.db]
 */
import { existsSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "./store.js";
import type { Board, Event, Project } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "../data");

type Legacy = {
  projects: Project[];
  boards: Record<string, Board>;
  events: Event[];
};

function fail(msg: string): never {
  console.error(`[migrate-sqlite] FAIL: ${msg}`);
  process.exit(1);
}

function sortById<T extends { id: string }>(xs: T[]): T[] {
  return [...xs].sort((a, b) => a.id.localeCompare(b.id));
}

/** Key-order-insensitive canonical form for comparison. */
function canonical(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === "object") {
    return Object.fromEntries(
      Object.keys(x as Record<string, unknown>)
        .sort()
        .map((k) => [k, canonical((x as Record<string, unknown>)[k])]),
    );
  }
  return x;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

const sourcePath = process.argv[2] ?? path.join(DATA_DIR, "db.json");
const targetPath = process.argv[3] ?? path.join(DATA_DIR, "kanban.db");
const archiveDir = path.join(path.dirname(sourcePath), "archive");

if (existsSync(targetPath)) {
  fail(`target ${targetPath} already exists; refusing to overwrite`);
}
if (!existsSync(sourcePath)) {
  fail(`source ${sourcePath} not found`);
}

const legacy = JSON.parse(readFileSync(sourcePath, "utf8")) as Legacy;
for (const p of legacy.projects) {
  if (p.completedAt === undefined) p.completedAt = null;
}

const archivedEvents: Event[] = [];
let archiveFiles: string[] = [];
if (existsSync(archiveDir)) {
  archiveFiles = readdirSync(archiveDir).filter((f) => f.endsWith(".json"));
  for (const f of archiveFiles.sort()) {
    const parsed = JSON.parse(readFileSync(path.join(archiveDir, f), "utf8"));
    if (Array.isArray(parsed)) archivedEvents.push(...parsed as Event[]);
  }
}

// Archives are older events that were split out of the live store on project
// completion; fold them back in ahead of the live tail.
const allEvents = [...archivedEvents, ...legacy.events];
const seen = new Set<string>();
for (const e of allEvents) {
  if (seen.has(e.id)) fail(`duplicate event id across source + archives: ${e.id}`);
  seen.add(e.id);
}

const store = new Store({ dbPath: targetPath });

// Verification failures must remove the bad database so a rerun starts clean.
function failVerify(msg: string): never {
  store.close();
  try {
    unlinkSync(targetPath);
  } catch {
    /* already gone */
  }
  fail(msg);
}

try {
  store.importLegacy({
    projects: legacy.projects,
    boards: legacy.boards,
    events: allEvents,
  });

  // ---- verification -------------------------------------------------------
  const out = store.toLegacyObject();

  if (!deepEqual(sortById(out.projects), sortById(legacy.projects))) {
    failVerify("projects mismatch after import");
  }
  for (const p of legacy.projects) {
    const src = legacy.boards[p.id];
    const dst = out.boards[p.id];
    if (!src || !dst) failVerify(`board missing for ${p.slug}`);
    if (src.nextTicket !== dst.nextTicket) failVerify(`nextTicket mismatch for ${p.slug}`);
    if (!deepEqual(sortById(src.columns), sortById(dst.columns)))
      failVerify(`columns mismatch for ${p.slug}`);
    if (!deepEqual(sortById(src.cards), sortById(dst.cards)))
      failVerify(`cards mismatch for ${p.slug}`);
  }
  if (!deepEqual(sortById(out.events), sortById(allEvents))) {
    failVerify("events mismatch after import (live + archives)");
  }

  console.log(`[migrate-sqlite] OK: ${targetPath}`);
  console.log(`  projects: ${out.projects.length}`);
  console.log(
    `  columns:  ${Object.values(out.boards).reduce((n, b) => n + b.columns.length, 0)}`,
  );
  console.log(
    `  cards:    ${Object.values(out.boards).reduce((n, b) => n + b.cards.length, 0)}`,
  );
  console.log(
    `  events:   ${out.events.length} (${legacy.events.length} live + ${archivedEvents.length} archived from ${archiveFiles.length} files)`,
  );
  console.log("  verification: exported legacy shape matches source, byte-for-byte fields");
  store.close();
} catch (err) {
  store.close();
  // Leave no half-imported database behind; the run is all-or-nothing.
  try {
    unlinkSync(targetPath);
  } catch {
    /* already gone */
  }
  throw err;
}
