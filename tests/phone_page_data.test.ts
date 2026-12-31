// The data an older version of a phone app kept in its page, handed to its own daemon: the page's side against the phone's
// token front, with a small daemon behind it that opens the database as the real one does.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { define_app, define_feature } from "../src/app/define.ts";
import { run_phone_daemon } from "../src/app/phone_daemon_run.ts";
import { move_page_data, move_page_files, page_data_text, take_over_page_data, type PageFiles } from "../src/app/web/page_data_move.ts";
import { daemon_fetch, type PhoneDaemonConnection } from "../src/phone_daemon.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { create_identity } from "../src/sync_seal.ts";
import { toast } from "../src/web/react/toasts.tsx";

vi.mock("../src/web/react/toasts.tsx", () => ({ toast: vi.fn() }));

const token = "t".repeat(64);
const app = define_app({
    id: "x-old-notes", name: "X-Old-Notes", env_prefix: "X_OLD_NOTES", version: "1.0.0", summary: "", instructions: "", data_name: "notes", database_file: "old-notes.db", backup_prefix: "old-notes",
    ports: { server: 7799, peer: 28799 }, server_example: "https://notes.example.org", phone: "daemon", synced_files: { folder: "covers", referenced: () => [] },
    features: [
      define_feature({
        id: "notes",
        migrations: ["CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)", "INSERT INTO notes VALUES ('welcome', 'Welcome')"],
        tables: [{ name: "notes", key_columns: ["id"] }],
        methods: { add_note: (database: SqlDatabase, title: string) => void database.prepare("INSERT INTO notes (id, title) VALUES (?, ?)").run(crypto.randomUUID(), title), list_notes: (database: SqlDatabase) => (database.prepare("SELECT title FROM notes ORDER BY title").all() as { title: string }[]).map((row) => row.title) },
        api: { add_note: { description: "Adds a note.", params: [{ name: "title", schema: { type: "string" } }] }, list_notes: { description: "Lists the notes.", params: [] } },
      }),
    ],
  });

let folder = "";
let running: { shut_down: () => Promise<void> } | null = null;
let starts = 0;
let connection: PhoneDaemonConnection;

// The page's storage as an older version left it, its database holding the notes named.
function old_page(titles: string[]) {
  const path = join(folder, "page.db");
  rmSync(path, { force: true });
  const database = new DatabaseSync(path);
  app.open_store(database);
  const calls = app.bind_methods(() => database, () => undefined) as unknown as { add_note: (title: string) => void };
  for (const title of titles) calls.add_note(title);
  database.close();
  let kept: Map<string, Uint8Array> | null = new Map([[app.database_file, new Uint8Array(readFileSync(path))]]);
  const files: PageFiles = { names: async () => (kept ? [...kept.keys()] : null), read: async (name) => kept?.get(name), remove_all: async () => void (kept = null) };
  const identity = create_identity();
  const saved = new Map([["x-old-notes-sync-peers", JSON.stringify({ identity, name: "My phone" })], ["x-old-notes-peer-key", Buffer.from("not used").toString("base64")]]);
  const storage = { getItem: (key: string) => saved.get(key) ?? null, removeItem: (key: string) => void saved.delete(key) };
  return { files, storage, saved, identity, put: (bytes: Uint8Array) => kept!.set(app.database_file, bytes) };
}

