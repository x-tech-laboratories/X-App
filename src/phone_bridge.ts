// The app's daemon on the phone talking to Android's Java side of its own process (X-App's DaemonBridge): `call` runs a
// handler registered by name and answers with what it returned, `on` hears the events Java sends. One JSON message a
// line over a socket pair whose Node end the daemon service hands in start.json (X_APP_BRIDGE_FD). `phone_bridge()` is
// null anywhere but a phone, so a daemon's code checks it before reaching for Android.

// ── Imports ──────────────────────────────────────────────────────────────────

import { Socket } from "node:net";
import type { Duplex } from "node:stream";

// ── Bridge ───────────────────────────────────────────────────────────────────

export interface PhoneBridge {
  // Runs the Java handler of that name with the arguments, as JSON; rejects with the handler's message when it throws.
  call: <T = unknown>(name: string, args?: Record<string, unknown>) => Promise<T>;
  // Listens for an event Java sends; returns how to stop listening.
  on: (event: string, listener: (data: unknown) => void) => () => void;
  close: () => void;
}

type Message = { id?: number; result?: unknown; error?: string; event?: string; data?: unknown };

// The bridge over a stream, a socket on the phone or a stand-in in a test.
export function bridge_over(stream: Duplex): PhoneBridge {
  let next_id = 1;
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  let buffer = "";
  // A socket is kept from holding Node open, except while a call waits for its answer.
  const hold = (held: boolean): void => {
    const socket = stream as Partial<Socket>;
    if (held) socket.ref?.();
    else socket.unref?.();
  };
  const fail_all = (error: Error): void => {
    for (const { reject } of waiting.values()) reject(error);
    waiting.clear();
    hold(false);
  };
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line.trim() === "") continue;
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        continue;
      }
      if (typeof message.event === "string") {
        for (const listener of listeners.get(message.event) ?? []) listener(message.data ?? null);
        continue;
      }
      const pending = typeof message.id === "number" ? waiting.get(message.id) : undefined;
      if (!pending) continue;
      waiting.delete(message.id!);
      if (waiting.size === 0) hold(false);
      if (typeof message.error === "string") pending.reject(new Error(message.error));
      else pending.resolve(message.result ?? null);
    }
  });
  stream.on("close", () => fail_all(new Error("the bridge to Android closed")));
  stream.on("error", (error) => fail_all(error));
  return {
    call: <T>(name: string, args: Record<string, unknown> = {}) =>
      new Promise<T>((resolve, reject) => {
        const id = next_id++;
        waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
        hold(true);
        stream.write(`${JSON.stringify({ id, call: name, args })}\n`);
      }),
    on: (event, listener) => {
      let kept = listeners.get(event);
      if (!kept) listeners.set(event, (kept = new Set()));
      kept.add(listener);
      return () => void kept.delete(listener);
    },
    close: () => stream.destroy(),
  };
}

// ── This process's bridge ────────────────────────────────────────────────────

let current: PhoneBridge | null = null;

// Opens the bridge on the fd the service handed in; it keeps Node running only while a call waits.
export function open_phone_bridge(fd: number): PhoneBridge {
  const socket = new Socket({ fd, readable: true, writable: true });
  socket.unref();
  current = bridge_over(socket);
  return current;
}

// The bridge to Android's Java side, or null where the daemon does not run on a phone.
export function phone_bridge(): PhoneBridge | null {
  return current;
}
