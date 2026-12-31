// Server-sent events: each page keeps one stream, or shares one with the app's other tabs (web/shared_events), and is told
// through it when the data changed, so it fetches at once instead of polling. Every stream gets a client id, so the page
// that made a change is not told about its own.

// ── Imports ──────────────────────────────────────────────────────────────────

import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";

import type { FastifyInstance, FastifyRequest } from "fastify";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface EventStreamOptions {
  // How often a comment keeps a quiet stream open through proxies; 25 seconds unless set.
  heartbeat_ms?: number;
  // How long a browser waits before reconnecting a dropped stream; 3 seconds unless set.
  retry_ms?: number;
  // The first event, naming the stream's client id; null sends none.
  hello_event?: string | null;
  // The event announce_change sends.
  changed_event?: string;
  // The header a page sends its client id back in, so its own changes are not announced to it.
  client_id_header?: string;
  // What each change event carries, such as which tables changed; empty unless set.
  change_data?: () => string;
}

export interface StreamClient {
  id: string;
  request: FastifyRequest;
}

export interface SendOptions {
  // The event's name; a nameless event reaches the browser's onmessage.
  event?: string;
  // The client left out, usually the one that made the change; "<stream>.<tab>" is one tab of a shared stream.
  except_client_id?: string;
  // Which clients get it; every client unless set.
  to?: (client: StreamClient) => boolean;
}

// ── Settings ─────────────────────────────────────────────────────────────────

export const default_client_id_header = "x-client-id";

// What web/shared_events_host takes for all tabs of its stream but one.
const except_tab_event = "except_tab";

// ── Stream ───────────────────────────────────────────────────────────────────

function event_text(data: string, event: string | undefined): string {
  const lines = data.split("\n").map((line) => `data: ${line}`).join("\n");
  return `${event === undefined ? "" : `event: ${event}\n`}${lines}\n\n`;
}

export class EventStream {
  readonly heartbeat_ms: number;
  readonly retry_ms: number;
  readonly hello_event: string | null;
  readonly changed_event: string;
  readonly client_id_header: string;
  private readonly change_data: () => string;
  private readonly streams = new Map<string, { client: StreamClient; response: ServerResponse }>();

  constructor(options: EventStreamOptions = {}) {
    this.heartbeat_ms = options.heartbeat_ms ?? 25_000;
    this.retry_ms = options.retry_ms ?? 3000;
    this.hello_event = options.hello_event === undefined ? "hello" : options.hello_event;
    this.changed_event = options.changed_event ?? "changed";
    this.client_id_header = options.client_id_header ?? default_client_id_header;
    this.change_data = options.change_data ?? (() => "");
  }

  get client_count(): number {
    return this.streams.size;
  }

  // The client id a request carries, or "" for one that sent none.
  client_id_of(request: FastifyRequest): string {
    return String(request.headers[this.client_id_header] ?? "");
  }

  send(data: string, options: SendOptions = {}): void {
    const text = event_text(data, options.event);
    const [except_stream, except_tab] = (options.except_client_id ?? "").split(".", 2);
    for (const { client, response } of this.streams.values()) {
      if (options.to !== undefined && !options.to(client)) continue;
      if (client.id !== except_stream) response.write(text);
      // The other tabs on the stream still have to hear it, and the shared worker leaves out the one named.
      else if (except_tab !== undefined) response.write(event_text(JSON.stringify({ tab: except_tab, event: options.event, data }), except_tab_event));
    }
  }

  // The page that made a change already shows it, so only the others are told.
  announce_change(except_client_id = ""): void {
    this.send(this.change_data(), { event: this.changed_event, except_client_id });
  }

  // Whether a request comes with the sign-in that a stream was opened with.
  private is_same_session(stream_id: unknown, request: FastifyRequest): boolean {
    const opened_by = this.streams.get(stream_id as string)?.client.request.headers;
    return opened_by !== undefined && opened_by.cookie === request.headers.cookie && opened_by.authorization === request.headers.authorization;
  }

  // Serves the stream on the path, and ends every stream when the app closes, since one never ends by itself.
  register(app: FastifyInstance, path = "/events"): void {
    app.get<{ Querystring: { same_session_as?: unknown } }>(path, (request, reply) => {
      // A tab about to share a stream asks this first, as it must not hear another session's events.
      const { same_session_as } = request.query;
      if (same_session_as !== undefined) return void reply.code(this.is_same_session(same_session_as, request) ? 204 : 409).send();
      // Headers hooks set before the hijack, such as CORS, would be lost to writeHead, so they go out with the stream's own.
      const earlier = reply.getHeaders();
      reply.hijack();
      // A client can leave while sign-in is still being checked, and its close event does not fire again for a later listener.
      if (request.raw.socket.destroyed) return;
      const response = reply.raw;
      for (const [name, value] of Object.entries(earlier)) if (value !== undefined) response.setHeader(name, value);
      const id = randomUUID();
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" });
      response.write(`retry: ${this.retry_ms}\n\n`);
      if (this.hello_event !== null) response.write(`event: ${this.hello_event}\ndata: ${id}\n\n`);
      this.streams.set(id, { client: { id, request }, response });

      const heartbeat = setInterval(() => response.write(": still here\n\n"), this.heartbeat_ms);
      request.raw.on("close", () => {
        clearInterval(heartbeat);
        this.streams.delete(id);
      });
    });

    app.addHook("onClose", async () => this.close());
  }

  close(): void {
    for (const { response } of this.streams.values()) response.end();
    this.streams.clear();
  }
}

// ── Cooldown ─────────────────────────────────────────────────────────────────

export interface Cooldown {
  // Something changed: flushes at once when cool, or once the cooldown ends.
  poke(): void;
  stop(): void;
}

// Flushes on the first change at once, then at most once per cooldown while changes keep coming, so a burst reaches
// the pages as two events, not hundreds; `flush` says whether it had anything to send, and the cooling ends when not.
export function leading_cooldown(cooldown_ms: number, flush: () => boolean): Cooldown {
  let cooling: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    if (!flush()) {
      cooling = null;
      return;
    }
    cooling = setTimeout(run, cooldown_ms);
    cooling.unref?.();
  };
  return {
    poke: () => {
      if (cooling === null) run();
    },
    stop: () => {
      if (cooling !== null) clearTimeout(cooling);
      cooling = null;
    },
  };
}