const call = async (name: string, ...args: unknown[]): Promise<unknown> => (await connection.fetch(`/api/call/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) })).json();
const backups = (): string[] => (existsSync(join(folder, "data/backups")) ? readdirSync(join(folder, "data/backups")) : []);

beforeEach(async () => {
  vi.mocked(toast).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
  folder = mkdtempSync(join(tmpdir(), "page-data-"));
  mkdirSync(join(folder, "data"));
  starts = 0;
  connection = await start_phone();
});

afterEach(async () => {
  await running?.shut_down();
  vi.restoreAllMocks();
  for (const signal of ["SIGINT", "SIGTERM"]) process.removeAllListeners(signal);
  rmSync(folder, { recursive: true, force: true });
});

// The daemon as DaemonService starts it, answering calls on its socket.
async function start_phone(): Promise<PhoneDaemonConnection> {
  const port_file = join(folder, "port.json");
  await run_phone_daemon({
    app,
    argv: [],
    env: { X_APP_DAEMON_TOKEN: token, X_APP_DAEMON_PORT_FILE: port_file, X_APP_DATA_DIR: join(folder, "data"), X_APP_ID: app.id },
    start: async (_app, { database_path, socket_path, on_stopped }) => {
      starts += 1;
      const database = new DatabaseSync(database_path);
      database.exec("PRAGMA journal_mode = WAL");
      app.open_store(database);
      const calls = new Map(Object.entries(app.bind_methods(() => database, () => undefined) as unknown as Record<string, (...args: unknown[]) => unknown>));
      const server = createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += String(chunk);
        const made = calls.get(request.url!.split("/").at(-1)!);
        response.end(JSON.stringify((typeof made === "function" ? made(...(JSON.parse(body) as unknown[])) : undefined) ?? null));
      });
      mkdirSync(join(folder, "data/run"), { recursive: true });
      await new Promise<void>((done) => server.listen(socket_path, done));
      return (running = {
        shut_down: async () => {
          running = null;
          server.closeAllConnections();
          await new Promise((done) => server.close(done));
          database.close();
          on_stopped();
        },
      });
    },
  });
  return daemon_fetch({ port: (JSON.parse(readFileSync(port_file, "utf8")) as { port: number }).port, token } as Parameters<typeof daemon_fetch>[0]);
}

const restart = async (): Promise<PhoneDaemonConnection> => {
  await running!.shut_down();
  return (connection = await start_phone());
};

describe("a page's data", () => {
  it("takes the place of a daemon's that holds only what a new one does, with its paired devices", async () => {
    expect(await call("list_notes")).toEqual(["Welcome"]);
    const page = old_page(["Milk", "x".repeat(1_500_000)]);
    expect(await move_page_data(app, { connection, restart, ...page })).toBe("in_use");

    expect(((await call("list_notes")) as string[]).map((title) => title.slice(0, 7))).toEqual(["Milk", "Welcome", "xxxxxxx"]);
    expect(starts).toBe(2);
    expect(backups()).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(folder, "data/sync-peers.json"), "utf8"))).toMatchObject({ identity: page.identity, name: "My phone" });
    expect(await page.files.names()).toBeNull();
    expect(page.saved.size).toBe(0);
    expect(readdirSync(join(folder, "data")).filter((name) => name.includes("-page"))).toEqual([]);
    // Moved once: a page that still holds its copy is told so, and nothing is replaced again.
    expect(await move_page_data(app, { connection, restart, ...old_page(["Late"]) })).toBe("in_use");
    expect(await call("list_notes")).toHaveLength(3);
  });

  it("goes among the backups of a daemon already in use", async () => {
    await call("add_note", "Written since");
    const page = old_page(["Milk"]);
    const after = await take_over_page_data(app, { connection, restart, ...page, synced: { names: async () => null, read: async () => undefined, remove_all: async () => undefined } });
    await after();
    expect(toast).toHaveBeenCalledWith(page_data_text.kept_as_backup);
    expect(await call("list_notes")).toEqual(["Welcome", "Written since"]);
    expect(starts).toBe(1);
    const copy = new DatabaseSync(join(folder, "data/backups", backups()[0]!));
    expect(copy.prepare("SELECT title FROM notes ORDER BY title").all().map((row) => row.title)).toEqual(["Milk", "Welcome"]);
    copy.close();
  });

  it("stays in the page, and is said to, when the daemon cannot use it", async () => {
    const page = old_page(["Milk"]);
    page.put(new TextEncoder().encode("not a database, only words that go on for a while"));
    const after = await take_over_page_data(app, { connection, restart, ...page });
    expect(toast).not.toHaveBeenCalled();
    await after();
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("tried again at the next start"), { tone: "bad" });
    expect(await page.files.names()).toEqual([app.database_file]);
    expect(page.saved.size).toBe(2);
    expect(await call("list_notes")).toEqual(["Welcome"]);
  });

  it("is refused when this version cannot bring it up to date, with no copy left behind", async () => {
    const page = old_page(["Milk"]);
    // It says it has still to run a step it already ran.
    const newer = new DatabaseSync(join(folder, "newer.db"));
    app.open_store(newer);
    newer.exec("UPDATE schema_versions SET version = 0 WHERE owner = 'notes'");
    newer.close();
    page.put(new Uint8Array(readFileSync(join(folder, "newer.db"))));
    await expect(move_page_data(app, { connection, restart, ...page })).rejects.toThrow("already exists");
    expect(await call("list_notes")).toEqual(["Welcome"]);
    expect(readdirSync(join(folder, "data")).filter((name) => name.startsWith("page-"))).toEqual([]);
    expect(backups()).toEqual([]);
    expect(starts).toBe(1);
    expect(await page.files.names()).toEqual([app.database_file]);
  });

  it("stays among the backups when something was written before the daemon started again", async () => {
    const written = async (): Promise<PhoneDaemonConnection> => (await call("add_note", "Written since"), restart());
    expect(await move_page_data(app, { connection, ...old_page(["Milk"]), restart: written })).toBe("kept_as_backup");
    expect(await call("list_notes")).toEqual(["Welcome", "Written since"]);
    expect(backups()).toHaveLength(1);
  });

  // Where the page's data ends, by what happened to the daemon's own before and after it was taken.
  const written_since = async (): Promise<PhoneDaemonConnection> => (await call("add_note", "Written since"), restart());
  const moves = [
    { ends: "in_use", in_daemon: "nothing", again: () => restart() },
    { ends: "kept_as_backup", in_daemon: "a note", again: () => restart() },
    { ends: "kept_as_backup", in_daemon: "a note written while it was moved", again: written_since },
  ];

  it.each(moves.flatMap((move) => [undefined, true, false].map((saved) => ({ ...move, saved }))))("ends $ends with $in_daemon in the daemon, whose saved choice $saved wins over the page's to stay quiet", async ({ ends, in_daemon, again, saved }) => {
    const file = join(folder, "data/sync-listening.json");
    if (saved !== undefined) writeFileSync(file, JSON.stringify({ port: 4000, announce_on_network: saved }));
    if (in_daemon === "a note") await call("add_note", "Before");
    const page = old_page(["Milk"]);
    page.saved.set("x-old-notes-announce-on-network", "false");

    expect(await move_page_data(app, { connection, restart: again, ...page })).toBe(ends);

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(saved === undefined ? { announce_on_network: false } : { port: 4000, announce_on_network: saved });
    // Started again, so a daemon that announced follows the choice at once.
    expect(starts).toBe(2);
    expect(page.saved.size).toBe(0);
  });

  it.each(["nothing", "a note"])("starts a daemon that held %s again when the page next opens, after a failed start left it announcing", async (in_daemon) => {
    if (in_daemon === "a note") await call("add_note", "Before");
    const page = old_page(["Milk"]);
    page.saved.set("x-old-notes-announce-on-network", "false");
    const failing = async (): Promise<PhoneDaemonConnection> => Promise.reject(new Error("the daemon did not stop"));

    await expect(move_page_data(app, { connection, restart: failing, ...page })).rejects.toThrow("did not stop");
    expect(starts).toBe(1);
    await move_page_data(app, { connection, restart, ...page });

    expect(starts).toBe(2);
    expect(page.saved.size).toBe(0);
    expect(await call("list_notes")).toEqual(in_daemon === "a note" ? ["Before", "Welcome"] : ["Milk", "Welcome"]);
  });

  it("starts the daemon again only once when the page's database cannot be removed", async () => {
    const page = old_page(["Milk"]);
    page.saved.set("x-old-notes-announce-on-network", "false");
    const files: PageFiles = { ...page.files, remove_all: async () => Promise.reject(new Error("blocked")) };

    for (let openings = 0; openings < 3; openings += 1) await expect(move_page_data(app, { connection, restart, storage: page.storage, files })).rejects.toThrow("blocked");

    expect(starts).toBe(2);
    expect(await call("list_notes")).toEqual(["Milk", "Welcome"]);
  });

  it.each([undefined, "true"])("saves no choice for a page that was not quiet, which kept %s", async (kept) => {
    const page = old_page(["Milk"]);
    if (kept !== undefined) page.saved.set("x-old-notes-announce-on-network", kept);
    await move_page_data(app, { connection, restart, ...page });
    expect(existsSync(join(folder, "data/sync-listening.json"))).toBe(false);
  });

  it("is nothing to a page that kept none", async () => {
    expect(await move_page_data(app, { connection, restart, files: { names: async () => null, read: async () => undefined, remove_all: async () => undefined }, storage: { getItem: () => null, removeItem: () => undefined } })).toBeNull();
    expect(starts).toBe(1);
  });

  it("refuses a part that does not follow the last, and a call it has not", async () => {
    const send = (path: string, body: unknown) => connection.fetch(path, { method: "POST", body: JSON.stringify(body) });
    expect((await send("/page_data/part", { offset: 5, base64: "YQ==" })).status).toBe(500);
    expect((await send("/page_data/nothing", {})).status).toBe(404);
  });
});

describe("the page's synced files", () => {
  it("are sent one by one, and removed once all are", async () => {
    const kept = new Map([["a", new Uint8Array([1])], ["b", new Uint8Array([2])]]);
    const files: PageFiles = { names: async () => [...kept.keys()], read: async (name) => kept.get(name), remove_all: async () => kept.clear() };
    await expect(move_page_files(app, async () => Promise.reject(new Error("full")), files)).rejects.toThrow("full");
    expect(kept.size).toBe(2);
    const sent: number[] = [];
    expect(await move_page_files(app, async (bytes) => (sent.push(bytes[0]!), "name"), files)).toBe(2);
    expect(sent).toEqual([1, 2]);
    expect(kept.size).toBe(0);
  });
});
