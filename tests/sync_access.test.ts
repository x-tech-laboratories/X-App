// What a device sends a peer under its list: real engines of a small app, linked over an in-memory network.

import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import { define_app, define_feature } from "../src/app/define.ts";
import { create_history } from "../src/history.ts";
import { forget_holder, read_published, set_holder_grant, set_holder_template } from "../src/permission_store.ts";
import type { SqlDatabase } from "../src/sql.ts";
import type { ApplyCheck, MaySee } from "../src/sync_engine.ts";
import { create_sync_peer, type SyncPeer } from "../src/sync_peer.ts";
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

// Lists whose kind "private" puts them in the sensitive scope messages, and cards that point at their list.
const boards = define_feature({
  id: "boards",
  migrations: ["CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT ''); CREATE TABLE cards (id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE, text TEXT NOT NULL)"],
  tables: [{ name: "lists", key_columns: ["id"], row_scope: { column: "kind", scopes: { private: "messages" } } }, { name: "cards", key_columns: ["id"] }],
  methods: {},
  api: {},
  histories: [list_history],
});

const app = define_app({ ...sample_app_options, features: [boards], permission_scopes: { data: { messages: { sensitive: true, label: "Messages" } } } });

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
  const peer = create_sync_peer({ app: app.id, engine, database: () => database, storage: memory_storage(), device_name: name, addresses: () => [address], fetch: network.fetch, retry_after_failure_ms: 0 });
  network.devices.set(new URL(address).origin, peer);
  return { peer, database, filters, checks };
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
    const { follow_device, read_holder } = await import("../src/permission_store.ts");
    follow_device(phone.database, desktop.peer.get_status().device);
    await phone.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual([]);
    expect(read_holder(phone.database, phone.peer.get_status().device)).toBeNull();
    expect(read_holder(phone.database, desktop.peer.get_status().device)?.template).toBe("full_access");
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

  it("stops sending a row that leaves the peer's view, and removes it nowhere", async () => {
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

    // The list becomes private: the phone keeps its old copy, and nothing is removed on any device.
    write(desktop.database, "UPDATE lists SET kind = 'private', name = 'Secret shopping' WHERE id = 'l1'");
    await phone.peer.sync_now();
    await laptop.peer.sync_now();
    await phone.peer.sync_now();
    expect(rows(phone.database, "lists")).toEqual([{ id: "l1", name: "Shopping", kind: "" }]);
    expect(ids(phone.database, "cards")).toEqual(["c1"]);
    for (const each of [desktop, laptop]) expect(rows(each.database, "lists").find((row) => row.id === "l1")).toEqual({ id: "l1", name: "Secret shopping", kind: "private" });
    expect(ids(laptop.database, "cards")).toEqual(["c1", "c2"]);

    // The phone's own access is lowered: what it had stays, nowhere is anything removed.
    set_holder_template(desktop.database, phone.peer.get_status().device, "view_only");
    await phone.peer.sync_now();
    expect(ids(phone.database, "lists")).toEqual(["l1"]);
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
