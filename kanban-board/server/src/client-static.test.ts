import { afterEach, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { clientStatic } from "./client-static.js";
import { eventsRouter } from "./routes/events.js";
import { bus } from "./bus.js";

let server: Server;
let baseUrl: string;
let distDir: string;

async function listen(app: express.Express) {
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
}

beforeEach(() => {
  distDir = fs.mkdtempSync(path.join(os.tmpdir(), "kanban-dist-"));
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(distDir, { recursive: true, force: true });
});

describe("clientStatic", () => {
  it("returns null when the client has not been built", () => {
    expect(clientStatic(distDir)).toBeNull();
  });

  it("serves index.html at / with no-cache and assets as immutable", async () => {
    fs.writeFileSync(path.join(distDir, "index.html"), "<html>board</html>");
    fs.mkdirSync(path.join(distDir, "assets"));
    fs.writeFileSync(path.join(distDir, "assets", "index-abc123.js"), "console.log(1)");

    const app = express();
    app.use(clientStatic(distDir)!);
    await listen(app);

    const root = await fetch(`${baseUrl}/`);
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("board");
    expect(root.headers.get("cache-control")).toBe("no-cache");

    const asset = await fetch(`${baseUrl}/assets/index-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toContain("immutable");
  });

  it("leaves /api routes mounted ahead of it untouched", async () => {
    fs.writeFileSync(path.join(distDir, "index.html"), "<html>board</html>");
    const app = express();
    app.get("/api/ping", (_req, res) => res.json({ ok: true }));
    app.use(clientStatic(distDir)!);
    await listen(app);

    const res = await fetch(`${baseUrl}/api/ping`);
    expect(await res.json()).toEqual({ ok: true });
  });
});

describe("GET /api/events without a proxy in front", () => {
  // Behind the Vite dev proxy a closed browser stream stayed open
  // upstream. Served directly, closing the client socket must release the
  // stream's bus listener.
  it("drops its bus listener when the client disconnects", async () => {
    const app = express();
    app.use("/api", eventsRouter);
    await listen(app);

    const before = bus.listenerCount("change");
    const req = http.get(`${baseUrl}/api/events`);
    await new Promise<void>((resolve) => {
      req.on("response", (res) => res.once("data", () => resolve()));
    });
    expect(bus.listenerCount("change")).toBe(before + 1);

    req.destroy();
    for (let i = 0; i < 50 && bus.listenerCount("change") > before; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(bus.listenerCount("change")).toBe(before);
  });
});
