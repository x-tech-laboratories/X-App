// What a device sends a peer under its list: real engines of a small app, linked over an in-memory network.

import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import { define_app, define_feature } from "../src/app/define.ts";
import { create_history } from "../src/history.ts";
import { follow_device, forget_holder, read_holder, read_published, set_holder_grant, set_holder_template } from "../src/permission_store.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { mark_peer_for_resend, type ApplyCheck, type MaySee, type SyncedTable } from "../src/sync_engine.ts";
import { put_file, type SyncFileStore } from "../src/sync_files.ts";
import { create_sync_peer, type SyncPeer } from "../src/sync_peer.ts";
import { open_sealed, seal } from "../src/sync_seal.ts";
import { peer_device_header, peer_key_header, type PeerIdentity, type PeerRecord, type PeerStorage, type SavedServer } from "../src/sync_protocol.ts";
import { sample_app_options } from "./app/sample_app.ts";

// ── The app ──────────────────────────────────────────────────────────────────

interface List {
  id: string;
  name: string;
  kind: string;
}

// A list's versions, which take the list's scope from its snapshot.
const list_history = create_history<List>({
  name: "list",
  item_table: "lists",
  watches: [{ table: "lists", item_columns: ["id"] }],
  read: (database, id) => (database.prepare("SELECT id, name, kind FROM lists WHERE id = ?").get(id) as List | undefined) ?? null,
  apply: (database, id, list) => void database.prepare("INSERT INTO lists (id, name, kind) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind").run(id, list.name, list.kind),
});

// Lists whose kind "private" puts them in the sensitive scope messages, cards that point at their list, tokens each about one device, and statuses only their device writes.
const boards = define_feature({
  id: "boards",
  migrations: ["CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT ''); CREATE TABLE cards (id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE, text TEXT NOT NULL); CREATE TABLE pictures (id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE, file TEXT NOT NULL); CREATE TABLE tokens (id TEXT PRIMARY KEY, device TEXT NOT NULL, note TEXT NOT NULL); CREATE TABLE statuses (id TEXT PRIMARY KEY, device TEXT NOT NULL, battery INTEGER NOT NULL)"],
  tables: [{ name: "lists", key_columns: ["id"], row_scope: { column: "kind", scopes: { private: "messages" } } }, { name: "cards", key_columns: ["id"] }, { name: "pictures", key_columns: ["id"] }, { name: "tokens", key_columns: ["id"], device_column: "device" }, { name: "statuses", key_columns: ["id"], device_column: "device", device_writes_only: true }],
  methods: {},
  api: {},
  histories: [list_history],
});

// Each picture's file goes where its row may go.
const pictures = (database: SqlDatabase) => (database.prepare("SELECT id, file FROM pictures").all() as { id: string; file: string }[]).map((row) => ({ name: row.file, table: "pictures", key: row.id }));
const app = define_app({ ...sample_app_options, features: [boards], permission_scopes: { data: { messages: { sensitive: true, label: "Messages" } } }, synced_files: { folder: "files", referenced: pictures } });

// ── Devices ──────────────────────────────────────────────────────────────────

function memory_storage(): PeerStorage {
  let identity: PeerIdentity | null = null;
  let peers: PeerRecord[] = [];
  let server: SavedServer | null = null;
  return {
    read_identity: () => identity,
    write_identity: (written) => void (identity = written),
    read_peers: () => peers,
    write_peers: (written) => void (peers = written),
    read_server: () => server,
    write_server: (written) => void (server = written),
    back_up_before_replace: vi.fn(),
  };
}

function memory_files(): SyncFileStore {
  const kept = new Map<string, Uint8Array>();
  return { read: async (name) => kept.get(name), write: async (name, bytes) => void kept.set(name, bytes), has: async (name) => kept.has(name) };
}

// Delivers each call to the device answering at the address's origin.
class Network {
  devices = new Map<string, SyncPeer>();
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const device = this.devices.get(url.origin);
    if (!device) throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    if (url.pathname.endsWith("/sync/peer/hello")) return new Response(JSON.stringify(device.hello()), { status: 200 });
    const headers = init?.headers as Record<string, string>;
    const reply = await device.answer({ device: headers[peer_device_header]!, key: headers[peer_key_header], body: new Uint8Array(init!.body as Uint8Array) });
    return new Response(reply.body as BodyInit, { status: reply.status });
  };
}

interface Device {
  peer: SyncPeer;
  database: SqlDatabase;
  // The filter each page this device sent was collected under; null for one sent whole.
  filters: (MaySee | null | undefined)[];
  // The check each batch this device took in was applied under; null for one taken whole.
  checks: (ApplyCheck | null | undefined)[];
  files: SyncFileStore;
  storage: PeerStorage;
}

function device(network: Network, name: string): Device {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  app.open_store(database);
  const filters: Device["filters"] = [];
  const checks: Device["checks"] = [];
  const engine = {
    ...app.sync_engine,
    collect_changes_page: (...args: Parameters<typeof app.sync_engine.collect_changes_page>) => (filters.push(args[4]), app.sync_engine.collect_changes_page(...args)),
    apply_changes: (...args: Parameters<typeof app.sync_engine.apply_changes>) => (checks.push(args[2]), app.sync_engine.apply_changes(...args)),
  };
  const address = `https://${name.toLowerCase()}.lan:3920/`;
  const files = memory_files();
  const storage = memory_storage();
  const peer = create_sync_peer({ app: app.id, engine, database: () => database, storage, device_name: name, addresses: () => [address], fetch: network.fetch, retry_after_failure_ms: 0, files: { store: files, referenced: app.synced_files!.referenced } });
  network.devices.set(new URL(address).origin, peer);
  return { peer, database, filters, checks, files, storage };
}

