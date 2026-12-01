import express from "express";
import type { Router } from "express";
import fs from "node:fs";
import path from "node:path";

// Serve the built web board (client/dist) from the API server itself, so the
// board and /api share one origin and one Node HTTP server.
//
// The board used to be served by the Vite dev server, which forwards /api to
// this server through its bundled http-proxy. That proxy aborts the upstream
// request only on the incoming request's `aborted` event, which Node 26 never
// emits once a GET body has been read, so every SSE stream a browser closed or
// rebuilt stayed open upstream (64 open against 7 browser connections).
// Serving the build directly takes the proxy out of the path: a closed tab
// closes its socket here, and events.ts's `close` handler runs.
//
// Returns null when the build is missing, so a fresh clone or a test run with
// no `npm run build -w client` still boots the API; /api routes never depend on
// it. The client routes by hash (#board), so no history fallback is needed.
export function clientStatic(distDir: string): Router | null {
  const index = path.join(distDir, "index.html");
  if (!fs.existsSync(index)) return null;

  const router = express.Router();
  // Vite fingerprints everything under assets/, so those can be cached hard;
  // index.html must always revalidate or a rebuild would not reach open tabs.
  router.use(
    express.static(distDir, {
      index: "index.html",
      setHeaders(res, filePath) {
        if (filePath.startsWith(path.join(distDir, "assets") + path.sep)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    }),
  );
  return router;
}
