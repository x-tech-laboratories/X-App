// Who a request a host answers came from, kept across the call's awaits, so work a route hands off, such as an app's
// host table call, can name who asked in its audit log or refuse what they may not do.

// ── Imports ──────────────────────────────────────────────────────────────────

import { AsyncLocalStorage } from "node:async_hooks";

import type { Viewer } from "./account_sign_in.ts";

// ── Scope ────────────────────────────────────────────────────────────────────

const storage = new AsyncLocalStorage<Viewer | null>();

// Runs the work with the viewer given as the one asking.
export function with_viewer<Result>(viewer: Viewer | null | undefined, work: () => Result): Result {
  return storage.run(viewer ?? null, work);
}

// The viewer of the request in hand, or null outside one or when nobody signed in, as on a daemon's own socket.
export function current_viewer(): Viewer | null {
  return storage.getStore() ?? null;
}