// The receiving device lets the sender write everything here, as it would one it trusts.
function trusts(receiver: Device, sender: Device): void {
  set_holder_template(receiver.database, sender.peer.get_status().device, "full_access");
}

async function paired(first: Device, second: Device): Promise<void> {
  await second.peer.pair_device(first.peer.create_pairing_code().code);
}

const rows = (database: SqlDatabase, table: string) => (database.prepare(`SELECT * FROM ${table} ORDER BY 1`).all() as Record<string, unknown>[]).map((row) => ({ ...row }));
const ids = (database: SqlDatabase, table: string) => rows(database, table).map((row) => String(row.id ?? row.key ?? row.device));

// Writes the way the app's calls do, so the lists' versions are recorded too.
function write(database: SqlDatabase, sql: string): void {
  database.exec(sql);
  list_history.record(database);
}

// The desktop's data: an ordinary list with a card, a private list with a card, and a synced setting.
function fill(desktop: Device): void {
  write(desktop.database, "INSERT INTO lists VALUES ('l1', 'Shopping', ''), ('l2', 'Diary', 'private'); INSERT INTO cards VALUES ('c1', 'l1', 'Milk'), ('c2', 'l2', 'Dear diary')");
  desktop.database.exec(`INSERT INTO settings (key, value) VALUES ('currency', '"EUR"')`);
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("what a device sends a peer", () => {
  it("sends a Standard peer the ordinary rows, its versions and the published lists, but not the sensitive rows or the settings", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    await paired(desktop, phone);
    await phone.peer.sync_now();

    expect(ids(phone.database, "lists")).toEqual(["l1"]);
    expect(ids(phone.database, "cards")).toEqual(["c1"]);
    expect(rows(phone.database, "list_versions").map((row) => row.item_id)).toEqual(["l1"]);
    expect(rows(phone.database, "settings").map((row) => row.key)).not.toContain("currency");
    expect(read_published(phone.database).map((row) => row.device)).toContain(desktop.peer.get_status().device);
  });

  it("sends a peer it does not list no rows, while the device list, linking and the exchange itself go on", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    await paired(desktop, phone);
    forget_holder(desktop.database, phone.peer.get_status().device);
    fill(desktop);
    await paired(desktop, laptop);
    const tablet = device(network, "Tablet");
    await tablet.peer.start_linking("https://desktop.lan:3920");

    await phone.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual([]);
    expect(ids(phone.database, "settings").filter((key) => key === "currency")).toEqual([]);
    // The desktop's list now names the laptop, which the phone, given no Devices, is not sent.
    const desktop_row = read_published(phone.database).find((row) => row.device === desktop.peer.get_status().device);
    expect(desktop_row?.holders.map((holder) => holder.holder) ?? []).not.toContain(laptop.peer.get_status().device);
    expect(phone.peer.get_status().peers.map((peer) => peer.name).sort()).toEqual(["Desktop", "Laptop"]);
    expect(phone.peer.get_status().links?.map((link) => link.name)).toEqual(["Tablet"]);
    expect(phone.peer.get_status().peers.find((peer) => peer.name === "Desktop")?.state).toBe("idle");
  });

  it("asks the list of a device that gives it no Data, which only needs to be listed", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    forget_holder(desktop.database, phone.peer.get_status().device);
    set_holder_grant(desktop.database, phone.peer.get_status().device, { domain: "commands", level: "view" });
    fill(desktop);
    follow_device(phone.database, desktop.peer.get_status().device);
    await phone.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual([]);
    expect(read_holder(phone.database, phone.peer.get_status().device)).toBeNull();
    // Following gives the desktop nothing more here than it had.
    expect(read_holder(phone.database, desktop.peer.get_status().device)?.template).toBe("standard");
  });

  it("sends the rows held back once the peer may see them, both when it calls and when it is called", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    fill(desktop);
    await paired(desktop, phone);
    await paired(desktop, laptop);
    trusts(phone, desktop);
    trusts(laptop, desktop);
    expect(ids(phone.database, "lists")).toEqual(["l1"]);

    // The phone calls the desktop.
    set_holder_template(desktop.database, phone.peer.get_status().device, "full_access");
    await phone.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1", "l2"]);
    expect(ids(phone.database, "cards")).toEqual(["c1", "c2"]);
    expect(rows(phone.database, "settings").map((row) => row.key)).toContain("currency");

    // The desktop calls the laptop.
    expect(ids(laptop.database, "lists")).toEqual(["l1"]);
    set_holder_grant(desktop.database, laptop.peer.get_status().device, { domain: "data", scope: "messages", level: "view" });
    await desktop.peer.sync_now();
    expect(ids(laptop.database, "lists")).toEqual(["l1", "l2"]);
    expect(rows(laptop.database, "list_versions").map((row) => row.item_id).sort()).toEqual(["l1", "l2"]);
  });

  it("leaves out a row whose parent the peer may not see, so the peer never removes it as an orphan", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    await paired(desktop, phone);
    write(phone.database, "INSERT INTO lists VALUES ('l3', 'Phone list', ''); INSERT INTO cards VALUES ('c3', 'l3', 'Phone card')");
    write(desktop.database, "INSERT INTO cards VALUES ('c4', 'l2', 'Another page'); UPDATE cards SET text = 'Dear diary, again' WHERE id = 'c2'");
    await phone.peer.sync_now();

    expect(ids(phone.database, "cards")).toEqual(["c1", "c3"]);
    expect(ids(phone.database, "lists")).toEqual(["l1", "l3"]);
    expect(ids(desktop.database, "cards")).toEqual(["c1", "c2", "c3", "c4"]);
  });

  it("restoring from what a peer may see never removes the rows it was not shown, here or on a third device", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    fill(desktop);
    await paired(desktop, laptop);
    set_holder_template(desktop.database, laptop.peer.get_status().device, "full_access");
    trusts(laptop, desktop);
    await laptop.peer.sync_now();
    await paired(desktop, phone);
    expect(ids(laptop.database, "lists")).toEqual(["l1", "l2"]);

    // The phone restores a backup: its data wins, matched once against what each peer shows it.
    app.sync_engine.forget_history(phone.database);
    await phone.peer.sync_now();
    await laptop.peer.sync_now();
    await desktop.peer.sync_now();

    for (const each of [desktop, laptop]) {
      expect(ids(each.database, "lists")).toEqual(["l1", "l2"]);
      expect(ids(each.database, "cards")).toEqual(["c1", "c2"]);
      expect(rows(each.database, "settings").map((row) => row.key)).toContain("currency");
    }
    expect(ids(phone.database, "lists")).toEqual(["l1"]);
  });

  it("sends a Full access peer exactly what it sent before lists existed", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    await paired(desktop, phone);
    set_holder_template(desktop.database, phone.peer.get_status().device, "full_access");
    set_holder_template(phone.database, desktop.peer.get_status().device, "full_access");
    write(desktop.database, "INSERT INTO lists VALUES ('l5', 'Later', 'private')");
    desktop.filters.length = 0;
    phone.filters.length = 0;
    await desktop.peer.sync_now();
    await phone.peer.sync_now();

    expect([...desktop.filters, ...phone.filters].length).toBeGreaterThan(0);
    expect([...desktop.filters, ...phone.filters].every((filter) => filter === null)).toBe(true);
    // With no filter the engine collects as it did before.
    const { site } = app.sync_engine.read_state(phone.database);
    expect(app.sync_engine.collect_changes_page(desktop.database, 0, site, 1000, null)).toEqual(app.sync_engine.collect_changes_page(desktop.database, 0, site, 1000));
    expect(ids(phone.database, "lists")).toEqual(["l1", "l2", "l5"]);
  });

  it("sends a parent that comes into view with every child under it, whichever side calls", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    fill(desktop);
    write(desktop.database, "INSERT INTO cards VALUES ('c5', 'l2', 'Second page')");
    await paired(desktop, phone);
    await paired(desktop, laptop);
    expect(ids(phone.database, "cards")).toEqual(["c1"]);

    write(desktop.database, "UPDATE lists SET kind = '' WHERE id = 'l2'");
    await phone.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1", "l2"]);
    expect(ids(phone.database, "cards")).toEqual(["c1", "c2", "c5"]);

    await desktop.peer.sync_now();
    expect(ids(laptop.database, "cards")).toEqual(["c1", "c2", "c5"]);
  });

  it("withdraws a row that leaves the peer's view from that peer, and removes it nowhere else", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    fill(desktop);
    await paired(desktop, phone);
    await paired(desktop, laptop);
    set_holder_template(desktop.database, laptop.peer.get_status().device, "full_access");
    trusts(laptop, desktop);
    await laptop.peer.sync_now();

    // The list becomes private: the phone's copy is withdrawn, and nothing is removed on any other device.
    write(desktop.database, "UPDATE lists SET kind = 'private', name = 'Secret shopping' WHERE id = 'l1'");
    await phone.peer.sync_now();
    await laptop.peer.sync_now();
    await phone.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual([]);
    expect(ids(phone.database, "cards")).toEqual([]);
    for (const each of [desktop, laptop]) expect(rows(each.database, "lists").find((row) => row.id === "l1")).toEqual({ id: "l1", name: "Secret shopping", kind: "private" });
    expect(ids(laptop.database, "cards")).toEqual(["c1", "c2"]);

    // The phone's own access is lowered: nowhere else is anything removed.
    set_holder_template(desktop.database, phone.peer.get_status().device, "view_only");
    await phone.peer.sync_now();
    expect(ids(desktop.database, "lists")).toEqual(["l1", "l2"]);

    // A row that comes into view arrives whole.
    write(desktop.database, "UPDATE lists SET kind = '' WHERE id = 'l2'");
    await phone.peer.sync_now();
    expect(rows(phone.database, "lists").find((row) => row.id === "l2")).toEqual({ id: "l2", name: "Diary", kind: "" });
  });
});

