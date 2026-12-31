// The data an older version of a phone app kept in its page, handed to the app's own daemon once, before the page draws:
// its database, its paired devices and, after that, its synced files. Everything stays in the page until the daemon says
// where it went, so a move cut short is made again at the next start.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { PhoneDaemonConnection } from "../../phone_daemon.ts";
import { describe_call_error } from "../../web/errors.ts";
import { toast } from "../../web/react/toasts.tsx";
import type { App } from "../define.ts";
import type { PageDataPlace } from "../phone_page_data.ts";
import { bytes_to_base64 } from "./hosts.ts";
import { announce_on_network_key } from "./phone_storage_keys.ts";

// ── The page's storage ───────────────────────────────────────────────────────

// Files an older version kept in one IndexedDB database of the page.
export interface PageFiles {
  // Their names, or null where there is no such database.
  names: () => Promise<string[] | null>;
  read: (name: string) => Promise<Uint8Array | undefined>;
  remove_all: () => Promise<void>;
}

const store_name = "files";

const answered = <Value>(request: IDBRequest<Value>): Promise<Value> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

// Opened only once it is known to be there, since opening one makes it.
export function page_files(database_name: string): PageFiles {
  async function in_store<Value>(ask: (store: IDBObjectStore) => IDBRequest<Value>): Promise<Value> {
    const database = await answered(indexedDB.open(database_name));
    try {
      return await answered(ask(database.transaction(store_name).objectStore(store_name)));
    } finally {
      database.close();
    }
  }
  return {
    names: async () => ((await indexedDB.databases()).some((each) => each.name === database_name) ? (await in_store((store) => store.getAllKeys())).map(String) : null),
    read: (name) => in_store((store) => store.get(name) as IDBRequest<Uint8Array | undefined>),
    remove_all: async () => void (await answered(indexedDB.deleteDatabase(database_name))),
  };
}

// ── Moving ───────────────────────────────────────────────────────────────────

// Each part as it is sent, in bytes; small enough that its base64 passes Capacitor's bridge with ease.
const part_bytes = 1024 * 1024;

export interface PageDataMoveOptions {
  connection: PhoneDaemonConnection;
  // Stops the daemon and starts it again, giving the way to the new one.
  restart: () => Promise<PhoneDaemonConnection>;
  files?: PageFiles;
  storage?: Pick<Storage, "getItem" | "removeItem">;
}

async function ask(connection: PhoneDaemonConnection, path: string, body?: unknown): Promise<{ taken?: PageDataPlace | null }> {
  const reply = await connection.fetch(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const answer = (await reply.json()) as { taken?: PageDataPlace | null; error?: string };
  if (!reply.ok) throw new Error(answer.error ?? `the daemon answered ${reply.status}`);
  return answer;
}

// Where the page's data went, or null when it held none.
export async function move_page_data(app: Pick<App, "id" | "database_file">, { connection, restart, files = page_files(app.id), storage = localStorage }: PageDataMoveOptions): Promise<PageDataPlace | null> {
  if (!(await files.names())?.includes(app.database_file)) return null;
  const bytes = await files.read(app.database_file);
  if (!bytes) return null;

  const keys = { peers: `${app.id}-sync-peers`, peer_key: `${app.id}-peer-key`, announce_on_network: announce_on_network_key(app.id) };
  // Taken before, by a start that ended before the page's copy was removed.
  let { taken } = await ask(connection, "/page_data");
  // The page's choice to stay quiet, which goes once the daemon has started again on it, so a start that failed is tried again when the page next opens.
  let needs_restart = storage.getItem(keys.announce_on_network) === "false";
  if (!taken) {
    for (let offset = 0; offset < bytes.length; offset += part_bytes) await ask(connection, "/page_data/part", { offset, base64: bytes_to_base64(bytes.subarray(offset, offset + part_bytes)) });
    const given = Object.fromEntries(Object.entries(keys).flatMap(([name, key]) => (storage.getItem(key) === null ? [] : [[name, storage.getItem(key)]])));
    ({ taken } = await ask(connection, "/page_data/take", given));
    // The daemon puts it in place as it starts, and says so only then.
    needs_restart ||= taken === "in_use";
  }
  if (needs_restart) ({ taken } = await ask(await restart(), "/page_data"));
  if (!taken) throw new Error("the daemon started again without it");
  // The keys first, so a database that cannot be removed does not start the daemon again each time the page opens.
  for (const key of Object.values(keys)) storage.removeItem(key);
  await files.remove_all();
  return taken;
}

// The synced files the page kept, such as covers, sent one by one while the app is in use; gives how many there were.
export async function move_page_files(app: Pick<App, "id" | "synced_files">, put_file: (bytes: Uint8Array) => Promise<string>, files?: PageFiles): Promise<number> {
  if (!app.synced_files) return 0;
  const kept = files ?? page_files(`${app.id}-${app.synced_files.folder}`);
  const names = await kept.names();
  if (names === null) return 0;
  for (const name of names) {
    const bytes = await kept.read(name);
    if (bytes) await put_file(bytes);
  }
  await kept.remove_all();
  return names.length;
}

// ── On the page ──────────────────────────────────────────────────────────────

export const page_data_text = {
  kept_as_backup: "What this phone held before the update is in Settings, under Backups.",
  failed: (error: unknown): string => `What this phone held before the update was not moved, and is tried again at the next start: ${describe_call_error(error)}`,
};

// Moves the database before the page draws; gives what to do once it has: say how it went, then move the files.
export async function take_over_page_data(app: Pick<App, "id" | "database_file" | "synced_files">, options: PageDataMoveOptions & { synced?: PageFiles }): Promise<(put_file?: (bytes: Uint8Array) => Promise<string>) => Promise<void>> {
  const failed = (error: unknown): void => {
    console.error("moving the page's data:", error);
    toast(page_data_text.failed(error), { tone: "bad" });
  };
  let say = (): void => undefined;
  try {
    if ((await move_page_data(app, options)) === "kept_as_backup") say = () => void toast(page_data_text.kept_as_backup);
  } catch (error) {
    say = () => failed(error);
  }
  return async (put_file) => {
    say();
    if (put_file) await move_page_files(app, put_file, options.synced).catch(failed);
  };
}
