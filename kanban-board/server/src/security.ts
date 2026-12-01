import type { Request, Response, NextFunction, RequestHandler } from "express";

// Names the board always answers to. Anything else in the Host header is
// refused, which stops DNS rebinding: a hostile page that points its
// own domain at this machine still sends its own domain as Host.
export const DEFAULT_ALLOWED_HOSTS = ["localhost", "127.0.0.1", "::1"];

// Parse a comma-separated environment list into trimmed, lower-cased entries.
export function parseList(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// Host header without its port: "100.64.0.10:3001" -> "100.64.0.10",
// "[::1]:3001" -> "::1", "localhost" -> "localhost". Null when absent or garbled.
export function hostName(header: string | undefined): string | null {
  if (!header) return null;
  const h = header.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    if (end < 0) return null;
    const rest = h.slice(end + 1);
    if (rest !== "" && !/^:\d+$/.test(rest)) return null;
    return h.slice(1, end);
  }
  const parts = h.split(":");
  if (parts.length > 2) return null; // bare IPv6 without brackets is not a valid Host
  if (parts.length === 2 && !/^\d+$/.test(parts[1])) return null;
  return parts[0] || null;
}

export function hostGuard(extraHosts: string[] = []): RequestHandler {
  const allowed = new Set([...DEFAULT_ALLOWED_HOSTS, ...extraHosts.map((h) => h.toLowerCase())]);
  return (req: Request, res: Response, next: NextFunction) => {
    const name = hostName(req.headers.host);
    if (name && allowed.has(name)) return next();
    res.status(403).json({ error: "host not allowed" });
  };
}

// Source-address allowlist, the pasteboard pattern: loopback always,
// the Tailscale ranges when allowTailnet is set, everyone else 403. Reads the
// socket's own peer address and never X-Forwarded-For, since trust proxy is off
// and nothing fronts this server.
export type ClientPolicy = { allowTailnet: boolean };

function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function inV4Cidr(ip: string, base: string, bits: number): boolean {
  const a = ipv4ToInt(ip);
  const b = ipv4ToInt(base);
  if (a === null || b === null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((a & mask) >>> 0) === ((b & mask) >>> 0);
}

export function isAllowedClient(addr: string | undefined, policy: ClientPolicy): boolean {
  if (!addr) return false;
  let ip = addr.toLowerCase();
  // IPv4-mapped IPv6, as a dual-stack socket reports an IPv4 peer.
  if (ip.startsWith("::ffff:") && ip.includes(".")) ip = ip.slice(7);

  if (ip === "::1" || inV4Cidr(ip, "127.0.0.0", 8)) return true;
  if (!policy.allowTailnet) return false;
  // Tailscale: CGNAT 100.64.0.0/10 for IPv4, fd7a:115c:a1e0::/48 for IPv6.
  if (inV4Cidr(ip, "100.64.0.0", 10)) return true;
  if (ip.startsWith("fd7a:115c:a1e0:")) return true;
  return false;
}

export function clientGuard(policy: ClientPolicy): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (isAllowedClient(req.socket.remoteAddress, policy)) return next();
    res.status(403).json({ error: "client not allowed" });
  };
}
