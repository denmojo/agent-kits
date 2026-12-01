import path from "node:path";
import { fileURLToPath } from "node:url";
import { initStore } from "./store.js";
import { createApp } from "./app.js";
import { parseList } from "./security.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// The live database (SQLite, WAL). KANBAN_EXPORT_PATH, when set, also gets a
// debounced full-fidelity JSON export after every change: a readable backup
// and the restore source for migrate-sqlite. Unset = no export.
const DB_PATH =
  process.env.KANBAN_DB_PATH ?? path.resolve(__dirname, "../data/kanban.db");
const EXPORT_PATH = process.env.KANBAN_EXPORT_PATH ?? null;

initStore({ dbPath: DB_PATH, exportPath: EXPORT_PATH });

const PORT = Number(process.env.PORT ?? 3001);

// The built web board, same origin as the API. KANBAN_CLIENT_DIST overrides
// the default sibling-workspace path.
const CLIENT_DIST =
  process.env.KANBAN_CLIENT_DIST ?? path.resolve(__dirname, "../../client/dist");
// Extra Host names the board answers to; localhost, 127.0.0.1 and ::1 are
// always allowed.
const ALLOWED_HOSTS = parseList(process.env.KANBAN_ALLOWED_HOSTS);
// Answer Tailscale clients as well as loopback. Anything else, the home LAN
// included, gets 403.
const ALLOW_TAILNET = process.env.KANBAN_ALLOW_TAILNET === "1";
const app = createApp({
  clientDist: CLIENT_DIST,
  allowedHosts: ALLOWED_HOSTS,
  allowTailnet: ALLOW_TAILNET,
});

// Addresses to listen on, loopback by default. A failed bind (say a Tailscale
// address that is not up yet at boot) exits non-zero so a service manager can
// retry, rather than the server running half-bound and unreachable.
const BIND = parseList(process.env.KANBAN_BIND);
for (const addr of BIND.length ? BIND : ["127.0.0.1", "::1"]) {
  const server = app.listen(PORT, addr, () => {
    const shown = addr.includes(":") ? `[${addr}]` : addr;
    console.log(`[server] listening on http://${shown}:${PORT}`);
  });
  server.on("error", (err) => {
    console.error(`[server] cannot listen on ${addr}:${PORT}: ${err.message}`);
    process.exit(1);
  });
}
