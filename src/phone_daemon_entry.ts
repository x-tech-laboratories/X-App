// The daemon entry an Android app runs in its phone daemon (X-App's DaemonService) until it ships its own daemon: an
// http server on 127.0.0.1 only, at a port the system picks, answering only requests that carry the token the service
// made for this start. It answers GET /health with Node's versions and a check that node:sqlite opens a file in the
// app's data folder, and POST /stop by closing, so Node's start returns.
//
// x-app-android copies the built file into the app as assets/x-app-daemon/main.mjs; the service runs it as
// `node <filesDir>/x-app-daemon/main.mjs <start.json>`, a file of these names and values, which the app's real daemon
// keeps to (the environment, where the file names none, as Android's setenv does not reach Node's process.env):
//   X_APP_DAEMON_TOKEN      every request carries "Authorization: Bearer <token>"
//   X_APP_DAEMON_PORT_FILE  written as {"port": n} once it listens, which tells the service it is ready
//   X_APP_DATA_DIR          the app's data folder
//   X_APP_ID                the app's package name
// It imports only Node's own modules, since nothing else is beside it on the phone.

// ── Imports ──────────────────────────────────────────────────────────────────

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { timingSafeEqual } from "node:crypto";

import type { PhoneDaemonHealth } from "./phone_daemon_protocol.ts";

// ── Options ──────────────────────────────────────────────────────────────────

export interface PhoneDaemonEntryOptions {
  token: string;
  // Where {"port": n} is written once the server listens; nowhere unless set.
  port_file?: string;
  data_dir: string;
  app_id: string;
  // 0, a port the system picks, unless a test sets one.
  port?: number;
}

export interface PhoneDaemonEntry {
  server: Server;
  port: number;
  close: () => Promise<void>;
}

// ── Server ───────────────────────────────────────────────────────────────────

// Whether the request carries the token, compared in constant time.
export function has_token(header: string | undefined, token: string): boolean {
  const given = Buffer.from(/^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "");
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

function sqlite_check(data_dir: string): PhoneDaemonHealth["sqlite"] {
  const file = join(data_dir, "daemon-check.db");
  const database = new DatabaseSync(file);
  try {
    database.exec("CREATE TABLE IF NOT EXISTS checks (at INTEGER NOT NULL)");
    database.prepare("INSERT INTO checks (at) VALUES (?)").run(Date.now());
    const { version } = database.prepare("SELECT sqlite_version() AS version").get() as { version: string };
    return { version, file };
  } finally {
    database.close();
  }
}

function reply(response: ServerResponse, status: number, body?: unknown): void {
  // The page is served from the app's own origin and carries the token in a header, so any origin may ask; without the token nothing is answered.
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Cache-Control", "no-store");
  if (body === undefined) {
    response.writeHead(status).end();
    return;
  }
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

export async function start_phone_daemon_entry(options: PhoneDaemonEntryOptions): Promise<PhoneDaemonEntry> {
  const started = Date.now();
  if (options.token.length < 32) throw new Error("the daemon's token is missing or too short");
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    if (request.method === "OPTIONS") return reply(response, 204);
    if (!has_token(request.headers.authorization, options.token)) return reply(response, 401, { error: "a token is needed" });
    const path = (request.url ?? "/").split("?")[0];
    if (request.method === "GET" && path === "/health") {
      try {
        const health: PhoneDaemonHealth = { app_id: options.app_id, pid: process.pid, versions: { ...process.versions }, sqlite: sqlite_check(options.data_dir), uptime_ms: Date.now() - started };
        return reply(response, 200, health);
      } catch (error) {
        return reply(response, 500, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (request.method === "POST" && path === "/stop") {
      reply(response, 202, { stopping: true });
      // Closing every handle ends Node's loop, so its start returns to the service instead of ending the process.
      setImmediate(() => void close());
      return;
    }
    return reply(response, 404, { error: "no such route" });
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

// Writes {"port": n} whole, so the service never reads half a file.
export function write_port_file(file: string, port: number): void {
  writeFileSync(`${file}.part`, JSON.stringify({ port }));
  renameSync(`${file}.part`, file);
}

// What the service hands this start: the file named after the entry, then the environment.
export function start_options(argv: readonly string[], env: NodeJS.ProcessEnv, read: (path: string) => string = (path) => readFileSync(path, "utf8")): PhoneDaemonEntryOptions {
  const given = { ...env, ...(argv[2] ? (JSON.parse(read(argv[2])) as Record<string, string>) : {}) };
  return {
    token: given.X_APP_DAEMON_TOKEN ?? "",
    ...(given.X_APP_DAEMON_PORT_FILE ? { port_file: given.X_APP_DAEMON_PORT_FILE } : {}),
    data_dir: given.X_APP_DATA_DIR ?? process.cwd(),
    app_id: given.X_APP_ID ?? "",
  };
}

if (import.meta.main) {
  Promise.resolve()
    .then(() => start_phone_daemon_entry(start_options(process.argv, process.env)))
    .then(
      // The service logs the port once it reads it.
      () => undefined,
      (error: unknown) => {
        console.error(error);
        process.exitCode = 1;
      },
    );
}
