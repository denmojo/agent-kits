import { afterEach, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { getStore, initStore } from "../store.js";
import { searchRouter } from "./search.js";

// Route-level tests: no supertest in this repo, and no reason to add it --
// Node has a global fetch and express().listen(0) gives us a real ephemeral
// port, which is all a couple of status-code/body assertions need.
let server: Server;
let baseUrl: string;

beforeEach(async () => {
  initStore({ dbPath: ":memory:" });
  const store = getStore();
  const project = store.createProject("Radio Shack", "radio")!;
  const board = store.getBoard("radio")!;
  store.createCard(project.id, board.columns[0].id, "Radio digital modes", "antenna tuner setup");

  const app = express();
  app.use(express.json());
  app.use("/api", searchRouter);

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("GET /api/search", () => {
  it("returns the matching card with its ticket and board", async () => {
    const res = await fetch(`${baseUrl}/api/search?q=tuner`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { hits: { ticket: string; projectSlug: string }[] };
    expect(body.hits.map((h) => h.ticket)).toEqual(["radio-1"]);
    expect(body.hits[0].projectSlug).toBe("radio");
  });

  it("returns no hits for an empty query without touching the store", async () => {
    const res = await fetch(`${baseUrl}/api/search?q=`);
    expect(await res.json()).toEqual({ hits: [] });
  });

  it("answers 404 for an unknown project rather than searching every board", async () => {
    const res = await fetch(`${baseUrl}/api/search?q=radio&project=nope`);
    expect(res.status).toBe(404);
  });

  it("scopes to a project given by slug", async () => {
    const res = await fetch(`${baseUrl}/api/search?q=radio&project=radio`);
    const body = (await res.json()) as { hits: unknown[] };
    expect(body.hits).toHaveLength(1);
  });
});
