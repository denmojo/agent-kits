import { EventEmitter } from "node:events";

// Single in-process pub/sub for "the board changed" pulses. Every mutation that
// reaches writeDb publishes here; the SSE route (routes/events.ts) subscribes and
// forwards a pulse to each connected browser. Because the CLI and the UI both hit
// the same API server, a CLI-originated change publishes through the identical
// path and reaches open browser tabs for free.
export const bus = new EventEmitter();
// SSE clients come and go without bound; silence the default 10-listener warning.
bus.setMaxListeners(0);

export type ChangePayload = { projectId?: string };

export function publishChange(payload: ChangePayload = {}): void {
  bus.emit("change", payload);
}
