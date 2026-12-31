// An app's own daemon on a phone. X-App's DaemonService starts Node from the X-Tech Node runtime with the app's daemon
// bundle and a start file (phone_daemon_entry's contract); `run_daemon` sees it runs there by Node's `mobile` version and
// comes here. The daemon answers on a Unix socket in the app's data folder as on a computer, kept running however many
// pages are open, since the service decides when it stops; a front on 127.0.0.1, at a port the system picks, answers
// only requests that carry this start's token and passes them on to the socket, so the page in the app's WebView reaches
// the daemon's calls and its event stream, and nothing else on the phone does.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { call_daemon, follow_daemon_events } from "../local_daemon.ts";
import { open_phone_bridge, type PhoneBridge } from "../phone_bridge.ts";
import { has_token, start_options, write_port_file } from "../phone_daemon_start.ts";
import type { PhoneDaemonHealth } from "../phone_daemon_protocol.ts";
import type { DeviceKind } from "../sync_protocol.ts";
import type { AheadNotice } from "./daemon.ts";
import type { App } from "./define.ts";
import type { HomeWidgetsApp } from "./home_widgets.ts";
import { keep_page_data, place_page_data, type PageData } from "./phone_page_data.ts";
import type { AppNotice } from "./protocol.ts";
import type { AppRoutes, StartServices } from "./services.ts";

// ── Where it runs ────────────────────────────────────────────────────────────

export { is_phone_node } from "../phone_daemon_start.ts";

// The database and socket in the app's data folder; the socket's path stays well under the 107 bytes a socket may have.
export function phone_daemon_paths(data_dir: string, app_id: string): { database_path: string; socket_path: string } {
  return { database_path: join(data_dir, `${app_id}.db`), socket_path: join(data_dir, "run", "daemon.sock") };
}

// ── The front on 127.0.0.1 ───────────────────────────────────────────────────

const cors = {
  // The page is served from the app's own origin and carries the token in a header, so any origin may ask; without the token nothing passes.
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-client-id",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
};

// What the page asks to hand over the data an older version kept in it: GET /page_data says where that went, or null; POST /page_data/part adds { offset, base64 }; POST /page_data/take takes it all, with the page's keys.
async function answer_page_data(page_data: PageData, incoming: IncomingMessage, answer: ServerResponse): Promise<void> {
  const reply = (status: number, body: unknown): void => void answer.writeHead(status, { ...cors, "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
    if (incoming.method === "GET" && incoming.url === "/page_data") return reply(200, { taken: page_data.taken() });
    if (incoming.method === "POST" && incoming.url === "/page_data/part") {
      page_data.add_part(Number(body.offset), Buffer.from(String(body.base64), "base64"));
      return reply(200, {});
    }
    if (incoming.method === "POST" && incoming.url === "/page_data/take") {
      const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
      const peers = text(body.peers);
      const peer_key = text(body.peer_key);
      const announce_on_network = text(body.announce_on_network);
      return reply(200, { taken: page_data.take({ ...(peers === undefined ? {} : { peers }), ...(peer_key === undefined ? {} : { peer_key }), ...(announce_on_network === undefined ? {} : { announce_on_network }) }) });
    }
    reply(404, { error: "no such call" });
  } catch (error) {
    reply(500, { error: error instanceof Error ? error.message : String(error) });
  }
}

export interface TokenFront {
  server: Server;
  port: number;
  close: () => Promise<void>;
}

// Passes each request carrying the token on to the socket without it, streaming the answer so events flow.
export function start_token_front(options: { token: string; socket_path: string; port_file?: string; port?: number; health?: () => PhoneDaemonHealth; page_data?: PageData }): Promise<TokenFront> {
  if (options.token.length < 32) throw new Error("the daemon's token is missing or too short");
  const server = createServer((incoming: IncomingMessage, answer: ServerResponse) => {
    if (incoming.method === "OPTIONS") return void answer.writeHead(204, cors).end();
    if (!has_token(incoming.headers.authorization, options.token)) {
      return void answer.writeHead(401, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ error: "a token is needed" }));
    }
    // The front answers the service's check itself, as phone_daemon_entry does, so the page knows Node and the daemon are up.
    if (options.health && incoming.method === "GET" && incoming.url === "/health") {
      return void answer.writeHead(200, { ...cors, "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(options.health()));
    }
    if (options.page_data && incoming.url?.startsWith("/page_data")) return void answer_page_data(options.page_data, incoming, answer);
    const { authorization: _token, host: _host, ...headers } = incoming.headers;
    const outgoing = request({ socketPath: options.socket_path, method: incoming.method, path: incoming.url, headers }, (reply) => {
      answer.writeHead(reply.statusCode ?? 502, { ...reply.headers, ...cors });
      reply.pipe(answer);
    });
    outgoing.on("error", (error) => {
      if (answer.headersSent) return void answer.destroy(error);
      answer.writeHead(502, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ error: `the daemon did not answer: ${error.message}` }));
    });
    // A page that goes away closes its event stream at the daemon too.
    answer.on("close", () => outgoing.destroy());
    incoming.pipe(outgoing);
  });
  const close = (): Promise<void> => new Promise((done) => {
    server.closeAllConnections();
    server.close(() => done());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      if (options.port_file) write_port_file(options.port_file, port);
      resolve({ server, port, close });
    });
  });
}

