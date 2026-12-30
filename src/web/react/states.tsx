// What a part of the page shows while it loads, when it has nothing, and when loading failed, and the hook that loads it.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { is_refused_for_good } from "../api.ts";
import { describe_call_error } from "../errors.ts";
import { pass_login_needed } from "../states.ts";
import type { Watch } from "../watch.ts";

// ── States ───────────────────────────────────────────────────────────────────

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: lines }, (_, index) => <div key={index} className="skeleton-line" style={{ width: `${90 - index * 15}%` }} />)}
    </div>
  );
}

export function Empty({ title, hint }: { title: string; hint?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {hint && <p className="muted">{hint}</p>}
    </div>
  );
}

export function Failure({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="failure" role="alert">
      <p>Could not load this: {describe_call_error(error)}</p>
      <button onClick={retry}>Retry</button>
    </div>
  );
}

// ── Loading ──────────────────────────────────────────────────────────────────

// Idle is a resource not yet asked to load; loading is its first load or a loud reload.
export type ResourceStatus = "idle" | "loading" | "loaded" | "failed";

export interface Resource<Data> {
  data: Data | null;
  error: unknown;
  loading: boolean;
  status: ResourceStatus;
  // When, by performance.now(), the data was last known to be current: when it landed, or when its load began if a change was heard meanwhile or no watch is followed.
  current_at?: number | null;
  // Loads again, settling once the load has; a quiet reload keeps what is shown, even when it fails. A quiet reload asked for
  // while a load runs settles with that load and is made once after it, however many were asked for.
  reload: (quiet?: boolean) => Promise<void>;
}

export interface ResourceOptions {
  // How often an open page loads again quietly while it is in view, so a running job's progress shows.
  refresh_in_milliseconds?: number;
  // False keeps the resource idle, such as a search with nothing typed yet or a tab not yet opened; it loads once true.
  enabled?: boolean;
  // A store's watch whose bumps load the resource again quietly, so a change made elsewhere on the page shows.
  watch?: Watch;
}

interface ResourceState<Data> {
  data: Data | null;
  error: unknown;
  status: ResourceStatus;
  current_at: number | null;
}

// A resource with nothing loaded yet, or nothing any more.
function without_data(status: ResourceStatus, error: unknown = null): ResourceState<never> {
  return { data: null, error, status, current_at: null };
}

const first_retry_in_milliseconds = 5000;
const longest_retry_in_milliseconds = 60_000;

// Loads what the work fetches whenever the dependencies change, passing a lapsed login on to the page.
export function use_resource<Data>(work: () => Promise<Data>, dependencies: unknown[], options: ResourceOptions = {}): Resource<Data> {
  const enabled = options.enabled ?? true;
  const [state, set_state] = useState<ResourceState<Data>>(() => without_data(enabled ? "loading" : "idle"));
  const latest_work = useRef(work);
  latest_work.current = work;
  const follows_watch = useRef(false);
  follows_watch.current = options.watch !== undefined;
  const generation = useRef(0);
  // The load under way, and whether a quiet reload asked for while it ran is still owed.
  const running = useRef<Promise<void> | null>(null);
  const owed = useRef(false);
  // The next try after a quiet load failed on a resource that follows a watch, since a change it heard of would stay unseen.
  const retry = useRef<{ timer?: ReturnType<typeof setTimeout>; wait: number }>({ wait: first_retry_in_milliseconds });

  const load = useCallback((quiet: boolean): Promise<void> => {
    const mine = ++generation.current;
    const began_at = performance.now();
    clearTimeout(retry.current.timer);
    if (!quiet) set_state(without_data("loading"));
    const settled: Promise<void> = latest_work.current().then(
      (data) => {
        if (mine !== generation.current) return;
        retry.current.wait = first_retry_in_milliseconds;
        set_state({ data, error: null, status: "loaded", current_at: follows_watch.current && !owed.current ? performance.now() : began_at });
      },
      (error) => {
        if (pass_login_needed(error) || mine !== generation.current) return;
        if (quiet && follows_watch.current && !is_refused_for_good(error)) {
          retry.current.timer = setTimeout(() => void load(true), retry.current.wait);
          retry.current.wait = Math.min(retry.current.wait * 2, longest_retry_in_milliseconds);
        }
        set_state((before) => quiet && before.data !== null ? before : without_data("failed", error));
      },
    ).finally(() => {
      if (running.current !== settled) return;
      running.current = null;
      if (owed.current && mine === generation.current) {
        owed.current = false;
        void load(true);
      }
    });
    running.current = settled;
    return settled;
  }, []);

  // Quiet reloads asked for while a load runs become one more load once it settles, so a burst of changes on a slow server
  // never stacks requests up behind each other.
  const reload = useCallback((quiet = false): Promise<void> => {
    if (quiet && running.current) {
      owed.current = true;
      return running.current;
    }
    owed.current = false;
    return load(quiet);
  }, [load]);

  useEffect(() => {
    if (enabled) return void reload();
    // Turning off drops the load under way and what it showed.
    generation.current += 1;
    clearTimeout(retry.current.timer);
    owed.current = false;
    set_state((before) => before.status === "idle" ? before : without_data("idle"));
  }, [enabled, ...dependencies]);

  // A page that has gone loads nothing more.
  useEffect(() => () => {
    generation.current += 1;
    clearTimeout(retry.current.timer);
    owed.current = false;
  }, []);

  useEffect(() => {
    if (!options.refresh_in_milliseconds || !enabled) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") void reload(true); }, options.refresh_in_milliseconds);
    return () => clearInterval(timer);
  }, [options.refresh_in_milliseconds, enabled]);

  useEffect(() => {
    if (!options.watch || !enabled) return;
    return options.watch.subscribe(() => void reload(true));
  }, [options.watch, enabled]);

  return { ...state, loading: state.status === "loading", reload };
}

interface LoadedProps<Data> {
  resource: Resource<Data>;
  lines?: number;
  // What an idle resource shows, nothing unless given.
  idle?: ReactNode;
  // What a load that found nothing, a null result, shows in place of the children.
  empty?: ReactNode;
  children: (data: Data) => ReactNode;
}

// Shows a skeleton while the resource first loads, an error with Retry if that fails, and what children build from it after, going by its status so a null result still shows.
export function Loaded<Data>({ resource, lines, idle = null, empty, children }: LoadedProps<Data>) {
  if (resource.status === "loaded") return <>{resource.data === null && empty !== undefined ? empty : children(resource.data as Data)}</>;
  if (resource.status === "idle") return <>{idle}</>;
  if (resource.status === "failed") return <Failure error={resource.error} retry={() => void resource.reload()} />;
  return <Skeleton lines={lines} />;
}