describe("what a device takes from a peer", () => {
  const setting = (each: Device) => rows(each.database, "settings").find((row) => row.key === "currency")?.value;

  it("refuses a Standard peer's change to the settings and takes its ordinary rows in the same exchange, recording the refusal", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    await paired(desktop, phone);
    // The phone would send everything; the desktop judges what it takes.
    trusts(phone, desktop);
    phone.database.exec(`INSERT INTO settings (key, value) VALUES ('currency', '"JPY"') ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
    write(phone.database, "UPDATE lists SET name = 'Groceries' WHERE id = 'l1'; INSERT INTO lists VALUES ('l6', 'Phone list', '')");
    await phone.peer.sync_now();

    expect(setting(desktop)).toBe('"EUR"');
    expect(rows(desktop.database, "lists").find((row) => row.id === "l1")?.name).toBe("Groceries");
    expect(ids(desktop.database, "lists")).toEqual(["l1", "l2", "l6"]);
    const refusals = app.sync_engine.read_refusals(desktop.database);
    expect(refusals.count).toBeGreaterThan(0);
    expect(refusals.latest.map((each) => [each.sender, each.table, each.key])).toContainEqual([phone.peer.get_status().device, "settings", "currency"]);
  });

  for (const calls of ["the peer calls", "this device calls"] as const) {
    it(`takes a change it refused once the sender's access is raised, when ${calls}`, async () => {
      const network = new Network();
      const desktop = device(network, "Desktop");
      const phone = device(network, "Phone");
      fill(desktop);
      await paired(desktop, phone);
      trusts(phone, desktop);
      phone.database.exec(`INSERT INTO settings (key, value) VALUES ('currency', '"JPY"') ON CONFLICT (key) DO UPDATE SET value = excluded.value`);
      // Refused both ways, so neither side still owes the other a resend of its own.
      await phone.peer.sync_now();
      await desktop.peer.sync_now();
      await phone.peer.sync_now();
      await desktop.peer.sync_now();
      expect(setting(desktop)).toBe('"EUR"');

      set_holder_template(desktop.database, phone.peer.get_status().device, "full_access");
      // The phone is answered under a generation of its own and sends everything again; the desktop asks from the start.
      const caller = calls === "the peer calls" ? phone : desktop;
      await caller.peer.sync_now();
      await caller.peer.sync_now();
      expect(setting(desktop)).toBe('"JPY"');
    });
  }

  it("takes nothing from a View only peer", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    await paired(desktop, phone);
    set_holder_template(desktop.database, phone.peer.get_status().device, "view_only");
    write(phone.database, "UPDATE lists SET name = 'Groceries' WHERE id = 'l1'; DELETE FROM cards WHERE id = 'c1'; INSERT INTO lists VALUES ('l6', 'Phone list', '')");
    await phone.peer.sync_now();

    expect(rows(desktop.database, "lists").map((row) => [row.id, row.name])).toEqual([["l1", "Shopping"], ["l2", "Diary"]]);
    expect(ids(desktop.database, "cards")).toEqual(["c1", "c2"]);
  });

  it("takes everything from a Full access peer, unchecked as before lists existed", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    set_holder_template(desktop.database, phone.peer.get_status().device, "full_access");
    trusts(phone, desktop);
    phone.database.exec(`INSERT INTO settings (key, value) VALUES ('currency', '"JPY"')`);
    write(phone.database, "INSERT INTO lists VALUES ('l7', 'Phone diary', 'private'); INSERT INTO cards VALUES ('c7', 'l7', 'Entry')");
    desktop.checks.length = 0;
    await phone.peer.sync_now();

    expect(desktop.checks.length).toBeGreaterThan(0);
    expect(desktop.checks.every((check) => check === null)).toBe(true);
    expect(setting(desktop)).toBe('"JPY"');
    expect(ids(desktop.database, "lists")).toEqual(["l7"]);
    expect(ids(desktop.database, "cards")).toEqual(["c7"]);
  });

  it("refuses a row under a parent the peer may not write, and a new row under a parent refused, removing no child", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    await paired(desktop, phone);
    set_holder_template(desktop.database, phone.peer.get_status().device, "full_access");
    trusts(phone, desktop);
    await phone.peer.sync_now();
    set_holder_template(desktop.database, phone.peer.get_status().device, "standard");

    // The phone removes the private list it still holds, its card going with it, and adds a private list with a card.
    write(phone.database, "DELETE FROM lists WHERE id = 'l2'; INSERT INTO lists VALUES ('l8', 'New diary', 'private'); INSERT INTO cards VALUES ('c8', 'l8', 'Entry')");
    await phone.peer.sync_now();

    expect(ids(desktop.database, "lists")).toEqual(["l1", "l2"]);
    expect(ids(desktop.database, "cards")).toEqual(["c1", "c2"]);
  });

  it("keeps newer data a peer no longer sees when the peer writes or restores its stale copy, here and on a third device", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    fill(desktop);
    await paired(desktop, phone);
    await paired(desktop, laptop);
    for (const other of [phone, laptop]) {
      set_holder_template(desktop.database, other.peer.get_status().device, "full_access");
      trusts(other, desktop);
      await other.peer.sync_now();
    }
    set_holder_template(desktop.database, phone.peer.get_status().device, "standard");
    write(desktop.database, "UPDATE lists SET name = 'Diary, newer' WHERE id = 'l2'");
    await laptop.peer.sync_now();

    // The phone writes its stale copy, then restores a backup that holds it.
    await new Promise((resolve) => setTimeout(resolve, 5));
    write(phone.database, "UPDATE lists SET name = 'Diary, stale' WHERE id = 'l2'");
    await phone.peer.sync_now();
    app.sync_engine.forget_history(phone.database);
    await phone.peer.sync_now();
    await laptop.peer.sync_now();

    for (const each of [desktop, laptop]) expect(rows(each.database, "lists").find((row) => row.id === "l2")?.name).toBe("Diary, newer");
  });
});

