// Who is making the call in hand: the user at the app's own page (a signed-in browser or the desktop window), the
// app's own assistant or background work acting on its own, or another program through a token or MCP. Where a caller
// scope is in use, as on a server or desktop daemon, it holds for the whole call, awaits included; elsewhere, such as a
// phone's page, for the call's synchronous part, which is where a store should read it.

// ── Caller ───────────────────────────────────────────────────────────────────

export type Caller = "page" | "program" | "engine";

// Keeps the caller across a call's awaits, such as Node's AsyncLocalStorage.
export interface CallerScope {
  run<Result>(caller: Caller, work: () => Result): Result;
  get(): Caller | undefined;
}

let current: Caller = "page";
let scope: CallerScope | null = null;

// Uses the scope given from now on, or none again for null.
export function use_caller_scope(next: CallerScope | null): void {
  scope = next;
}

// Runs the work as the caller given; without a scope, the caller before comes back once its synchronous part ends.
export function as_caller<Result>(caller: Caller, work: () => Result): Result {
  const before = current;
  current = caller;
  try {
    return scope ? scope.run(caller, work) : work();
  } finally {
    current = before;
  }
}

export function current_caller(): Caller {
  return scope?.get() ?? current;
}

// The caller a server request is: a token is a program, a browser signed in itself or through a proxy is the user.
export function caller_of(request: object): Caller {
  const viewer = (request as { viewer?: { via: string } | null }).viewer;
  return viewer?.via === "token" ? "program" : "page";
}
