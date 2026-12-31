// The data an older version of a phone app kept inside its page, taken over by the app's own daemon once. The page
// (app/web/page_data_move) sends its database in parts to the daemon's front, which checks it and keeps a copy among the
// backups. Where the daemon's own database holds only what a new one does, the page's takes its place as the daemon next
// starts, before anything opens it, which the page asks for at once. A daemon already in use keeps its data, and the
// copy among the backups is there to restore.

// ── Imports ──────────────────────────────────────────────────────────────────

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { read_listening_file, save_listening_file } from "../sync_peer_listening.ts";
import type { App } from "./define.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// Where the page's data ended up: in the daemon's use, or among its backups because the daemon had data of its own.
export type PageDataPlace = "in_use" | "kept_as_backup";

// What the page kept beside its database: its keys and paired devices, its libp2p key in base64, and "false" where the user kept it quiet on the local network.
export interface PageKeys {
  peers?: string;
  peer_key?: string;
  announce_on_network?: string;
}

export interface PageData {
  // Where it went, or null while the page's data has not been taken.
  taken: () => PageDataPlace | null;
  // Adds a part of the page's database at the offset given; the first starts afresh.
  add_part: (offset: number, bytes: Uint8Array) => void;
  // Where it goes: "in_use" from the daemon's next start.
  take: (keys: PageKeys) => PageDataPlace;
}

// ── Reading ──────────────────────────────────────────────────────────────────

// How many rows each of the app's own tables holds; its settings aside, which the daemon writes by itself.
function rows_by_table(app: App, database: DatabaseSync): string {
  const tables = app.features.filter((feature) => feature.id !== "settings").flatMap((feature) => feature.tables.map((table) => table.name));
  return JSON.stringify(tables.map((table) => [table, (database.prepare(`SELECT count(*) AS rows FROM ${table}`).get() as { rows: number }).rows]));
}

function read_with<Read>(path: string, read: (database: DatabaseSync) => Read): Read {
  const database = new DatabaseSync(path);
  try {
    return read(database);
  } finally {
    database.close();
  }
}

// Whether the daemon's database holds no more than a new one does.
function is_unused(app: App, database_path: string): boolean {
  const fresh = read_with(":memory:", (database) => (app.open_store(database), rows_by_table(app, database)));
  return read_with(database_path, (database) => rows_by_table(app, database)) === fresh;
}

// Refused before anything is touched: a file cut short, one another app wrote, or one this version cannot bring up to date.
function check_page_database(app: App, path: string): void {
  try {
    read_with(path, (database) => {
      const checked = (database.prepare("PRAGMA quick_check(1)").get() as { quick_check: string }).quick_check;
      if (checked !== "ok") throw new Error(checked);
      const own = app.features.flatMap((feature) => feature.tables.map((table) => table.name));
      const has = database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
      if (!own.some((table) => has.get(table) !== undefined)) throw new Error(`it holds none of ${app.name}'s tables`);
      app.open_store(database);
    });
  } catch (error) {
    throw new Error(`The page's database cannot be used: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

// ── Files ────────────────────────────────────────────────────────────────────

const files_of = (database_path: string) => {
  const folder = dirname(database_path);
  return {
    backups_folder: join(folder, "backups"),
    // Being sent, then checked and waiting for the next start with the page's keys beside it.
    sent: `${database_path}.from-page`,
    waiting: `${database_path}.from-page-ready`,
    keys: join(folder, "page-keys.json"),
    mark: join(folder, "page-data.json"),
    peers: join(folder, "sync-peers.json"),
    peer_key: join(folder, "sync-peer-key"),
    listening: join(folder, "sync-listening.json"),
  };
};

const write_private = (file: string, content: string | Uint8Array): void => writeFileSync(file, content, { mode: 0o600 });

// The write-ahead log belongs to one file alone, so it never stays for the next.
function clear_logs(database_path: string): void {
  for (const end of ["-wal", "-shm"]) rmSync(`${database_path}${end}`, { force: true });
}

function put_keys(files: ReturnType<typeof files_of>, { peers, peer_key }: PageKeys): void {
  const saved = peers === undefined ? null : (JSON.parse(peers) as { identity?: Record<string, unknown> } | null);
  if (["device", "public_key", "secret_key"].every((key) => typeof saved?.identity?.[key] === "string")) write_private(files.peers, JSON.stringify(saved, null, 2));
  if (peer_key !== undefined) write_private(files.peer_key, Buffer.from(peer_key, "base64"));
}

// Keeps the daemon quiet on the local network where the page was, unless a choice was already saved here; the daemon follows it from its next start.
function put_quiet_choice(files: ReturnType<typeof files_of>, { announce_on_network }: PageKeys): void {
  if (announce_on_network !== "false" || typeof read_listening_file(files.listening).announce_on_network === "boolean") return;
  save_listening_file(files.listening, { announce_on_network: false });
}

// ── At the start ─────────────────────────────────────────────────────────────

// Puts the page's database in place before the daemon opens it, unless the daemon's was written to since it was taken.
export function place_page_data(app: App, database_path: string): void {
  const files = files_of(database_path);
  if (!existsSync(files.waiting)) return;
  const place: PageDataPlace = !existsSync(database_path) || is_unused(app, database_path) ? "in_use" : "kept_as_backup";
  const keys = existsSync(files.keys) ? (JSON.parse(readFileSync(files.keys, "utf8")) as PageKeys) : {};
  put_quiet_choice(files, keys);
  if (place === "in_use") {
    put_keys(files, keys);
    clear_logs(database_path);
    renameSync(files.waiting, database_path);
  }
  writeFileSync(files.mark, JSON.stringify({ taken: place }));
  for (const file of [files.waiting, files.keys]) rmSync(file, { force: true });
}

// ── Taking ───────────────────────────────────────────────────────────────────

export function keep_page_data(app: App, database_path: string): PageData {
  const files = files_of(database_path);

  function taken(): PageDataPlace | null {
    try {
      return existsSync(files.mark) ? (JSON.parse(readFileSync(files.mark, "utf8")) as { taken: PageDataPlace }).taken : null;
    } catch {
      return null;
    }
  }

  function keep_copy(): string {
    mkdirSync(files.backups_folder, { recursive: true });
    const now = new Date();
    let repeat = 1;
    const path = (): string => join(files.backups_folder, app.backup_naming.name_for(now, false, repeat));
    while (existsSync(path())) repeat += 1;
    copyFileSync(files.sent, path());
    return path();
  }

  return {
    taken,
    add_part: (offset, bytes) => {
      const size = offset > 0 && existsSync(files.sent) ? statSync(files.sent).size : 0;
      if (offset !== size) throw new Error(`A part of the page's database is missing: it starts at ${offset}, after ${size}.`);
      writeFileSync(files.sent, bytes, { flag: offset === 0 ? "w" : "a", mode: 0o600 });
    },
    take: (keys) => {
      const already = taken();
      if (already) return already;
      // The copy is made as it was sent, before the check brings it up to date.
      const copy = keep_copy();
      try {
        check_page_database(app, files.sent);
      } catch (error) {
        rmSync(copy);
        throw error;
      }
      const place: PageDataPlace = is_unused(app, database_path) ? "in_use" : "kept_as_backup";
      if (place === "in_use") {
        write_private(files.keys, JSON.stringify(keys));
        renameSync(files.sent, files.waiting);
      } else {
        put_quiet_choice(files, keys);
        writeFileSync(files.mark, JSON.stringify({ taken: place }));
      }
      rmSync(files.sent, { force: true });
      return place;
    },
  };
}
