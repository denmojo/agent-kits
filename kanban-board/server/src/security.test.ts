import { afterEach, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { initStore } from "./store.js";
import { clientGuard, hostName, isAllowedClient, parseList } from "./security.js";

let server: Server | null = null;
let port: number;

async function listen(app: ReturnType<typeof createApp>) {
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => resolve());
  });
  port = (server!.address() as AddressInfo).port;
}

// fetch() will not let a caller set Host, so use node:http directly.
function get(path: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method: "GET", headers: { Host: host } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

beforeAll(() => {
  initStore({ dbPath: ":memory:", exportPath: null });
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
});

describe("hostName", () => {
  it("strips the port and brackets", () => {
    expect(hostName("localhost")).toBe("localhost");
    expect(hostName("LOCALHOST:3001")).toBe("localhost");
    expect(hostName("100.64.0.10:3001")).toBe("100.64.0.10");
    expect(hostName("[::1]:3001")).toBe("::1");
    expect(hostName("[::1]")).toBe("::1");
  });

  it("returns null for a missing or garbled header", () => {
    expect(hostName(undefined)).toBeNull();
    expect(hostName("")).toBeNull();
    expect(hostName("::1")).toBeNull();
    expect(hostName("localhost:abc")).toBeNull();
    expect(hostName("[::1]x")).toBeNull();
  });
});

describe("parseList", () => {
  it("splits, trims, lower-cases and drops empties", () => {
    expect(parseList(" 100.64.0.10, Box.Local ,,")).toEqual(["100.64.0.10", "box.local"]);
    expect(parseList(undefined)).toEqual([]);
  });
});

describe("hostGuard", () => {
  it("serves the loopback names on any port", async () => {
    await listen(createApp());
    expect(await get("/api/projects", "localhost:3001")).toBe(200);
    expect(await get("/api/projects", "127.0.0.1:5173")).toBe(200);
    expect(await get("/api/projects", "[::1]:3001")).toBe(200);
  });

  it("refuses a foreign Host with 403, the rebinding case", async () => {
    await listen(createApp());
    expect(await get("/api/projects", "evil.example")).toBe(403);
    expect(await get("/api/projects", "evil.example:3001")).toBe(403);
    expect(await get("/api/projects", "100.64.0.10:3001")).toBe(403);
  });

  it("serves a Host added through allowedHosts", async () => {
    await listen(createApp({ allowedHosts: ["100.64.0.10"] }));
    expect(await get("/api/projects", "100.64.0.10:3001")).toBe(200);
    expect(await get("/api/projects", "evil.example")).toBe(403);
  });
});

describe("isAllowedClient", () => {
  const off = { allowTailnet: false };
  const on = { allowTailnet: true };

  it("always allows loopback, in every form", () => {
    for (const p of [off, on]) {
      expect(isAllowedClient("127.0.0.1", p)).toBe(true);
      expect(isAllowedClient("127.8.9.10", p)).toBe(true);
      expect(isAllowedClient("::1", p)).toBe(true);
      expect(isAllowedClient("::ffff:127.0.0.1", p)).toBe(true);
    }
  });

  it("allows the Tailscale ranges only when allowTailnet is set", () => {
    for (const a of ["100.64.0.1", "100.64.0.10", "100.127.255.254", "::ffff:100.64.0.10", "fd7a:115c:a1e0::1"]) {
      expect(isAllowedClient(a, on)).toBe(true);
      expect(isAllowedClient(a, off)).toBe(false);
    }
  });

  it("refuses the LAN, the edges of the CGNAT range, and garbage", () => {
    for (const a of [
      "192.168.0.250", "::ffff:192.168.1.20", "10.0.0.5", "172.16.0.1",
      "100.63.255.255", "100.128.0.0", "fe80::1", "fd7a:115c:a1e1::1",
      "", "not-an-ip", "256.1.1.1", undefined,
    ]) {
      expect(isAllowedClient(a, on)).toBe(false);
    }
  });
});

describe("clientGuard", () => {
  function run(addr: string, allowTailnet: boolean) {
    let status = 0;
    let passed = false;
    const req = { socket: { remoteAddress: addr } } as unknown as Parameters<ReturnType<typeof clientGuard>>[0];
    const res = {
      status(code: number) { status = code; return this; },
      json() { return this; },
    } as unknown as Parameters<ReturnType<typeof clientGuard>>[1];
    clientGuard({ allowTailnet })(req, res, () => { passed = true; });
    return { status, passed };
  }

  it("passes a tailnet peer and refuses a LAN peer with 403", () => {
    expect(run("::ffff:100.64.0.10", true)).toEqual({ status: 0, passed: true });
    expect(run("::ffff:192.168.0.250", true)).toEqual({ status: 403, passed: false });
  });

  it("serves a real loopback request through createApp with the tailnet off", async () => {
    await listen(createApp({ allowTailnet: false }));
    expect(await get("/api/projects", "localhost")).toBe(200);
  });
});