describe("the files a peer is sent and taken from", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  // The desktop's files: a picture of the ordinary list, one of the private list, and an added plugin's zip.
  async function fill_files(desktop: Device): Promise<{ ordinary: string; hidden: string; plugin: string }> {
    const ordinary = await put_file(desktop.files, bytes("shopping picture"));
    const hidden = await put_file(desktop.files, bytes("diary picture"));
    const plugin = await put_file(desktop.files, bytes("plugin zip"));
    desktop.database.exec(`INSERT INTO pictures VALUES ('p1', 'l1', '${ordinary}'), ('p2', 'l2', '${hidden}')`);
    desktop.database.exec(`INSERT INTO settings (key, value) VALUES ('added_plugins', '${JSON.stringify({ tool: { file: plugin } })}')`);
    return { ordinary, hidden, plugin };
  }

  // A call from one device to another as sync makes it, answered as sync would.
  async function ask(from: Device, to: Device, call: string, args: unknown, body?: Uint8Array): Promise<{ result?: unknown; error?: string; bytes: Uint8Array }> {
    const keys = from.storage.read_identity()!;
    const their_key = to.storage.read_identity()!.public_key;
    const sealed = seal({ to: to.peer.get_status().device, at: Date.now(), call, args }, body, their_key, keys.secret_key);
    const reply = await to.peer.answer({ device: from.peer.get_status().device, body: sealed.body });
    const opened = open_sealed(reply.body as Uint8Array, their_key, keys.secret_key)!;
    return { ...(opened.json as { result?: unknown; error?: string }), bytes: opened.bytes };
  }

  it("sends a Standard peer the file of an ordinary row, not of a private row or a setting, and hides the others when asked", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    const { ordinary, hidden, plugin } = await fill_files(desktop);
    await paired(desktop, phone);
    await phone.peer.sync_now();
    await desktop.peer.sync_now();

    expect(await phone.files.has(ordinary)).toBe(true);
    expect(await phone.files.has(hidden)).toBe(false);
    expect(await phone.files.has(plugin)).toBe(false);

    const missing = await desktop.files.read(hidden);
    expect((await ask(phone, desktop, "file_get", { name: hidden })).result).toEqual({ found: false });
    expect((await ask(phone, desktop, "file_get", { name: "0".repeat(64) })).result).toEqual({ found: false });
    expect((await ask(phone, desktop, "file_get", { name: ordinary })).result).toEqual({ found: true });
    expect(missing).toBeDefined();
    // Asked which of its files the desktop lacks, the phone hears only of the ones it may have.
    const lacking = await put_file(phone.files, bytes("lacking"));
    desktop.database.exec(`INSERT INTO pictures VALUES ('p9', 'l2', '${lacking}')`);
    expect((await ask(phone, desktop, "files_missing", { names: [lacking, ordinary] })).result).toEqual({ missing: [] });
  });

  it("brings the file once the peer's access is raised", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    const { hidden, plugin } = await fill_files(desktop);
    await paired(desktop, phone);
    trusts(phone, desktop);
    set_holder_template(desktop.database, phone.peer.get_status().device, "full_access");
    await phone.peer.sync_now();
    await phone.peer.sync_now();

    expect(await phone.files.has(hidden)).toBe(true);
    expect(await phone.files.has(plugin)).toBe(true);
  });

  it("gives a peer it does not list no file and takes none from it", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    const { ordinary } = await fill_files(desktop);
    await paired(desktop, phone);
    forget_holder(desktop.database, phone.peer.get_status().device);
    const from_phone = await put_file(phone.files, bytes("from the phone"));
    phone.database.exec(`INSERT INTO pictures VALUES ('p5', 'l1', '${from_phone}')`);
    await phone.peer.sync_now();
    await desktop.peer.sync_now();

    expect(await desktop.files.has(from_phone)).toBe(false);
    expect((await ask(phone, desktop, "file_get", { name: ordinary })).result).toEqual({ found: false });
    expect((await ask(phone, desktop, "files_missing", { names: [from_phone] })).result).toEqual({ missing: [] });
    expect((await ask(phone, desktop, "file_put", { name: from_phone }, bytes("from the phone"))).error).toBe("this device takes no files from that one");
    expect(await desktop.files.has(from_phone)).toBe(false);
  });

  it("takes no file from a View only peer", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    await paired(desktop, phone);
    set_holder_template(desktop.database, phone.peer.get_status().device, "view_only");
    const from_phone = await put_file(phone.files, bytes("from the phone"));
    write(phone.database, `INSERT INTO pictures VALUES ('p5', 'l1', '${from_phone}')`);
    await phone.peer.sync_now();
    await desktop.peer.sync_now();
    expect(await desktop.files.has(from_phone)).toBe(false);
  });

  it("moves every file both ways with a Full access peer, as before lists existed", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    const { ordinary, hidden, plugin } = await fill_files(desktop);
    await paired(desktop, phone);
    trusts(phone, desktop);
    trusts(desktop, phone);
    const from_phone = await put_file(phone.files, bytes("from the phone"));
    await phone.peer.sync_now();
    phone.database.exec(`INSERT INTO pictures VALUES ('p5', 'l2', '${from_phone}')`);
    await phone.peer.sync_now();
    await phone.peer.sync_now();

    for (const name of [ordinary, hidden, plugin]) expect(await phone.files.has(name)).toBe(true);
    expect(await desktop.files.has(from_phone)).toBe(true);
  });
});

