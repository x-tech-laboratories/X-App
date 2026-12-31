// An event stream that all tabs of an app share through one shared worker, shaped like the EventSource it stands in for.
// A browser allows six HTTP/1.1 connections to one server, which a stream for each tab would use up.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { HostMessage, TabMessage } from "./shared_events_host.ts";

// ── Settings ─────────────────────────────────────────────────────────────────

const ping_every_milliseconds = 20_000;

// ── Stream ───────────────────────────────────────────────────────────────────

// As much of an EventSource as the followers of changes use; where no shared worker runs, the tab keeps a stream of its own.
export function open_shared_events(path: string, hello_event = "hello"): EventSource {
  if (typeof SharedWorker === "undefined") return new EventSource(path);
  // The worker would read a relative path from its own folder.
  const url = new URL(path, document.baseURI).href;
  const target = new EventTarget() as EventTarget & { readyState: number; onopen: ((event: Event) => void) | null; close: () => void };
  const names = new Set(["open", "error"]);
  let listen = (_name: string): void => {};
  let let_go = (): void => {};

  // ── What the page hears ──

  const hear = (name: string, data: string): void => void target.dispatchEvent(new MessageEvent(name, { data }));
  const hear_state = (name: "open" | "error", ready_state: number): void => {
    target.readyState = ready_state;
    const event = new Event(name);
    if (name === "open") target.onopen?.(event);
    target.dispatchEvent(event);
  };

  // ── A stream of the tab's own ──

  const use_own_stream = (): void => {
    const source = new EventSource(url);
    listen = (name) =>
      source.addEventListener(name, (event) => {
        const { data } = event as MessageEvent<string | undefined>;
        if (data === undefined) hear_state(name as "open" | "error", source.readyState);
        else hear(name, data);
      });
    let_go = () => source.close();
    for (const name of names) listen(name);
  };

  // ── The shared one ──

  const use_worker = (): void => {
    let worker: SharedWorker;
    try {
      worker = new SharedWorker(new URL("./shared_events_worker.js", import.meta.url), { type: "module" });
    } catch {
      return use_own_stream();
    }
    const { port } = worker;
    const tell = (message: TabMessage): void => port.postMessage(message);
    let has_answered = false;
    let waits_for_answer = true;
    // The browser tells nobody of a worker that died, so one that stopped answering is replaced.
    const ping = setInterval(() => {
      if (waits_for_answer) {
        let_go();
        return has_answered ? use_worker() : use_own_stream();
      }
      waits_for_answer = true;
      tell({ ask: "ping" });
    }, ping_every_milliseconds);
    listen = (name) => tell({ ask: "listen", name });
    let_go = () => {
      clearInterval(ping);
      worker.onerror = null;
      port.onmessage = null;
      tell({ ask: "leave" });
      port.close();
    };
    // The worker's script could not be loaded.
    worker.onerror = () => {
      let_go();
      use_own_stream();
    };
    port.onmessage = ({ data: message }: MessageEvent<HostMessage>) => {
      if (message.say === "here") {
        has_answered = true;
        waits_for_answer = false;
      } else if (message.say === "opened") hear_state("open", 1);
      else if (message.say === "event") hear(message.name, message.data);
      else {
        let_go();
        hear_state("error", 2);
      }
    };
    tell({ ask: "ping" });
    // Joined once the caller has added its listeners, so none misses the greeting.
    queueMicrotask(() => tell({ ask: "join", url, hello_event, names: [...names] }));
  };

  // ── The EventSource's own methods ──

  const add_listener = target.addEventListener.bind(target);
  target.addEventListener = (name: string, ...rest: [EventListenerOrEventListenerObject | null, (boolean | AddEventListenerOptions)?]) => {
    if (!names.has(name)) {
      names.add(name);
      listen(name);
    }
    add_listener(name, ...rest);
  };
  target.readyState = 0;
  target.onopen = null;
  target.close = () => {
    target.readyState = 2;
    let_go();
  };
  use_worker();
  return target as unknown as EventSource;
}
