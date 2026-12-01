import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { initStore } from "./store.js";

let server: Server | null = null;
let baseUrl: string;

async function listen(app: ReturnType<typeof createApp>) {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server!.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
}

beforeAll(() => {
  initStore({ dbPath: ":memory:", exportPath: null });
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
});

describe("createApp: no CORS", () => {
  it("sends no Access-Control-Allow-Origin on a foreign-origin preflight", async () => {
    await listen(createApp());
    const res = await fetch(`${baseUrl}/api/projects`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-allow-methods")).toBeNull();
  });

  it("sends no Access-Control-Allow-Origin on a foreign-origin GET", async () => {
    await listen(createApp());
    const res = await fetch(`${baseUrl}/api/projects`, {
      headers: { Origin: "https://evil.example" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});