describe("the rows about a device, in its scope own", () => {
  const id = (each: Device) => each.peer.get_status().device;
  const tokens = (each: Device) => rows(each.database, "tokens").map((row) => [row.id, row.device, row.note]);

  // The desktop's tokens about the phone, the laptop and itself, and its ordinary data; the phone is given the template.
  async function given(template: "execute_only" | "standard" | "full_access") {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    await paired(desktop, phone);
    await paired(desktop, laptop);
    fill(desktop);
    desktop.database.exec(`INSERT INTO tokens VALUES ('t1', '${id(phone)}', 'phone'), ('t2', '${id(laptop)}', 'laptop'), ('t3', '${id(desktop)}', 'desktop')`);
    set_holder_template(desktop.database, id(phone), template);
    return { desktop, phone, laptop };
  }

  it("sends an Execute only peer exactly its own rows of a device table and nothing of an ordinary table", async () => {
    const { phone } = await given("execute_only");
    await phone.peer.sync_now();
    expect(ids(phone.database, "tokens")).toEqual(["t1"]);
    expect(ids(phone.database, "lists")).toEqual([]);
    expect(ids(phone.database, "cards")).toEqual([]);
  });

  it("takes an Execute only peer's writes to its own rows, and refuses its rows about another device and a row retargeted", async () => {
    const { desktop, phone, laptop } = await given("execute_only");
    await phone.peer.sync_now();
    phone.database.exec(`UPDATE tokens SET note = 'renamed' WHERE id = 't1'; INSERT INTO tokens VALUES ('t4', '${id(phone)}', 'new'), ('t5', '${id(laptop)}', 'forged'), ('t2', '${id(phone)}', 'taken')`);
    await phone.peer.sync_now();
    expect(tokens(desktop).sort()).toEqual([["t1", id(phone), "renamed"], ["t2", id(laptop), "laptop"], ["t3", id(desktop), "desktop"], ["t4", id(phone), "new"]].sort());

    phone.database.exec(`UPDATE tokens SET device = '${id(laptop)}', note = 'moved' WHERE id = 't1'`);
    await phone.peer.sync_now();
    expect(tokens(desktop).find((row) => row[0] === "t1")).toEqual(["t1", id(phone), "renamed"]);
    const refused = app.sync_engine.read_refusals(desktop.database).latest.map((each) => each.key);
    expect(refused).toEqual(expect.arrayContaining(["t1", "t2", "t5"]));
  });

  it("leaves a Standard peer as before: every token and the ordinary rows both ways, a row about another device included", async () => {
    const { desktop, phone, laptop } = await given("standard");
    trusts(phone, desktop);
    await phone.peer.sync_now();
    expect(ids(phone.database, "tokens")).toEqual(["t1", "t2", "t3"]);
    expect(ids(phone.database, "lists")).toEqual(["l1"]);
    phone.database.exec(`UPDATE tokens SET device = '${id(phone)}' WHERE id = 't2'; INSERT INTO tokens VALUES ('t5', '${id(laptop)}', 'for the laptop')`);
    await phone.peer.sync_now();
    expect(tokens(desktop).filter((row) => row[0] === "t2" || row[0] === "t5")).toEqual([["t2", id(phone), "laptop"], ["t5", id(laptop), "for the laptop"]]);
  });

  it("refuses at start a device column whose domain has no scope own, or that its table lacks", () => {
    const with_table = (table: SyncedTable, sql: string) => () => define_app({ ...sample_app_options, features: [define_feature({ id: "extra", migrations: [sql], tables: [table], methods: {}, api: {} })] }).open_store(new DatabaseSync(":memory:"));
    expect(with_table({ name: "notes", key_columns: ["id"], access: { domain: "devices" }, device_column: "device" }, "CREATE TABLE notes (id TEXT PRIMARY KEY, device TEXT)")).toThrow("names the devices scope own");
    expect(with_table({ name: "notes", key_columns: ["id"], device_column: "device" }, "CREATE TABLE notes (id TEXT PRIMARY KEY)")).toThrow("names the device column device, which it does not have");
  });

  it("sends and takes everything with a Full access peer, unfiltered as on main", async () => {
    const { desktop, phone } = await given("full_access");
    trusts(phone, desktop);
    desktop.filters.length = 0;
    await phone.peer.sync_now();
    expect(desktop.filters.every((filter) => filter === null)).toBe(true);
    expect(ids(phone.database, "tokens")).toEqual(["t1", "t2", "t3"]);
    expect(ids(phone.database, "lists")).toEqual(["l1", "l2"]);
  });
});

