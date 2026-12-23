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

import { has_token, start_options, write_port_file } from "../phone_daemon_start.ts";
import type { PhoneDaemonHealth } from "../phone_daemon_protocol.ts";
import type { App } from "./define.ts";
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

export interface TokenFront {
  server: Server;
  port: number;
  close: () => Promise<void>;
}

// Passes every request carrying the token on to the daemon's socket, without the token, and streams the answer back, so
// the event stream flows as it comes.
export function start_token_front(options: { token: string; socket_path: string; port_file?: string; port?: number; health?: () => PhoneDaemonHealth }): Promise<TokenFront> {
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
  start: (app: App, options: { database_path: string; socket_path: string; on_stopped: () => void; keep_running: boolean; services?: StartServices; routes?: AppRoutes }) => Promise<{ shut_down: () => Promise<void> } | null>;
  services?: StartServices;
  routes?: AppRoutes;
}

// Starts the daemon on its socket, then the front, whose port file tells the service the daemon is ready. When the
// daemon stops, the front closes so Node's loop ends and its start returns to the service, which records it and ends
// the process, since Node starts only once in a process; anything still holding the loop open after a few seconds is
// cut short with an exit.
export async function run_phone_daemon(options: PhoneStartOptions): Promise<void> {
  const { app } = options;
  try {
    const given = start_options(options.argv, options.env);
    const paths = phone_daemon_paths(given.data_dir, app.id);
    let front: TokenFront | null = null;
    const on_stopped = (): void => {
      void front?.close();
      setTimeout(() => process.exit(0), 5000).unref();
    };
    const daemon = await options.start(app, { ...paths, keep_running: true, on_stopped, ...(options.services ? { services: options.services } : {}), ...(options.routes ? { routes: options.routes } : {}) });
    if (!daemon) {
      console.error(`${app.id} daemon: another daemon already answers on ${paths.socket_path}`);
      process.exit(1);
    }
    const started = Date.now();
    const health = (): PhoneDaemonHealth => ({ app_id: given.app_id, pid: process.pid, versions: { ...process.versions }, sqlite: { version: process.versions.sqlite ?? "", file: paths.database_path }, uptime_ms: Date.now() - started });
    front = await start_token_front({ token: given.token, socket_path: paths.socket_path, health, ...(given.port_file ? { port_file: given.port_file } : {}) });
    console.log(`${app.id} daemon on 127.0.0.1:${front.port}, using ${paths.database_path}`);
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void daemon.shut_down());
  } catch (error) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exit(1);
  }
}
