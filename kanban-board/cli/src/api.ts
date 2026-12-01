import type {
  Board,
  Card,
  CardDep,
  CardDeps,
  CardDetail,
  CardVersion,
  Column,
  Event,
  Project,
  ReadyCard,
  SearchResponse,
  TransferResult,
} from "./types.js";

const BASE_URL = process.env.KANBAN_API_URL ?? "http://localhost:3001";

async function request<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) return undefined as T;

  // Not every response body is JSON. Express answers an unknown route with an
  // HTML 404 page, so a CLI newer than the running server used to fail with
  // "Unexpected token '<'" -- a parse error that names neither the route nor
  // the version skew behind it. Read the text first and say what happened.
  const raw = await res.text();
  let data: unknown;
  try {
    data = raw ? JSON.parse(raw) : undefined;
  } catch {
    if (!res.ok) {
      throw new Error(
        res.status === 404
          ? `HTTP 404 for ${method} ${path}. If this is a command the CLI just gained, the running server predates it: restart it with \`npm start\` in the kanban-devtool repo.`
          : `HTTP ${res.status} with a non-JSON body from ${method} ${path}`,
      );
    }
    throw new Error(`expected JSON from ${method} ${path}, got: ${raw.slice(0, 80)}`);
  }

  if (!res.ok) {
    throw new Error(
      (data as { error?: string })?.error ?? `HTTP ${res.status}`
    );
  }

  return data as T;
}

export const api = {
  listProjects: () => request<Project[]>("GET", "/api/projects"),
  createProject: (name: string, slug: string) =>
    request<Project>("POST", "/api/projects", { name, slug }),
  renameProject: (id: string, name: string) =>
    request<Project>("PATCH", `/api/projects/${id}`, { name }),
  deleteProject: (id: string) =>
    request<void>("DELETE", `/api/projects/${id}`),
  completeProject: (id: string) =>
    request<Project>("POST", `/api/projects/${id}/complete`),
  reopenProject: (id: string) =>
    request<Project>("POST", `/api/projects/${id}/reopen`),

  getBoard: (projectId: string) =>
    request<Board>("GET", `/api/projects/${projectId}/board`),

  createColumn: (projectId: string, title: string, position?: number) =>
    request<Column>(
      "POST",
      `/api/projects/${projectId}/columns`,
      position === undefined ? { title } : { title, position }
    ),
  renameColumn: (projectId: string, id: string, title: string) =>
    request<Column>("PATCH", `/api/projects/${projectId}/columns/${id}`, {
      title,
    }),
  moveColumn: (projectId: string, id: string, order: number) =>
    request<Column>("PATCH", `/api/projects/${projectId}/columns/${id}`, {
      order,
    }),
  deleteColumn: (projectId: string, id: string) =>
    request<void>("DELETE", `/api/projects/${projectId}/columns/${id}`),

  getCard: (projectId: string, id: string) =>
    request<CardDetail>("GET", `/api/projects/${projectId}/cards/${id}`),
  createCard: (
    projectId: string,
    columnId: string,
    title: string,
    description?: string
  ) =>
    request<Card>("POST", `/api/projects/${projectId}/cards`, {
      columnId,
      title,
      description,
    }),
  updateCard: (
    projectId: string,
    id: string,
    patch: Partial<Pick<Card, "title" | "description" | "columnId" | "order">> & {
      force?: boolean;
    }
  ) => request<Card>("PATCH", `/api/projects/${projectId}/cards/${id}`, patch),
  deleteCard: (projectId: string, id: string, force = false) =>
    request<void>(
      "DELETE",
      `/api/projects/${projectId}/cards/${id}${force ? "?force=true" : ""}`,
    ),

  transferCard: (
    projectId: string,
    id: string,
    toProject: string,
    column?: string,
    force = false,
  ) =>
    request<TransferResult>(
      "POST",
      `/api/projects/${projectId}/cards/${id}/transfer`,
      { toProject, column, force },
    ),

  cardDeps: (projectId: string, id: string) =>
    request<CardDeps>("GET", `/api/projects/${projectId}/cards/${id}/deps`),
  addDep: (projectId: string, id: string, blockedBy: string) =>
    request<CardDep>("POST", `/api/projects/${projectId}/cards/${id}/deps`, {
      blockedBy,
    }),
  removeDep: (projectId: string, id: string, blockerId: string) =>
    request<void>(
      "DELETE",
      `/api/projects/${projectId}/cards/${id}/deps/${blockerId}`,
    ),
  ready: (
    projectId: string,
    anchors: { pool?: string; closed?: string } = {},
  ) => {
    const q = new URLSearchParams();
    if (anchors.pool) q.set("pool", anchors.pool);
    if (anchors.closed) q.set("closed", anchors.closed);
    const qs = q.toString();
    return request<ReadyCard[]>(
      "GET",
      `/api/projects/${projectId}/ready${qs ? `?${qs}` : ""}`,
    );
  },
  cardVersions: (projectId: string, id: string) =>
    request<CardVersion[]>(
      "GET",
      `/api/projects/${projectId}/cards/${id}/versions`,
    ),
  restoreCard: (projectId: string, id: string, version?: number) =>
    request<CardDetail>(
      "POST",
      `/api/projects/${projectId}/cards/${id}/restore`,
      version === undefined ? {} : { version },
    ),

  projectHistory: (
    projectId: string,
    opts: { cardId?: string; type?: string; since?: string; limit?: number } = {},
  ) => {
    const q = new URLSearchParams();
    if (opts.cardId) q.set("cardId", opts.cardId);
    if (opts.type) q.set("type", opts.type);
    if (opts.since) q.set("since", opts.since);
    if (opts.limit !== undefined) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return request<Event[]>(
      "GET",
      `/api/projects/${projectId}/history${qs ? `?${qs}` : ""}`,
    );
  },
  cardHistory: (projectId: string, cardId: string) =>
    request<Event[]>(
      "GET",
      `/api/projects/${projectId}/cards/${cardId}/history`,
    ),

  search: (params: {
    q: string;
    project?: string;
    since?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams({ q: params.q });
    if (params.project) qs.set("project", params.project);
    if (params.since) qs.set("since", params.since);
    if (params.limit) qs.set("limit", String(params.limit));
    return request<SearchResponse>("GET", `/api/search?${qs.toString()}`);
  },

};
