// The caller scope on Node, so a call's caller holds across its awaits on a server or a desktop daemon.

// ── Imports ──────────────────────────────────────────────────────────────────

import { AsyncLocalStorage } from "node:async_hooks";

import type { Caller, CallerScope } from "./caller.ts";

// ── Scope ────────────────────────────────────────────────────────────────────

export function node_caller_scope(): CallerScope {
  const storage = new AsyncLocalStorage<Caller>();
  return { run: (caller, work) => storage.run(caller, work), get: () => storage.getStore() };
}