describe("the rows only their own device writes", () => {
  const id = (each: Device) => each.peer.get_status().device;
  const statuses = (each: Device) => rows(each.database, "statuses").map((row) => [row.id, row.device, row.battery]);

  // The desktop is paired with the phone and the laptop, which never reach each other, and every device trusts every other with everything.
  async function given() {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    await paired(desktop, phone);
    await paired(desktop, laptop);
    for (const [receiver, sender] of [[desktop, phone], [desktop, laptop], [phone, desktop], [laptop, desktop]] as const) trusts(receiver, sender);
    return { desktop, phone, laptop };
  }

  it("takes a device's own row and refuses one about it from a device with Full access", async () => {
    const { desktop, phone, laptop } = await given();
    phone.database.exec(`INSERT INTO statuses VALUES ('s-phone', '${id(phone)}', 90)`);
    laptop.database.exec(`INSERT INTO statuses VALUES ('s-forged', '${id(phone)}', 1)`);
    await phone.peer.sync_now();
    await laptop.peer.sync_now();

    expect(statuses(desktop)).toEqual([["s-phone", id(phone), 90]]);
    expect(app.sync_engine.read_refusals(desktop.database).latest).toContainEqual(expect.objectContaining({ sender: id(laptop), table: "statuses", key: "s-forged" }));
  });

  it("does not take a device's row passed on by another device, so it reaches only the devices it syncs with", async () => {
    const { desktop, phone, laptop } = await given();
    phone.database.exec(`INSERT INTO statuses VALUES ('s-phone', '${id(phone)}', 90)`);
    await phone.peer.sync_now();
    await laptop.peer.sync_now();

    expect(statuses(desktop)).toEqual([["s-phone", id(phone), 90]]);
    expect(statuses(laptop)).toEqual([]);
    expect(app.sync_engine.read_refusals(laptop.database).latest).toContainEqual(expect.objectContaining({ sender: id(desktop), table: "statuses", key: "s-phone" }));
  });
});

