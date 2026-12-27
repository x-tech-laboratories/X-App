// Work one device asks of another: a request row and its result row, synced in the Commands domain, their arguments and
// results sealed between the two devices with sync_seal's box, so a device passing them on can neither read nor forge
// them. The device asked checks its own list before it runs the handler, and runs it once. See docs/permissions.md.

// ── Imports ──────────────────────────────────────────────────────────────────

import { check_permission, type PermissionEntry, type PermissionScopes } from "./permissions.ts";
import type { DeviceStream } from "./device_streams.ts";
import type { MigrationStep, SqlDatabase } from "./sql.ts";
import type { RequestView, ResultState } from "./sync_protocol.ts";
import type { RowVet, SyncedTable } from "./sync_engine.ts";

export type { RequestState, RequestView, ResultState } from "./sync_protocol.ts";
import { from_base64, open_sealed, seal, to_base64 } from "./sync_seal.ts";

// ── Tables ───────────────────────────────────────────────────────────────────

// The owner the steps are counted under in schema_versions.
export const command_owner = "command_requests";
export const requests_table = "command_requests";
export const results_table = "command_results";

// The requests and their results sync; command_runs is this device's own record of what it was asked and did.
export const command_migrations: readonly MigrationStep[] = [
  `CREATE TABLE command_requests (
     id TEXT PRIMARY KEY,
     from_device TEXT NOT NULL,
     to_device TEXT NOT NULL,
     command TEXT NOT NULL,
     scope TEXT NOT NULL DEFAULT '',
     asked_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     sealed TEXT NOT NULL
   );
   CREATE TABLE command_results (
     id TEXT PRIMARY KEY,
     device TEXT NOT NULL,
     state TEXT NOT NULL,
     at INTEGER NOT NULL,
     sealed TEXT NOT NULL DEFAULT ''
   );
   CREATE TABLE command_runs (
     request TEXT PRIMARY KEY,
     from_device TEXT NOT NULL,
     command TEXT NOT NULL,
     state TEXT NOT NULL,
     reason TEXT NOT NULL DEFAULT '',
     at INTEGER NOT NULL
   );`,
];

// Both sync in the Commands domain, to the two devices and to a peer given Commands at View.
export const command_tables: readonly SyncedTable[] = [
  { name: requests_table, key_columns: ["id"], access: { domain: "commands" } },
  { name: results_table, key_columns: ["id"], access: { domain: "commands" } },
];

export const command_table_names: ReadonlySet<string> = new Set([requests_table, results_table]);

export function has_command_tables(database: SqlDatabase): boolean {
  return database.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '${results_table}'`).get() !== undefined;
}

// ── Shapes ───────────────────────────────────────────────────────────────────


// One command an app offers other devices: its Commands scope (the ordinary part unless named) and what runs it, either
// a handler that answers a request once, or a stream it holds open with the device that asked (see device_streams).
export type CommandSpec<Context = CommandContext> =
  | { scope?: string; handler: (args: unknown, context: Context) => unknown; stream?: undefined }
  // The stream is over once this returns, failed when it throws.
  | { scope?: string; stream: (stream: DeviceStream, args: unknown, context: Context) => unknown; handler?: undefined };

// What a handler is told: the device that asked, and this one.
export interface CommandContext {
  from: string;
  // The asking device's name in this device's own list of devices; undefined when it has none.
  from_name?: string;
  device: string;
  device_name: string;
}

// What this device was asked and did, newest first.
export interface CommandRun {
  request: string;
  from_device: string;
  command: string;
  state: ResultState;
  reason: string;
  at: number;
}

interface RequestRow {
  id: string;
  from_device: string;
  to_device: string;
  command: string;
  scope: string;
  asked_at: number;
  expires_at: number;
  sealed: string;
}

interface ResultRow {
  id: string;
  device: string;
  state: string;
  at: number;
  sealed: string;
}

// This device's id and secret key, and every other device's public key from the device list.
export interface CommandKeys {
  me: string;
  secret_key: string;
  public_key_of: (device: string) => string | undefined;
}

// How long a request waits when its scope sets none, how far ahead of this clock one may be, and how long ended rows stay.
export const default_wait_ms = 2 * 60_000;
export const clock_ahead_ms = 5 * 60_000;
export const ended_kept_ms = 24 * 60 * 60_000;

const result_states: readonly string[] = ["done", "refused", "failed", "ran_out"];

// ── Seals ────────────────────────────────────────────────────────────────────

function sealed_text(json: unknown, keys: CommandKeys, other: string): string {
  const key = keys.public_key_of(other);
  if (!key) throw new Error(`${other} is not in this device's list of devices`);
  return to_base64(seal(json, undefined, key, keys.secret_key).body);
}

