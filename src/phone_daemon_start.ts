// What X-App's DaemonService hands a daemon it starts on the phone, and how the daemon answers it, shared by X-App's own
// test entry (phone_daemon_entry) and an app's real daemon (app/phone_daemon_run), so neither loads the other.

// ── Imports ──────────────────────────────────────────────────────────────────

import { timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

// ── Start ────────────────────────────────────────────────────────────────────

export interface PhoneDaemonEntryOptions {
  token: string;
  // Where {"port": n} is written once the server listens; nowhere unless set.
  port_file?: string;
  data_dir: string;
  app_id: string;
  // 0, a port the system picks, unless a test sets one.
  port?: number;
  // Node's end of the bridge to Android's Java side (phone_bridge), when the service made one.
  bridge_fd?: number;
}

// The X-Tech Node runtime names its build in process.versions.mobile, which no computer's Node has.
export function is_phone_node(versions: NodeJS.ProcessVersions = process.versions): boolean {
  return typeof (versions as Record<string, string | undefined>).mobile === "string";
}

// Whether the request carries the token, compared in constant time.
export function has_token(header: string | undefined, token: string): boolean {
  const given = Buffer.from(/^Bearer (.+)$/.exec(header ?? "")?.[1] ?? "");
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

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
    ...(given.X_APP_BRIDGE_FD && /^\d+$/.test(given.X_APP_BRIDGE_FD) ? { bridge_fd: Number(given.X_APP_BRIDGE_FD) } : {}),
  };
}