describe("withdrawing a row a peer may no longer see", () => {
  const id = (each: Device) => each.peer.get_status().device;
  const refused_tables = (each: Device) => app.sync_engine.read_refusals(each.database).latest.map((refusal) => refusal.table);

  // The desktop's data on the phone, which gives the desktop Standard back, as pairing does.
  async function given() {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    await paired(desktop, phone);
    await phone.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1"]);
    return { network, desktop, phone };
  }

  it("withdraws a row that moved into a scope the peer may not see, with the rows under it and its versions, recording nothing", async () => {
    const { desktop, phone } = await given();
    write(desktop.database, "UPDATE lists SET kind = 'private' WHERE id = 'l1'");
    await phone.peer.sync_now();

    expect(ids(phone.database, "lists")).toEqual([]);
    expect(ids(phone.database, "cards")).toEqual([]);
    expect(phone.database.prepare("SELECT count(*) AS count FROM sync_cells WHERE row_key IN ('l1', 'c1')").get()).toEqual({ count: 0 });
    expect(refused_tables(phone)).toEqual([]);
  });

  it("withdraws only the rows of the scope whose access was lowered, and brings them back once it is raised again", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    fill(desktop);
    await paired(desktop, phone);
    trusts(phone, desktop);
    set_holder_grant(desktop.database, id(phone), { domain: "data", scope: "messages", level: "view" });
    await desktop.peer.sync_now();
    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1", "l2"]);

    set_holder_template(desktop.database, id(phone), "standard");
    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1"]);
    expect(ids(phone.database, "cards")).toEqual(["c1"]);

    set_holder_grant(desktop.database, id(phone), { domain: "data", scope: "messages", level: "view" });
    await desktop.peer.sync_now();
    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1", "l2"]);
    expect(ids(phone.database, "cards")).toEqual(["c1", "c2"]);
  });

  it("refuses a withdraw from a peer that may not write the row here, keeping it and recording the refusal", async () => {
    const { desktop, phone } = await given();
    set_holder_template(phone.database, id(desktop), "view_only");
    write(desktop.database, "UPDATE lists SET kind = 'private' WHERE id = 'l1'");
    await phone.peer.sync_now();

    expect(ids(phone.database, "lists")).toEqual(["l1"]);
    expect(refused_tables(phone)).toContain("lists");
  });

  it("keeps a row holding a change not yet sent to the peer withdrawing it, recording nothing, and takes the withdrawal once the change went out", async () => {
    const { desktop, phone } = await given();
    write(phone.database, "UPDATE lists SET name = 'Groceries' WHERE id = 'l1'");
    write(desktop.database, "UPDATE lists SET kind = 'private' WHERE id = 'l1'");
    await desktop.peer.sync_now();

    expect(rows(phone.database, "lists").map((row) => [row.id, row.name])).toEqual([["l1", "Groceries"]]);
    expect(refused_tables(phone)).toEqual([]);

    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual([]);
    expect(refused_tables(phone)).toEqual([]);
  });

  it("keeps a row whose row below is kept for an unsent change, refusing neither, and takes both once the change went out", async () => {
    const { desktop, phone } = await given();
    write(phone.database, "UPDATE cards SET text = 'Oat milk' WHERE id = 'c1'");
    write(desktop.database, "UPDATE lists SET kind = 'private' WHERE id = 'l1'");
    await desktop.peer.sync_now();
    expect([ids(phone.database, "lists"), ids(phone.database, "cards")]).toEqual([["l1"], ["c1"]]);
    expect(refused_tables(phone)).toEqual([]);

    await desktop.peer.sync_now();
    expect([ids(phone.database, "lists"), ids(phone.database, "cards")]).toEqual([[], []]);
    expect(refused_tables(phone)).toEqual([]);
  });

  it("withdraws at an exchange answered from the start a row whose cells the sender holds, and keeps one with a later change until a normal exchange", async () => {
    const { desktop, phone } = await given();
    write(phone.database, "UPDATE lists SET name = 'Groceries' WHERE id = 'l1'");
    await phone.peer.sync_now();
    expect(rows(desktop.database, "lists").find((row) => row.id === "l1")?.name).toBe("Groceries");
    // The phone owes the desktop everything again, so its answer starts at 0.
    mark_peer_for_resend(phone.database, id(desktop));
    write(desktop.database, "UPDATE lists SET kind = 'private' WHERE id = 'l1'");
    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual([]);

    write(desktop.database, "UPDATE lists SET kind = '' WHERE id = 'l1'");
    await desktop.peer.sync_now();
    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1"]);
    // Now with a change of the phone's the desktop has not seen, which it then refuses as the list went private.
    write(phone.database, "UPDATE lists SET name = 'Errands' WHERE id = 'l1'");
    mark_peer_for_resend(phone.database, id(desktop));
    write(desktop.database, "UPDATE lists SET kind = 'private' WHERE id = 'l1'");
    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1"]);
    expect(desktop.database.prepare("SELECT count(*) AS count FROM sync_withdrawals WHERE row_key = 'l1'").get()).toEqual({ count: 1 });

    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual([]);
    expect(desktop.database.prepare("SELECT count(*) AS count FROM sync_withdrawals").get()).toEqual({ count: 0 });
    expect(refused_tables(phone)).toEqual([]);
  });

  it("passes nothing on, and the peer gets the row back from a third device still showing it, both other copies untouched", async () => {
    const { network, desktop, phone } = await given();
    const laptop = device(network, "Laptop");
    await paired(phone, laptop);
    // A few rounds, so neither the phone nor the laptop still owes the other a resend from pairing.
    for (let round = 0; round < 3; round += 1) for (const each of [laptop, phone, desktop]) await each.peer.sync_now();
    // The phone calls last, so the laptop counts all its changes as having reached the phone and sends none again unasked.
    await phone.peer.sync_now();
    const laptop_last = (laptop.database.prepare("SELECT max(seq) AS seq FROM sync_cells").get() as { seq: number }).seq;
    expect(app.sync_engine.read_peer(laptop.database, id(phone)).sent_seq).toBe(laptop_last);
    expect(ids(laptop.database, "lists")).toEqual(["l1"]);
    const cells = (each: Device) => each.database.prepare("SELECT column_name, ts, site FROM sync_cells WHERE row_key = 'l1' ORDER BY column_name").all().map((row) => ({ ...(row as Record<string, unknown>) }));
    const laptop_before = { rows: rows(laptop.database, "lists"), cells: cells(laptop) };

    write(desktop.database, "UPDATE lists SET kind = 'private' WHERE id = 'l1'");
    const desktop_after = () => ({ rows: rows(desktop.database, "lists"), cells: cells(desktop) });
    const desktop_before = desktop_after();
    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual([]);

    // The laptop calls; the phone, having applied a withdrawal, asks it for everything again.
    await laptop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1"]);
    expect(ids(phone.database, "cards")).toEqual(["c1"]);
    for (let round = 0; round < 2; round += 1) for (const each of [laptop, phone, desktop]) await each.peer.sync_now();
    expect({ rows: rows(laptop.database, "lists"), cells: cells(laptop) }).toEqual(laptop_before);
    expect(desktop_after()).toEqual(desktop_before);
  });

  it("asks a peer it calls for everything again after applying a withdrawal", async () => {
    const { network, desktop, phone } = await given();
    const laptop = device(network, "Laptop");
    await paired(phone, laptop);
    for (let round = 0; round < 3; round += 1) for (const each of [laptop, phone, desktop]) await each.peer.sync_now();

    write(desktop.database, "UPDATE lists SET kind = 'private' WHERE id = 'l1'");
    await desktop.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual([]);
    await phone.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1"]);
    expect(app.sync_engine.asked_again(phone.database, id(laptop))).toBe(0);
  });

  it("withdraws an own row once it names another device", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    await paired(desktop, phone);
    await paired(desktop, laptop);
    desktop.database.exec(`INSERT INTO tokens VALUES ('t1', '${id(phone)}', 'phone'), ('t2', '${id(laptop)}', 'laptop')`);
    set_holder_template(desktop.database, id(phone), "execute_only");
    await phone.peer.sync_now();
    expect(ids(phone.database, "tokens")).toEqual(["t1"]);

    desktop.database.exec(`UPDATE tokens SET device = '${id(laptop)}' WHERE id = 't1'`);
    await phone.peer.sync_now();
    expect(ids(phone.database, "tokens")).toEqual([]);
  });
});