// Opens a seal between this device and the other one, which either of the two may have made; null if it does not open.
function opened(text: string, keys: CommandKeys, other: string): Record<string, unknown> | null {
  const key = keys.public_key_of(other);
  if (!key || text === "") return null;
  let body: Uint8Array;
  try {
    body = from_base64(text);
  } catch {
    return null;
  }
  const json = open_sealed(body, key, keys.secret_key)?.json;
  return json && typeof json === "object" ? (json as Record<string, unknown>) : null;
}

// The request's sealed part, which must repeat every column in the clear, so no column can be changed on the way.
function opened_request(row: RequestRow, keys: CommandKeys): { args: unknown } | null {
  const other = row.from_device === keys.me ? row.to_device : row.from_device;
  const json = opened(row.sealed, keys, other);
  if (!json || json.kind !== "request") return null;
  const same = json.id === row.id && json.from === row.from_device && json.to === row.to_device && json.command === row.command && json.scope === row.scope && json.asked_at === row.asked_at && json.expires_at === row.expires_at;
  return same ? { args: json.args } : null;
}

// The result's sealed part, made by the device asked, repeating the request's id and the state.
function opened_result(row: ResultRow, request: RequestRow, keys: CommandKeys): { result?: unknown; reason?: string } | null {
  if (row.device !== request.to_device) return null;
  const json = opened(row.sealed, keys, request.to_device === keys.me ? request.from_device : request.to_device);
  if (!json || json.kind !== "result" || json.id !== row.id || json.from !== row.device || json.state !== row.state) return null;
  return { ...(json.result !== undefined ? { result: json.result } : {}), ...(typeof json.reason === "string" ? { reason: json.reason } : {}) };
}

// ── Reading ──────────────────────────────────────────────────────────────────

function request_row(database: SqlDatabase, id: string): RequestRow | undefined {
  const row = database.prepare(`SELECT * FROM ${requests_table} WHERE id = ?`).get(id) as RequestRow | undefined;
  return row ? { ...row } : undefined;
}

function result_row(database: SqlDatabase, id: string): ResultRow | undefined {
  const row = database.prepare(`SELECT * FROM ${results_table} WHERE id = ?`).get(id) as ResultRow | undefined;
  return row ? { ...row } : undefined;
}

// The devices a request or its result is between, for the sending check; none for a result whose request is not here.
export function parties_of(database: SqlDatabase, table: string, key: string, values: Record<string, unknown> | undefined): string[] {
  if (table === requests_table) return values ? [String(values.from_device), String(values.to_device)] : [];
  const request = request_row(database, key);
  return [...(values ? [String(values.device)] : []), ...(request ? [request.from_device, request.to_device] : [])];
}

// A request's state: a result only once its seal opens as the asked device's, else waiting until it runs out here.
export function read_request(database: SqlDatabase, keys: CommandKeys, id: string, now: number = Date.now()): RequestView | null {
  const request = request_row(database, id);
  if (!request) return null;
  const view: RequestView = { id, from_device: request.from_device, to_device: request.to_device, command: request.command, scope: request.scope === "" ? null : request.scope, asked_at: request.asked_at, expires_at: request.expires_at, state: "waiting", answered_at: null };
  const result = result_row(database, id);
  const is_party = request.from_device === keys.me || request.to_device === keys.me;
  const sealed = result && is_party ? opened_result(result, request, keys) : null;
  if (result && result_states.includes(result.state) && (sealed || !is_party)) return { ...view, state: result.state as ResultState, answered_at: result.at, ...sealed };
  return now > request.expires_at ? { ...view, state: "ran_out" } : view;
}

