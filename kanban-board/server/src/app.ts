import express from "express";
import type { Request, Response, NextFunction } from "express";
import { projectsRouter } from "./routes/projects.js";
import { columnsRouter } from "./routes/columns.js";
import { cardsRouter } from "./routes/cards.js";
import { historyRouter } from "./routes/history.js";
import { eventsRouter } from "./routes/events.js";
import { searchRouter } from "./routes/search.js";
import { clientStatic } from "./client-static.js";
import { getStore } from "./store.js";
import { clientGuard, hostGuard } from "./security.js";
import type { Project } from "./types.js";

// Augment Express's Request with the resolved project (set by the middleware).
declare module "express-serve-static-core" {
  interface Request {
    project?: Project;
  }
}

export type AppOptions = {
  // Built web board to serve at /. Null or a missing build serves /api only.
  clientDist?: string | null;
  // Host names answered besides localhost, 127.0.0.1 and ::1, e.g.
  // the tailnet IP. Read from KANBAN_ALLOWED_HOSTS by index.ts.
  allowedHosts?: string[];
  // Answer Tailscale addresses as well as loopback. Read from
  // KANBAN_ALLOW_TAILNET by index.ts; off by default.
  allowTailnet?: boolean;
};

function resolveProjectParam(req: Request, res: Response, next: NextFunction) {
  const key = String(req.params.projectId);
  const project = getStore().getProject(key);
  if (!project) return res.status(404).json({ error: "project not found" });
  // Stash the resolved project. We do NOT rewrite req.params.projectId: Express
  // re-derives params from the raw URL for each mergeParams sub-router layer, so
  // a rewrite here would be clobbered. Downstream handlers read req.project.id.
  req.project = project;
  next();
}

// Builds the Express app without listening, so tests
// can mount the exact middleware stack the server runs. The store
// must already be initialised with initStore().
export function createApp(opts: AppOptions = {}): express.Express {
  const app = express();

  // First in the stack, so a refused request reaches no route, static file or
  // body parser: who is asking, then what name they asked for.
  app.use(clientGuard({ allowTailnet: opts.allowTailnet ?? false }));
  app.use(hostGuard(opts.allowedHosts ?? []));

  // No CORS. The board page is served from this same origin, and the
  // Vite dev server reaches /api through its proxy, so no browser caller is
  // ever cross-origin. Without CORS headers a foreign site can neither read
  // the API nor pass the preflight that JSON writes and DELETE require.
  app.use(express.json());

  app.use("/api/projects", projectsRouter);
  app.use("/api/projects/:projectId/columns", resolveProjectParam, columnsRouter);
  app.use("/api/projects/:projectId/cards", resolveProjectParam, cardsRouter);
  app.use("/api", historyRouter);
  app.use("/api", eventsRouter);
  app.use("/api", searchRouter);

  // The built web board, same origin as the API. Mounted after /api
  // so a stray file in the build can never shadow a route.
  if (opts.clientDist) {
    const board = clientStatic(opts.clientDist);
    if (board) app.use(board);
    else console.warn(`[server] no client build at ${opts.clientDist}; serving /api only`);
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "internal server error" });
  });

  return app;
}
