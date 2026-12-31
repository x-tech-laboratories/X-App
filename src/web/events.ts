// The page's side of server/events: one stream, shared by the app's tabs, whose change events bump a watch, so every resource reading it
// loads again, and whose client id goes back with the page's own requests so it is not told of its own changes.

// ── Imports ──────────────────────────────────────────────────────────────────

import { open_shared_events } from "./shared_events.ts";
import { create_watch, type Watch } from "./watch.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// The part of EventSource the feed uses, so tests can stand one in.
export interface EventSourceLike {
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
  onopen: ((event: Event) => void) | null;
}

export interface ChangeFeedOptions {
  // The event server/events sends for a change, and the one naming the client id; "changed" and "hello" unless set.
  changed_event?: string;
  hello_event?: string;
  // A watch the page holds, so what reads it outlives one feed, such as across a new login; a new one unless set.
  watch?: Watch;
  create?: (path: string) => EventSourceLike;
}

export interface ChangeFeed {
  // Bumped on every change, and again once a dropped or closed stream is back, as changes may have been missed meanwhile.
  watch: Watch;
  // The id to send in the client id header; "" until the stream says it.
  client_id(): string;
  close(): void;
}

// ── While the page is in use ─────────────────────────────────────────────────

// Opens something now, closes it as the page is left, since a page kept for the Back button would go on holding one of the browser's six connections to the server, and opens it again when that page is shown; returns how to close it for good.
export function open_while_page_is_used(open: () => () => void): () => void {
  // Node, where tests run a page's calls, has no window to leave.
  if (typeof window === "undefined") return open();
  let close: (() => void) | null = open();
  const on_left = (): void => {
    close?.();
    close = null;
  };
  // The browser sends pageshow on the first load too, when nothing was closed.
  const on_shown = (): void => {
    close ??= open();
  };
  window.addEventListener("pagehide", on_left);
  window.addEventListener("pageshow", on_shown);
  return () => {
    window.removeEventListener("pagehide", on_left);
    window.removeEventListener("pageshow", on_shown);
    on_left();
  };
}

// ── Feed ─────────────────────────────────────────────────────────────────────

export function follow_changes(path: string, options: ChangeFeedOptions = {}): ChangeFeed {
  const watch = options.watch ?? create_watch();
  const create = options.create ?? ((url) => open_shared_events(url, options.hello_event));
  let client_id = "";
  let opened_before = false;

  const close = open_while_page_is_used(() => {
    const source = create(path);
    source.addEventListener(options.hello_event ?? "hello", (event) => {
      client_id = event.data;
    });
    source.addEventListener(options.changed_event ?? "changed", () => watch.bump());
    source.onopen = () => {
      if (opened_before) watch.bump();
      opened_before = true;
    };
    return () => {
      source.close();
      // Changes are missed from here on, even by a page left before its stream opened.
      opened_before = true;
    };
  });

  return { watch, client_id: () => client_id, close };
}