// What this device was asked and did, the newest first.
export function read_command_runs(database: SqlDatabase, limit = 20): CommandRun[] {
  return (database.prepare("SELECT request, from_device, command, state, reason, at FROM command_runs ORDER BY at DESC, rowid DESC LIMIT ?").all(limit) as unknown as CommandRun[]).map((run) => ({ ...run }));
}

// ── Checks on arrival ────────────────────────────────────────────────────────

// A row this device is party to is taken only when its seal opens as the other device's, a result for a request to it never; a relay takes rows as they come.
export function command_vet(database: () => SqlDatabase, keys: CommandKeys): RowVet {
  return {
    tables: command_table_names,
    takes: ({ table, key, values }) => {
      if (table === requests_table) {
        const row = { ...values, id: key } as unknown as RequestRow;
        if (row.from_device !== keys.me && row.to_device !== keys.me) return true;
        return opened_request(row, keys) !== null;
      }
      const row = { ...values, id: key } as unknown as ResultRow;
      if (row.device === keys.me) return false;
      const request = request_row(database(), key);
      if (!request) return true;
      if (request.to_device === keys.me) return false;
      if (request.from_device !== keys.me) return true;
      return opened_result(row, request, keys) !== null;
    },
  };
}

// ── Asking ───────────────────────────────────────────────────────────────────

export interface Ask {
  to: string;
  command: string;
  scope: string | undefined;
  args: unknown;
  // The scope's wait, or none for two minutes; the asker's own shorter wait, if any.
  scope_wait_ms: number | undefined;
  wait_ms?: number;
  now?: number;
}