describe("withdrawing from a device a follow introduced", () => {
  const id = (each: Device) => each.peer.get_status().device;
  const queued = (holder: Device, peer: Device) => holder.database.prepare("SELECT (SELECT count(*) FROM sync_sent WHERE peer = ?) AS sent, (SELECT count(*) FROM sync_withdrawals WHERE peer = ?) AS withdrawals").get(id(peer), id(peer));

  // The phone follows the desktop, which introduces the laptop; the laptop then takes the phone's own list.
  async function introduced() {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    await paired(desktop, phone);
    await paired(desktop, laptop);
    follow_device(phone.database, id(desktop));
    await phone.peer.sync_now();
    await laptop.peer.sync_now();
    trusts(laptop, phone);
    write(phone.database, "INSERT INTO lists VALUES ('l9', 'Phone only', '')");
    await laptop.peer.sync_now();
    expect(ids(laptop.database, "lists")).toContain("l9");
    expect(queued(phone, laptop)).toMatchObject({ withdrawals: 0 });
    return { desktop, phone, laptop };
  }

  it("withdraws what the laptop was sent once its introducer drops it, and leaves nothing queued for it", async () => {
    const { desktop, phone, laptop } = await introduced();
    forget_holder(desktop.database, id(laptop));
    await phone.peer.sync_now();
    expect(read_holder(phone.database, id(laptop))).toBeNull();
    await laptop.peer.sync_now();
    expect(ids(laptop.database, "lists")).not.toContain("l9");
    // The laptop says at its next exchange that it took them, and the queue empties.
    await laptop.peer.sync_now();
    expect(queued(phone, laptop)).toEqual({ sent: 0, withdrawals: 0 });
  });

  it("keeps a removed introduced device at No access with no sync records, so nothing is ever sent it", async () => {
    const { phone, laptop } = await introduced();
    phone.peer.remove_device(id(laptop));
    expect(read_holder(phone.database, id(laptop))).toMatchObject({ grants: [] });
    expect(queued(phone, laptop)).toEqual({ sent: 0, withdrawals: 0 });
    await phone.peer.sync_now();
    await phone.peer.sync_now();
    expect(read_holder(phone.database, id(laptop))).toMatchObject({ grants: [] });
    expect(queued(phone, laptop)).toEqual({ sent: 0, withdrawals: 0 });
  });
});