// ── Start ────────────────────────────────────────────────────────────────────

interface PhoneStartOptions {
  app: App;
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  // daemon.ts's start_daemon, handed in so this file and that one do not import each other.
  start: (app: App, options: { database_path: string; socket_path: string; on_stopped: () => void; keep_running: boolean; device_kind: DeviceKind; services?: StartServices; routes?: AppRoutes; show_notice?: (notice: AppNotice) => void; withdraw_notice?: (key: string) => void; schedule_notices?: (notices: AheadNotice[]) => Promise<unknown>; hold_multicast?: (held: boolean) => Promise<void> }) => Promise<{ shut_down: () => Promise<void> } | null>;
  services?: StartServices;
  routes?: AppRoutes;
}

// The daemon's notices as Android notifications, through the bridge's notice.show and notice.cancel, and the ones still to come as Android's own alarms, through notice.schedule.
export function phone_notices(bridge: PhoneBridge, app_id: string): { show_notice: (notice: AppNotice) => void; withdraw_notice: (key: string) => void; schedule_notices: (notices: AheadNotice[]) => Promise<unknown> } {
  const failed = (error: unknown): void => console.error(`${app_id} notifications: ${error instanceof Error ? error.message : String(error)}`);
  return {
    show_notice: (notice) => void bridge.call("notice.show", { key: notice.key, title: notice.title, body: notice.body, url: notice.url, urgency: notice.urgency ?? "normal", ...(notice.at === undefined ? {} : { at: notice.at }) }).catch(failed),
    withdraw_notice: (key) => void bridge.call("notice.cancel", { key }).catch(failed),
    schedule_notices: (notices) => bridge.call("notice.schedule", { notices }),
  };
}

// Takes or lets go of Android's multicast lock through the bridge; without it Android drops the multicast sync's mDNS needs.
export function phone_multicast(bridge: Pick<PhoneBridge, "call">, app_id: string): (held: boolean) => Promise<void> {
  return async (held) => {
    try {
      await bridge.call("wifi.multicast_lock", { held });
    } catch (error) {
      console.error(`${app_id} daemon: the multicast lock was not ${held ? "taken" : "let go"}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}

// Keeps the home screen's widgets current from the running daemon, whose events tell of changes made on the page and on other devices, and saves the ticks changed there; returns how to stop.
export async function start_phone_widgets(app: HomeWidgetsApp, bridge: Pick<PhoneBridge, "call" | "on">, socket_path: string): Promise<() => void> {
  // Loaded only here, since a computer's daemon draws no widgets.
  const { keep_home_widgets } = await import("./home_widgets.ts");
  const api = new Proxy({}, { get: (_target, method: string) => (...args: unknown[]) => call_daemon(socket_path, `/api/call/${method}`, args) });
  const keeper = keep_home_widgets(app, () => api, { set: (shown) => bridge.call("home_widgets.set", shown), get_edits: () => bridge.call("home_widgets.edits") });
  if (!keeper) return () => undefined;
  const send_now = (): void => {
    keeper.change(null);
    void keeper.flush();
  };
  const stop_hearing = bridge.on("home_widgets.edited", send_now);
  const stop_following = follow_daemon_events(socket_path, "/api/events", (event) => event === "changed" && keeper.change(null), { on_connect: send_now });
  return () => {
    stop_hearing();
    stop_following();
  };
}

// The daemon on its socket, then the front; when it stops, the front closes so Node's start returns, or an exit ends it.
export async function run_phone_daemon(options: PhoneStartOptions): Promise<void> {
  const { app } = options;
  try {
    const given = start_options(options.argv, options.env);
    const paths = phone_daemon_paths(given.data_dir, app.id);
    // The bridge first, so the app's services find it.
    const bridge = given.bridge_fd === undefined ? null : open_phone_bridge(given.bridge_fd);
    let front: TokenFront | null = null;
    let stop_widgets = (): void => undefined;
    const on_stopped = (): void => {
      stop_widgets();
      void front?.close();
      setTimeout(() => process.exit(0), 5000).unref();
    };
    // What an older version kept in its page, taken since the last start.
    place_page_data(app, paths.database_path);
    const daemon = await options.start(app, { ...paths, keep_running: true, device_kind: "phone", on_stopped, ...(bridge ? { ...phone_notices(bridge, app.id), hold_multicast: phone_multicast(bridge, app.id) } : {}), ...(options.services ? { services: options.services } : {}), ...(options.routes ? { routes: options.routes } : {}) });
    if (!daemon) {
      console.error(`${app.id} daemon: another daemon already answers on ${paths.socket_path}`);
      process.exit(1);
    }
    const started = Date.now();
    const health = (): PhoneDaemonHealth => ({ app_id: given.app_id, pid: process.pid, versions: { ...process.versions }, sqlite: { version: process.versions.sqlite ?? "", file: paths.database_path }, uptime_ms: Date.now() - started });
    front = await start_token_front({ token: given.token, socket_path: paths.socket_path, health, page_data: keep_page_data(app, paths.database_path), ...(given.port_file ? { port_file: given.port_file } : {}) });
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void daemon.shut_down());
    if (bridge) stop_widgets = await start_phone_widgets(app, bridge, paths.socket_path);
  } catch (error) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exit(1);
  }
}
