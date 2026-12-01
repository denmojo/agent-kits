import { Router } from "express";
import { bus, type ChangePayload } from "../bus.js";

export const eventsRouter = Router();

// How often each open stream emits a ping. The client treats a gap of several
// missed pings as a dead stream, so this bounds how long a board can sit stale
// after the server goes away. Cheap: a few bytes per client per tick.
export const HEARTBEAT_MS = 3000;

// Server-Sent Events stream: one long-lived connection per browser tab. The
// client opens an EventSource on /api/events and re-fetches its board whenever a
// `data:` pulse arrives. Comment lines (": ...") are ignored by EventSource, so
// the open marker and heartbeats never trigger a refresh.
eventsRouter.get("/events", (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });
  res.flushHeaders();
  res.write(": connected\n\n");

  const onChange = (payload: ChangePayload) => {
    res.write(`data: ${JSON.stringify(payload ?? {})}\n\n`);
  };
  bus.on("change", onChange);

  // Heartbeat. This is a NAMED event, not an SSE comment, and that distinction
  // is the whole point: a comment (": ping") keeps proxies from idling the
  // socket out, but it is invisible to JavaScript, so the browser cannot use it
  // to tell a healthy stream from a dead one.
  //
  // It has to tell them apart, because a stream can die without the browser ever
  // being told. Kill this server behind the Vite dev proxy and the proxy holds
  // the browser's socket open with nothing upstream: no error fires, readyState
  // stays OPEN, and the board sits there silently stale forever. A visible
  // heartbeat lets the client notice the silence and rebuild the stream.
  //
  // Named events do not trigger `onmessage`, so this never causes a board
  // re-fetch; the client listens for it separately.
  const heartbeat = setInterval(() => {
    res.write(`event: ping\ndata: ${Date.now()}\n\n`);
  }, HEARTBEAT_MS);

  req.on("close", () => {
    clearInterval(heartbeat);
    bus.off("change", onChange);
    res.end();
  });
});
