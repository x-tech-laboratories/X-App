// Following a request this page made of another device until it ends: done, refused, failed or ran out. The device
// answers get_request from its own copy, so asking it again is cheap; see docs/permissions.md.

import type { RequestView } from "../sync_protocol.ts";

// The page's client, or a sync peer itself, which answers at once.
export interface RequestClient {
  ask_device: (device: string, command: string, args?: unknown, wait?: string) => RequestView | Promise<RequestView>;
  get_request: (id: string) => RequestView | null | Promise<RequestView | null>;
}

const follow_every_ms = 250;

// Asks again every quarter second until the request ends, or the signal stops it; told of each state on the way.
export async function follow_request(client: RequestClient, id: string, options: { every_ms?: number; signal?: AbortSignal; on_state?: (view: RequestView) => void } = {}): Promise<RequestView | null> {
  for (;;) {
    if (options.signal?.aborted) return null;
    const view = await client.get_request(id);
    if (view) options.on_state?.(view);
    if (!view || view.state !== "waiting") return view;
    await new Promise((done) => setTimeout(done, options.every_ms ?? follow_every_ms));
  }
}

// Asks a device to run a command and follows it to its end, with how long the answer took as this page saw it.
export async function ask_and_follow(client: RequestClient, device: string, command: string, args?: unknown, options: { wait?: string; signal?: AbortSignal } = {}): Promise<{ view: RequestView | null; took_ms: number }> {
  const started = Date.now();
  const asked = await client.ask_device(device, command, args, options.wait);
  const view = await follow_request(client, asked.id, options.signal ? { signal: options.signal } : {});
  return { view, took_ms: Date.now() - started };
}