// Writes the request, sealed to the device asked, and gives its id.
export function write_request(database: SqlDatabase, keys: CommandKeys, ask: Ask): string {
  if (ask.to === keys.me) throw new Error("A device does not ask itself; name another device.");
  const now = ask.now ?? Date.now();
  const longest = ask.scope_wait_ms ?? default_wait_ms;
  if (ask.wait_ms !== undefined && !(Number.isFinite(ask.wait_ms) && ask.wait_ms > 0)) throw new Error("wait must be a duration longer than nothing, such as \"10s\".");
  const wait = Math.min(longest, ask.wait_ms ?? longest);
  const id = crypto.randomUUID();
  const row: RequestRow = { id, from_device: keys.me, to_device: ask.to, command: ask.command, scope: ask.scope ?? "", asked_at: now, expires_at: now + wait, sealed: "" };
  row.sealed = sealed_text({ kind: "request", id, from: row.from_device, to: row.to_device, command: row.command, scope: row.scope, asked_at: row.asked_at, expires_at: row.expires_at, args: ask.args }, keys, ask.to);
  database.prepare(`INSERT INTO ${requests_table} (id, from_device, to_device, command, scope, asked_at, expires_at, sealed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(row.id, row.from_device, row.to_device, row.command, row.scope, row.asked_at, row.expires_at, row.sealed);
  return id;
}

// ── Running ──────────────────────────────────────────────────────────────────

// Requests for this device it has not answered or judged yet, oldest first.
export function requests_to_run(database: SqlDatabase, me: string): RequestRow[] {
  return (database.prepare(`SELECT * FROM ${requests_table} WHERE to_device = ? AND id NOT IN (SELECT id FROM ${results_table}) AND id NOT IN (SELECT request FROM command_runs) ORDER BY asked_at`).all(me) as unknown as RequestRow[]).map((row) => ({ ...row }));
}

export interface RunOptions {
  list: readonly PermissionEntry[];
  scopes: PermissionScopes;
  // The command's scope as this device declares it; null for a command it does not have.
  scope_of: (command: string) => string | undefined | null;
  run: (command: string, args: unknown, from: string) => Promise<unknown>;
  now?: () => number;
}

// The outcome without running it, or null when it may run.
function judged(row: RequestRow, keys: CommandKeys, options: RunOptions, now: number): { state: ResultState; reason: string } | null {
  if (!keys.public_key_of(row.from_device)) return { state: "refused", reason: "The device asking is not in this device's list of devices." };
  if (!opened_request(row, keys)) return { state: "refused", reason: "The request's seal does not open as the asking device's." };
  if (now > row.expires_at) return { state: "ran_out", reason: "It ran out before it reached this device." };
  if (row.asked_at > now + clock_ahead_ms) return { state: "refused", reason: "It was asked at a time ahead of this device's clock." };
  const reason = command_refusal(options, row.command, row.from_device, now);
  return reason === null ? null : { state: "refused", reason };
}

// Why the device may not use the command by this device's own list, the same for a request and a stream; null when it may.
export function command_refusal(options: Pick<RunOptions, "list" | "scopes" | "scope_of">, command: string, from: string, now: number): string | null {
  const scope = options.scope_of(command);
  if (scope === null) return `This device has no command ${command}.`;
  const answer = check_permission(options.list, { holder: from, domain: "commands", level: "use", ...(scope === undefined ? {} : { scope }), at: now }, options.scopes);
  if (answer === "confirm") return "needs confirming here";
  return answer === "allowed" ? null : "Not allowed on this device.";
}

// Keeps what became of a request or a stream in this device's own record, over what it said of it before.
export function record_run(database: SqlDatabase, run: CommandRun): void {
  database.prepare("INSERT INTO command_runs (request, from_device, command, state, reason, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (request) DO UPDATE SET state = excluded.state, reason = excluded.reason, at = excluded.at").run(run.request, run.from_device, run.command, run.state, run.reason, run.at);
}

// Judges one request and, when allowed, runs it once: the run is recorded before it starts, and the result written sealed.
export async function run_request(database: () => SqlDatabase, keys: CommandKeys, row: RequestRow, options: RunOptions): Promise<ResultState> {
  const now = (options.now ?? Date.now)();
  const record = (state: ResultState, reason: string) => record_run(database(), { request: row.id, from_device: row.from_device, command: row.command, state, reason, at: (options.now ?? Date.now)() });
  const refusal = judged(row, keys, options, now);
  let state: ResultState;
  let reason = "";
  let result: unknown;
  if (refusal) {
    ({ state, reason } = refusal);
  } else {
    record("failed", "It stopped while it ran.");
    try {
      const opened_args = opened_request(row, keys)!.args;
      result = await options.run(row.command, opened_args, row.from_device);
      state = "done";
    } catch (error) {
      state = "failed";
      reason = error instanceof Error ? error.message : String(error);
    }
  }
  record(state, reason);
  // An asker this device cannot seal to is never answered; its request runs out there.
  if (keys.public_key_of(row.from_device)) {
    const sealed = sealed_text({ kind: "result", id: row.id, from: keys.me, state, ...(result !== undefined ? { result } : {}), ...(reason ? { reason } : {}) }, keys, row.from_device);
    database().prepare(`INSERT OR IGNORE INTO ${results_table} (id, device, state, at, sealed) VALUES (?, ?, ?, ?, ?)`).run(row.id, keys.me, state, (options.now ?? Date.now)(), sealed);
  }
  return state;
}

// ── Cleaning up ──────────────────────────────────────────────────────────────

// Removes requests and results a day after they ended, by their result or by running out, and this device's old record.
export function forget_ended(database: SqlDatabase, now: number = Date.now()): void {
  const before = now - ended_kept_ms;
  database.prepare(`DELETE FROM ${requests_table} WHERE expires_at < ? OR id IN (SELECT id FROM ${results_table} WHERE at < ?)`).run(before, before);
  database.prepare(`DELETE FROM ${results_table} WHERE at < ? OR id NOT IN (SELECT id FROM ${requests_table})`).run(before);
  database.prepare("DELETE FROM command_runs WHERE at < ?").run(now - 2 * ended_kept_ms);
}
