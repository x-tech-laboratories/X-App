import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import { migrate, type SqlDatabase } from "../src/sql.ts";
import { create_sync_engine, mark_peer_for_resend } from "../src/sync_engine.ts";
import { put_file, type SyncFileStore } from "../src/sync_files.ts";
import { create_sync_peer, normalise_address, schema_problem, sync_device_methods, type SyncPeer, type SyncPeerOptions } from "../src/sync_peer.ts";
import { peer_device_header, peer_key_header, server_address, addresses_for_entry, known_from, read_typed_address, type DeviceAddresses, type PeerIdentity, type PeerRecord, type PeerStorage, type SavedServer } from "../src/sync_protocol.ts";
import { encode_pairing_offer, open_sealed, seal } from "../src/sync_seal.ts";
import { follow_device, forget_holder, permission_migrations, permission_owner, read_follows, read_holder, set_holder_template } from "../src/permission_store.ts";

// ── Devices ──────────────────────────────────────────────────────────────────

const engine = create_sync_engine({ tables: [{ name: "lists", key_columns: ["id"] }, { name: "covers", key_columns: ["id"] }] });

function open_database(): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  migrate(database, ["CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL); CREATE TABLE covers (id TEXT PRIMARY KEY, file TEXT NOT NULL)"]);
  engine.install(database);
  return database;
}

function memory_storage(back_up = vi.fn()): PeerStorage & Required<Pick<PeerStorage, "read_server" | "write_server">> & { back_up: typeof back_up } {
  let identity: PeerIdentity | null = null;
  let peers: PeerRecord[] = [];
  let server: SavedServer | null = null;
  let name: string | null = null;
  let book: Record<string, DeviceAddresses> = {};
  return {
    read_device_addresses: () => book,
    write_device_addresses: (written) => void (book = written),
    read_name: () => name,
    write_name: (written) => void (name = written),
    read_server: () => server,
    write_server: (written) => void (server = written),
    read_identity: () => identity,
    write_identity: (written) => void (identity = written),
    read_peers: () => peers,
    write_peers: (written) => void (peers = written),
    back_up_before_replace: back_up,
    back_up,
  };
}

function memory_files(): SyncFileStore {
  const files = new Map<string, Uint8Array>();
  return { read: async (name) => files.get(name), write: async (name, bytes) => void files.set(name, bytes), has: async (name) => files.has(name) };
}

// Delivers each call to the device answering at the address's origin, as the network would.
class Network {
  devices = new Map<string, SyncPeer>();
  down = new Set<string>();
  // Origins whose answer is lost on the way back, after the device handled the call, as a call that times out.
  lost = new Set<string>();
  // The most bytes a call or its answer carries in time, as a slow device; a bigger one times out.
  most_bytes = Infinity;

  // Account calls a server answers at an origin, by path, such as /api/login.
  accounts = new Map<string, (path: string, body: unknown, token: string) => { status: number; json: unknown }>();

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const account = this.accounts.get(url.origin);
    if (account && url.pathname !== "/api/sync/peer") {
      if (this.down.has(url.origin)) throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const token = (headers.authorization ?? "").replace(/^Bearer /, "");
      const answer = account(url.pathname, JSON.parse(String(init?.body ?? "null")), token);
      return new Response(JSON.stringify(answer.json), { status: answer.status });
    }
    const device = this.devices.get(url.origin);
    if (!device || this.down.has(url.origin)) throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    if (url.pathname.endsWith("/sync/peer/hello")) return new Response(JSON.stringify(device.hello()), { status: 200 });
    const headers = init?.headers as Record<string, string>;
    if ((init!.body as Uint8Array).length > this.most_bytes) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const reply = await device.answer({ device: headers[peer_device_header]!, key: headers[peer_key_header], body: new Uint8Array(init!.body as Uint8Array) });
    if (this.lost.has(url.origin) || (reply.body as Uint8Array).length > this.most_bytes) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    return new Response(reply.body as BodyInit, { status: reply.status });
  };
}

interface Device {
  peer: SyncPeer;
  database: SqlDatabase;
  storage: ReturnType<typeof memory_storage>;
  files: SyncFileStore;
}

function device(network: Network, name: string, address: string | null, extra: Partial<SyncPeerOptions> = {}): Device {
  const database = open_database();
  const storage = memory_storage();
  const files = memory_files();
  const peer = create_sync_peer({
    app: "x-test",
    engine,
    database: () => database,
    storage,
    device_name: name,
    addresses: () => (address ? [address] : []),
    files: { store: files, referenced: (opened) => (opened.prepare("SELECT file FROM covers").all() as { file: string }[]).map((row) => row.file) },
    fetch: network.fetch,
    retry_after_failure_ms: 0,
    ...extra,
  });
  if (address) network.devices.set(new URL(address).origin, peer);
  return { peer, database, storage, files };
}

function names(database: SqlDatabase): string[] {
  return (database.prepare("SELECT name FROM lists ORDER BY id").all() as { name: string }[]).map((row) => row.name);
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("sync peer pairing", () => {
  it("pairs two devices with a code and merges both copies, the newest write of each value winning", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    desktop.database.exec("INSERT INTO lists VALUES ('l1', 'Older name'), ('l2', 'Desk only')");
    await new Promise((resolve) => setTimeout(resolve, 5));
    phone.database.exec("INSERT INTO lists VALUES ('l1', 'Newer name'), ('l3', 'Phone only')");

    const status = await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    expect(names(phone.database)).toEqual(["Newer name", "Desk only", "Phone only"]);
    expect(names(desktop.database)).toEqual(["Newer name", "Desk only", "Phone only"]);
    expect(status.peers.map((peer) => [peer.name, peer.state])).toEqual([["Desktop", "idle"]]);
    expect(desktop.peer.get_status().peers.map((peer) => peer.name)).toEqual(["Phone"]);
  });

  it("refuses a used code, a code of another app, its own code, and a mistyped one", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    const laptop = device(network, "Laptop", null);
    const { code } = desktop.peer.create_pairing_code();
    await phone.peer.pair_device(code);

    await expect(laptop.peer.pair_device(code)).rejects.toThrow("used already");
    await expect(desktop.peer.pair_device(code)).rejects.toThrow("made on this device");
    await expect(laptop.peer.pair_device("x-sync:nonsense")).rejects.toThrow("mistyped");
    await expect(laptop.peer.pair_device("hello")).rejects.toThrow("not a pairing code");
    const offer = { app: "x-other", device: desktop.peer.device, public_key: "", name: "Desktop", addresses: [], secret: "" };
    await expect(laptop.peer.pair_device(encode_pairing_offer(offer))).rejects.toThrow("key does not match");
    expect(() => phone.peer.create_pairing_code()).toThrow("cannot reach this one");
  });

  it("lets a code run out", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { pairing_code_ms: -1 });
    const phone = device(network, "Phone", null);
    await expect(phone.peer.pair_device(desktop.peer.create_pairing_code().code)).rejects.toThrow("ran out");
  });
});

describe("sync peer group", () => {
  it("sends again what a device answered with but the caller never got", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const laptop = device(network, "Laptop", "https://laptop.lan:3920/");
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);

    desktop.database.exec("INSERT INTO lists VALUES ('l1', 'From the desktop')");
    network.lost.add("https://desktop.lan:3920");
    await laptop.peer.sync_now();
    network.lost.clear();
    expect(names(laptop.database)).toEqual([]);

    // The desktop calling first must not take the lost answer as delivered.
    await desktop.peer.sync_now();
    await laptop.peer.sync_now();
    expect(names(laptop.database)).toEqual(["From the desktop"]);
  });

  it("carries a long history both ways in pages, within one round", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { changes_per_call: 3 });
    const laptop = device(network, "Laptop", "https://laptop.lan:3920/", { changes_per_call: 3 });
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);

    for (let index = 10; index < 30; index += 1) desktop.database.exec(`INSERT INTO lists VALUES ('d${index}', 'Desktop ${index}')`);
    for (let index = 10; index < 25; index += 1) laptop.database.exec(`INSERT INTO lists VALUES ('l${index}', 'Laptop ${index}')`);
    await laptop.peer.sync_now();

    expect(names(laptop.database)).toHaveLength(35);
    expect(names(desktop.database)).toEqual(names(laptop.database));
    expect(laptop.peer.get_status().pending_changes).toBe(0);
  });

  // A phone taking a long history can't finish a full page within a call's time; smaller pages, both ways, still get through.
  it("sends smaller pages, both ways, to a device that runs out of time on a full one", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { changes_per_call: 200 });
    const phone = device(network, "Phone", "https://phone.lan:3920/", { changes_per_call: 200 });
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    for (let index = 100; index < 300; index += 1) desktop.database.exec(`INSERT INTO lists VALUES ('d${index}', 'Desktop ${index}')`);
    for (let index = 100; index < 250; index += 1) phone.database.exec(`INSERT INTO lists VALUES ('p${index}', 'Phone ${index}')`);
    network.most_bytes = 6000;
    await phone.peer.sync_now();

    expect(names(phone.database)).toHaveLength(350);
    expect(names(desktop.database)).toEqual(names(phone.database));
    expect(phone.peer.get_status().peers.find((peer) => peer.name === "Desktop")?.error).toBe("");
  });

  it("introduces devices to each other and passes changes on through a device both reach", async () => {
    const network = new Network();
    const server = device(network, "Server", "https://tasks.example.org/api/");
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    await desktop.peer.pair_device(server.peer.create_pairing_code().code);
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    // The phone learnt of the server from the desktop; the server learns of the phone on the desktop's next exchange.
    expect(phone.peer.get_status().peers.map((peer) => peer.name).sort()).toEqual(["Desktop", "Server"]);
    await desktop.peer.sync_now();
    expect(server.peer.get_status().peers.map((peer) => peer.name).sort()).toEqual(["Desktop", "Phone"]);

    phone.database.exec("INSERT INTO lists VALUES ('l1', 'From the phone')");
    network.down.add("https://tasks.example.org");
    await phone.peer.sync_now();
    await desktop.peer.sync_now();
    network.down.clear();
    await desktop.peer.sync_now();
    expect(names(server.database)).toEqual(["From the phone"]);

    server.database.exec("UPDATE lists SET name = 'From the server'");
    await phone.peer.sync_now();
    expect(names(phone.database)).toEqual(["From the server"]);
    expect(phone.peer.get_status().pending_changes).toBe(0);
  });

  it("refuses a removed device, and the removal reaches the rest of the group", async () => {
    const network = new Network();
    const server = device(network, "Server", "https://tasks.example.org/api/");
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    await desktop.peer.pair_device(server.peer.create_pairing_code().code);
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    await desktop.peer.sync_now();

    desktop.peer.remove_device(phone.peer.device);
    await desktop.peer.sync_now();
    expect(server.peer.get_status().peers.map((peer) => peer.name)).toEqual(["Desktop"]);

    phone.database.exec("INSERT INTO lists VALUES ('l1', 'Lost phone')");
    const status = await phone.peer.sync_now();
    expect(status.state).toBe("failed");
    expect(status.error).toContain("not paired");
    expect(names(desktop.database)).toEqual([]);
  });

  it("tells a device it cannot reach apart from one that refused it", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    network.down.add("https://desktop.lan:3920");
    const status = await phone.peer.sync_now();
    expect(status.state).toBe("offline");
    expect(status.error).toContain("ECONNREFUSED");
  });
});

describe("sync peer schema", () => {
  it("refuses to trade changes with a device keeping its data in another layout until both have run the same steps", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    for (const each of [desktop, phone]) migrate(each.database, ["CREATE TABLE notes (id TEXT PRIMARY KEY)"], { owner: "notes" });
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    migrate(desktop.database, ["CREATE TABLE notes (id TEXT PRIMARY KEY)", "ALTER TABLE notes ADD COLUMN body TEXT"], { owner: "notes" });
    desktop.database.exec("INSERT INTO lists VALUES ('l1', 'After the upgrade')");
    const status = await phone.peer.sync_now();
    expect(status.peers[0]!.error).toBe("Desktop refused: Phone keeps its data in an older layout; update it to sync");
    expect(names(phone.database)).toEqual([]);

    migrate(phone.database, ["CREATE TABLE notes (id TEXT PRIMARY KEY)", "ALTER TABLE notes ADD COLUMN body TEXT"], { owner: "notes" });
    await phone.peer.sync_now();
    expect(names(phone.database)).toEqual(["After the upgrade"]);
  });

  it("says which side is behind, and refuses a device that sends no schema only when asked to", () => {
    expect(schema_problem({ notes: 2 }, { notes: 1 }, "Phone", false)).toBe("Phone keeps its data in an older layout; update it to sync");
    expect(schema_problem({ notes: 1 }, { notes: 2 }, "Phone", false)).toBe("this device keeps its data in an older layout than Phone; update it to sync");
    expect(schema_problem({ notes: 1 }, { notes: 1, tags: 1 }, "Phone", false)).toBe("this device keeps its data in an older layout than Phone; update it to sync");
    expect(schema_problem({ notes: 1 }, { notes: 1 }, "Phone", true)).toBeNull();
    expect(schema_problem({ notes: 1 }, undefined, "Phone", false)).toBeNull();
    expect(schema_problem({ notes: 1 }, undefined, "Phone", true)).toBe("Phone runs an older version of the app; update it to sync");
  });
});

describe("sync peer calls", () => {
  it("refuses a call from an unpaired device, a call sealed for another device, and a replayed one", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    const stranger = device(network, "Stranger", null);
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    const unpaired = await desktop.peer.answer({ device: stranger.peer.device, body: new Uint8Array(40) });
    expect(unpaired.status).toBe(403);

    const phone_keys = phone.storage.read_identity()!;
    const desktop_key = desktop.storage.read_identity()!.public_key;
    const garbled = await desktop.peer.answer({ device: phone.peer.device, body: new Uint8Array(64) });
    expect(garbled).toMatchObject({ status: 400, body: "the call was not sealed for this device" });

    const elsewhere = seal({ to: "SOMEONE-ELSE", at: Date.now(), call: "snapshot", args: {} }, undefined, desktop_key, phone_keys.secret_key);
    expect((await desktop.peer.answer({ device: phone.peer.device, body: elsewhere.body })).status).toBe(400);

    const once = seal({ to: desktop.peer.device, at: Date.now(), call: "snapshot", args: {} }, undefined, desktop_key, phone_keys.secret_key);
    expect((await desktop.peer.answer({ device: phone.peer.device, body: once.body })).status).toBe(200);
    expect(await desktop.peer.answer({ device: phone.peer.device, body: once.body })).toMatchObject({ status: 400, body: "the call was already answered" });

    const stale = seal({ to: desktop.peer.device, at: Date.now() - 60 * 60_000, call: "snapshot", args: {} }, undefined, desktop_key, phone_keys.secret_key);
    expect((await desktop.peer.answer({ device: phone.peer.device, body: stale.body })).status).toBe(400);

    const stranger_keys = stranger.storage.read_identity()!;
    const not_pairing = seal({ to: desktop.peer.device, at: Date.now(), call: "snapshot", args: {} }, undefined, desktop_key, stranger_keys.secret_key);
    expect((await desktop.peer.answer({ device: stranger.peer.device, key: stranger_keys.public_key, body: not_pairing.body })).status).toBe(403);
  });

  it("refuses calls it cannot carry out in plain words, and answers a wait with nothing changed", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    const phone_keys = phone.storage.read_identity()!;
    const desktop_key = desktop.storage.read_identity()!.public_key;

    async function ask(call: string, args: unknown): Promise<unknown> {
      const sealed = seal({ to: desktop.peer.device, at: Date.now(), call, args }, undefined, desktop_key, phone_keys.secret_key);
      const reply = await desktop.peer.answer({ device: phone.peer.device, body: sealed.body });
      return open_sealed(reply.body as Uint8Array, desktop_key, phone_keys.secret_key)?.json;
    }

    expect(await ask("exchange", { changes: "none" })).toMatchObject({ error: "send site, generation, cursor and a list of changes" });
    expect(await ask("files_missing", { names: ["../db"] })).toMatchObject({ error: "send the names of files as sha256 hex" });
    expect(await ask("file_get", { name: "nope" })).toMatchObject({ error: "a file's name is the sha256 of its bytes" });
    expect(await ask("file_get", { name: "0".repeat(64) })).toMatchObject({ result: { found: false } });
    expect(await ask("file_put", { name: "bad" })).toMatchObject({ error: "a file's name is the sha256 of its bytes" });
    expect(await ask("pair", { secret: "wrong", me: {} })).toMatchObject({ error: expect.stringContaining("ran out") });
    const state = engine.read_state(desktop.database);
    expect(await ask("wait", { cursor: { generation: state.generation, seq: state.last_seq }, wait_ms: 0 })).toMatchObject({ result: { changed: false } });
  });

  it("makes every device match a restored copy once, each keeping a copy first", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    desktop.database.exec("INSERT INTO lists VALUES ('l1', 'Kept')");
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    desktop.database.exec("INSERT INTO lists VALUES ('l2', 'Added after the backup')");
    await phone.peer.sync_now();
    expect(names(phone.database)).toEqual(["Kept", "Added after the backup"]);

    // A restore puts back the data the backup held, then forgets the history.
    phone.database.exec("DELETE FROM lists WHERE id = 'l2'");
    engine.forget_history(phone.database);
    await phone.peer.sync_now();

    expect(names(desktop.database)).toEqual(["Kept"]);
    expect(desktop.storage.back_up).toHaveBeenCalledTimes(1);
    await phone.peer.sync_now();
    expect(desktop.storage.back_up).toHaveBeenCalledTimes(1);
  });

  it("sends a device's changes again from the start after its counter started over", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    phone.database.exec("INSERT INTO lists VALUES ('l1', 'From the phone')");
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    desktop.database.exec("DELETE FROM lists");
    engine.write_state(desktop.database, { generation: "restarted" });
    desktop.database.exec("DELETE FROM sync_cells");
    await phone.peer.sync_now();
    await phone.peer.sync_now();
    expect(names(desktop.database)).toEqual(["From the phone"]);
  });

  it("settles to sending nothing between two devices that call each other, after one resend", async () => {
    const network = new Network();
    const sent: number[] = [];
    const counting = { ...engine, collect_changes_page: (...args: Parameters<typeof engine.collect_changes_page>) => { const page = engine.collect_changes_page(...args); sent.push(page.changes.length); return page; } };
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { engine: counting });
    const phone = device(network, "Phone", "https://phone.lan:3920/", { engine: counting });
    desktop.database.exec("INSERT INTO lists VALUES ('l1', 'Desk'), ('l2', 'Also desk')");
    phone.database.exec("INSERT INTO lists VALUES ('l3', 'Phone')");
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    // One resend each way, as after a change of what either allows the other, answered under a generation of its own.
    mark_peer_for_resend(desktop.database, phone.peer.device);
    mark_peer_for_resend(phone.database, desktop.peer.device);
    for (let round = 0; round < 3; round += 1) for (const each of [desktop, phone]) await each.peer.sync_now();

    const rounds: number[] = [];
    for (let round = 0; round < 4; round += 1) {
      sent.length = 0;
      for (const each of [desktop, phone]) await each.peer.sync_now();
      rounds.push(sent.reduce((sum, count) => sum + count, 0));
    }
    expect(rounds).toEqual([0, 0, 0, 0]);
    expect(names(desktop.database)).toEqual(["Desk", "Also desk", "Phone"]);
    expect(names(phone.database)).toEqual(["Desk", "Also desk", "Phone"]);
  });

  it("moves the files the rows name both ways", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    const from_phone = await put_file(phone.files, new TextEncoder().encode("phone photo"));
    const from_desktop = await put_file(desktop.files, new TextEncoder().encode("desktop cover"));
    phone.database.prepare("INSERT INTO covers VALUES ('c1', ?)").run(from_phone);
    desktop.database.prepare("INSERT INTO covers VALUES ('c2', ?)").run(from_desktop);

    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    expect(await desktop.files.has(from_phone)).toBe(true);
    expect(new TextDecoder().decode(await phone.files.read(from_desktop))).toBe("desktop cover");
  });

  it("hears of the other device's changes at once while it runs", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const on_remote_change = vi.fn();
    const phone = device(network, "Phone", null, { wait_ms: 200, on_remote_change, full_sync_ms: 60_000 });
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    phone.peer.start();
    try {
      desktop.database.exec("INSERT INTO lists VALUES ('l1', 'Heard at once')");
      await vi.waitFor(() => expect(names(phone.database)).toEqual(["Heard at once"]), { timeout: 3000 });
      expect(on_remote_change).toHaveBeenCalled();
    } finally {
      phone.peer.stop();
    }
  });

  it("answers the page's calls under their bridge names, and takes addresses found on the network", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    const methods = sync_device_methods(phone.peer);
    expect(methods.get_sync_status().state).toBe("off");
    await methods.pair_device(desktop.peer.create_pairing_code().code);

    network.devices.set("https://192.168.1.9:3920", desktop.peer);
    network.down.add("https://desktop.lan:3920");
    phone.peer.found_address(desktop.peer.device, "https://192.168.1.9:3920");
    expect((await methods.sync_now()).state).toBe("idle");
    expect(methods.remove_device(desktop.peer.device).state).toBe("off");
    expect(() => normalise_address("ftp://desktop.lan")).toThrow("https://");
    expect(() => normalise_address("http://192.168.1.9:3920")).toThrow("https://");
    expect(normalise_address("http://127.0.0.1:3920")).toBe("http://127.0.0.1:3920/");
  });
});

// ── Servers ──────────────────────────────────────────────────────────────────

// A server at srv.example whose sign-in takes alice's password, gives admin tokens to alice and a plain one to bob.
function server(network: Network, options: { code?: boolean } = {}) {
  const srv = device(network, "Server", "https://srv.example/api/");
  const tokens = new Map<string, { user: string; device: string; admin: boolean }>();
  const calls: string[] = [];
  network.accounts.set("https://srv.example", (path, body, token) => {
    calls.push(path);
    const args = body as Record<string, string> & string[];
    if (path === "/api/login") {
      const name = String(args.name).toLowerCase();
      const admin = name === "alice" && args.password === "secret";
      const user = name === "bob" && args.password === "pw";
      if (!admin && !user) return { status: 401, json: { error: "Wrong name or password." } };
      if (options.code && admin && args.code !== "123456") return { status: 401, json: { error: "Enter the code from your authenticator app." } };
      const issued = `token-${tokens.size + 1}`;
      tokens.set(issued, { user: name, device: args.device, admin });
      return { status: 200, json: { token: issued } };
    }
    const holder = tokens.get(token);
    if (!holder) return { status: 401, json: { error: "Sign in." } };
    if (path === "/api/logout") return (tokens.delete(token), { status: 204, json: null });
    if (!holder.admin) return { status: 403, json: { error: "Forbidden." } };
    if (path === "/api/sync/create_pairing_code") return { status: 200, json: srv.peer.create_pairing_code() };
    if (path === "/api/sync/remove_device") return { status: 200, json: srv.peer.remove_device(args[0]!) };
    return { status: 404, json: null };
  });
  return { ...srv, tokens, calls };
}

describe("signing in to a server", () => {
  it("links the device in the same step, merging both copies, and keeps the server with its own token", async () => {
    const network = new Network();
    const srv = server(network);
    const laptop = device(network, "Laptop", null);
    srv.database.exec("INSERT INTO lists VALUES ('l1', 'On the server')");
    laptop.database.exec("INSERT INTO lists VALUES ('l2', 'On the laptop')");

    const status = await laptop.peer.sign_in_to_server("SRV.example/", { name: "Alice", password: "secret" });

    expect(names(laptop.database)).toEqual(["On the server", "On the laptop"]);
    expect(names(srv.database)).toEqual(["On the server", "On the laptop"]);
    expect(status.server).toEqual({ address: "https://srv.example", user: "alice", device: srv.peer.device });
    expect(status.peers.map((peer) => peer.name)).toEqual(["Server"]);
    expect(laptop.storage.read_server()).toMatchObject({ token: "token-1" });
    expect([...srv.tokens.values()]).toEqual([{ user: "alice", device: "Laptop", admin: true }]);
  });

  it("passes on the server's refusals, asks for the code, and refuses a user who is not an admin, giving the token back", async () => {
    const network = new Network();
    const srv = server(network, { code: true });
    const laptop = device(network, "Laptop", null);

    await expect(laptop.peer.sign_in_to_server("srv.example", { name: "alice", password: "wrong" })).rejects.toThrow("Wrong name or password.");
    await expect(laptop.peer.sign_in_to_server("srv.example", { name: "alice", password: "secret" })).rejects.toThrow("authenticator");
    await expect(laptop.peer.sign_in_to_server("srv.example", { name: "bob", password: "pw" })).rejects.toThrow("Only an admin");
    expect(srv.tokens.size).toBe(0);
    await laptop.peer.sign_in_to_server("srv.example", { name: "alice", password: "secret", code: "123456" });
    expect(laptop.peer.get_status().server?.user).toBe("alice");
    await expect(laptop.peer.sign_in_to_server("", { name: "alice", password: "secret" })).rejects.toThrow("Enter the server's address.");
    network.down.add("https://srv.example");
    await expect(laptop.peer.sign_in_to_server("srv.example", { name: "alice", password: "secret" })).rejects.toThrow("did not answer");
  });

  it("signing in again renews the token rather than linking twice", async () => {
    const network = new Network();
    const srv = server(network);
    const laptop = device(network, "Laptop", null);
    await laptop.peer.sign_in_to_server("srv.example", { name: "alice", password: "secret" });
    await laptop.peer.sign_in_to_server("srv.example", { name: "alice", password: "secret" });

    expect(laptop.peer.get_status().peers).toHaveLength(1);
    expect([...srv.tokens.keys()]).toEqual(["token-2"]);
  });

  it("signing out takes the device out of the group, which reaches the others, and keeps the data", async () => {
    const network = new Network();
    const srv = server(network);
    const laptop = device(network, "Laptop", null);
    const phone = device(network, "Phone", null);
    laptop.database.exec("INSERT INTO lists VALUES ('l1', 'Kept')");
    await laptop.peer.sign_in_to_server("srv.example", { name: "alice", password: "secret" });
    await phone.peer.sign_in_to_server("srv.example", { name: "alice", password: "secret" });

    const status = await laptop.peer.sign_out_of_server();

    expect(status.server).toBeNull();
    expect(status.peers).toEqual([]);
    expect(names(laptop.database)).toEqual(["Kept"]);
    expect(srv.peer.get_status().peers.map((peer) => peer.name)).toEqual(["Phone"]);
    await phone.peer.sync_now();
    expect(phone.peer.get_status().peers.map((peer) => peer.name)).toEqual(["Server"]);
    expect([...srv.tokens.values()].map((token) => token.device)).toEqual(["Phone"]);
  });

  it("forgets the sign-in when the server is removed from the group", async () => {
    const network = new Network();
    const srv = server(network);
    const laptop = device(network, "Laptop", null);
    await laptop.peer.sign_in_to_server("srv.example", { name: "alice", password: "secret" });

    const status = laptop.peer.remove_device(srv.peer.device);

    expect(status.server).toBeNull();
    expect(srv.tokens.size).toBe(0);
  });

  it("makes a typed address whole", () => {
    expect(server_address(" Tasks.Example.org/x/ ")).toBe("https://tasks.example.org/x");
    expect(() => server_address("http://10.0.0.2:8080")).toThrow("https://");
    expect(server_address("http://localhost:8080")).toBe("http://localhost:8080");
    expect(() => server_address("ftp://x")).toThrow("https://");
  });
});

// ── Linking ──────────────────────────────────────────────────────────────────

describe("linking a device with matching codes", () => {
  // Lets every device trade what it has with the others it reaches, a few times, as the waiting calls would.
  async function settle(...devices: Device[]): Promise<void> {
    for (let round = 0; round < 3; round++) {
      for (const each of devices) await each.peer.sync_now();
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }

  async function group_of_two(network: Network) {
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const laptop = device(network, "Laptop", null);
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    return { desktop, laptop };
  }

  it("links a phone through the desktop it reaches, approved on a laptop that reaches only the desktop, once both accept", async () => {
    const network = new Network();
    const { desktop, laptop } = await group_of_two(network);
    const phone = device(network, "Phone", null, { link_poll_ms: 5 });
    desktop.database.exec("INSERT INTO lists VALUES ('l1', 'From the group')");

    await phone.peer.start_linking("https://desktop.lan:3920");
    expect(phone.peer.get_status().links).toMatchObject([{ role: "new", name: "Desktop", device: desktop.peer.device, state: "waiting" }]);
    await settle(laptop);
    const [request] = laptop.peer.get_status().links!;
    expect(request).toMatchObject({ role: "linked", name: "Phone", device: phone.peer.device, state: "waiting", code: null });
    expect(desktop.peer.get_status().links).toMatchObject([{ name: "Phone", state: "waiting" }]);

    laptop.peer.answer_link(request!.id);
    await vi.waitFor(async () => {
      await settle(laptop);
      expect(laptop.peer.get_status().links![0]!.code).not.toBeNull();
      expect(phone.peer.get_status().links![0]!.code).not.toBeNull();
    });
    const on_laptop = laptop.peer.get_status().links![0]!;
    const on_phone = phone.peer.get_status().links![0]!;
    expect(on_phone.code).toEqual(on_laptop.code);
    expect(on_phone).toMatchObject({ name: "Laptop", device: laptop.peer.device, state: "comparing" });
    // The desktop passed the messages on but is not the one comparing, so it shows nothing more.
    expect(desktop.peer.get_status().links).toEqual([]);

    phone.peer.accept_link(on_phone.id);
    laptop.peer.accept_link(on_laptop.id);
    await vi.waitFor(async () => {
      await settle(laptop, desktop);
      expect(phone.peer.get_status().peers.map((peer) => peer.name).sort()).toEqual(["Desktop", "Laptop"]);
      expect(laptop.peer.get_status().peers.map((peer) => peer.name).sort()).toEqual(["Desktop", "Phone"]);
    });
    await settle(phone, desktop);
    expect(desktop.peer.get_status().peers.map((peer) => peer.name).sort()).toEqual(["Laptop", "Phone"]);
    expect(names(phone.database)).toEqual(["From the group"]);
    expect(phone.peer.get_status().links).toEqual([]);
    expect(laptop.peer.get_status().links).toEqual([]);
  });

  it("links nothing until both sides accept, and a cancel on either side ends it", async () => {
    const network = new Network();
    const { desktop, laptop } = await group_of_two(network);
    const phone = device(network, "Phone", null, { link_poll_ms: 5 });
    await phone.peer.start_linking("https://desktop.lan:3920");
    await settle(laptop);
    const id = laptop.peer.get_status().links![0]!.id;
    laptop.peer.answer_link(id);
    await vi.waitFor(async () => {
      await settle(laptop);
      expect(phone.peer.get_status().links![0]!.code).not.toBeNull();
    });
    laptop.peer.accept_link(id);
    await settle(laptop, desktop);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(phone.peer.get_status().peers).toEqual([]);
    expect(laptop.peer.get_status().peers.map((peer) => peer.name)).toEqual(["Desktop"]);

    laptop.peer.cancel_link(id);
    await vi.waitFor(async () => {
      await settle(laptop);
      expect(phone.peer.get_status().links![0]).toMatchObject({ state: "failed", error: expect.stringContaining("cancelled") });
    });
  });

  it("refuses a request from a device already in the group, answers who it is at the hello path, and refuses another app", async () => {
    const network = new Network();
    const { desktop, laptop } = await group_of_two(network);
    expect(desktop.peer.hello()).toEqual({ app: "x-test", device: desktop.peer.device, public_key: expect.any(String), name: "Desktop" });
    await expect(laptop.peer.start_linking("https://desktop.lan:3920")).rejects.toThrow("in a group already");
    const other = device(network, "Other app", "https://other.lan:3920/", { app: "x-other" });
    const phone = device(network, "Phone", null);
    await expect(phone.peer.start_linking("https://other.lan:3920")).rejects.toThrow("not this app");
    await expect(phone.peer.start_linking("https://nowhere.lan:3920")).rejects.toThrow("nothing answers");
    void other;
  });
});

describe("a device's name and kind", () => {
  it("keeps the name the user gave it, says it at the hello path, and passes it on to the group with its kind", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { device_kind: "computer" });
    const laptop = device(network, "Laptop", null, { device_kind: "phone" });
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    expect(desktop.peer.get_status().peers).toMatchObject([{ name: "Laptop", kind: "phone" }]);
    expect(laptop.peer.get_status()).toMatchObject({ kind: "phone", peers: [{ name: "Desktop", kind: "computer" }] });

    expect(() => laptop.peer.rename_device("   ")).toThrow("Enter a name");
    expect(laptop.peer.rename_device("  Kitchen tablet ").name).toBe("Kitchen tablet");
    expect(laptop.storage.read_name!()).toBe("Kitchen tablet");
    expect(laptop.peer.hello()).toMatchObject({ name: "Kitchen tablet", kind: "phone" });
    await laptop.peer.sync_now();
    expect(desktop.peer.get_status().peers).toMatchObject([{ name: "Kitchen tablet", kind: "phone" }]);

    // The name outlives the app: a peer started again on the same storage keeps it.
    const again = create_sync_peer({ app: "x-test", engine, database: () => laptop.database, storage: laptop.storage, device_name: "Laptop", fetch: network.fetch });
    expect(again.get_status().name).toBe("Kitchen tablet");
  });

  it("tells the devices it is linked with when its kind changes, as a phone whose daemon called itself a computer", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { device_kind: "computer" });
    const phone = device(network, "Phone", null, { device_kind: "computer" });
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    expect(desktop.peer.get_status().peers).toMatchObject([{ name: "Phone", kind: "computer" }]);

    const updated = create_sync_peer({ app: "x-test", engine, database: () => phone.database, storage: phone.storage, device_name: "Phone", device_kind: "phone", fetch: network.fetch });
    await updated.sync_now();
    expect(desktop.peer.get_status().peers).toMatchObject([{ name: "Phone", kind: "phone" }]);
  });

  it("drops a kind it does not know from another device's entry", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { device_kind: "toaster" as never });
    const laptop = device(network, "Laptop", null);
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    expect(laptop.peer.get_status().peers[0]).not.toHaveProperty("kind");
  });
});

describe("devices found on the network", () => {
  // Answers hello calls to each device's libp2p address, as the node would; a device is reached by its peer ID.
  function peer_network(devices: Map<string, SyncPeer>, asked: string[]): SyncPeerOptions["peer_fetch"] {
    return async (address, path) => {
      asked.push(address);
      const target = devices.get(address.split("/p2p/").at(-1)!);
      if (!target) throw new Error("dial failed");
      if (path !== "sync/peer/hello") throw new Error(`unexpected ${path}`);
      return new Response(JSON.stringify(target.hello()), { status: 200 });
    };
  }

  it("lists the app's devices found outside the group by the name they give, and not the group's own", async () => {
    const network = new Network();
    const by_id = new Map<string, SyncPeer>();
    const asked: string[] = [];
    const extra = { peer_fetch: peer_network(by_id, asked), found_name_ms: 60_000 };
    const laptop = device(network, "Laptop", "https://laptop.lan:3920/", extra);
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { ...extra, device_kind: "computer" });
    const server = device(network, "Home server", null, { ...extra, device_kind: "always_on" });
    const other = device(network, "Other app", null, { ...extra, app: "x-other" });
    by_id.set("12D3KooWDesk", desktop.peer);
    by_id.set("12D3KooWServ", server.peer);
    by_id.set("12D3KooWOther", other.peer);
    const desk_address = "/ip4/192.168.1.5/tcp/23928/p2p/12D3KooWDesk";

    laptop.peer.found_peer([desk_address, "/ip4/192.168.1.5/udp/23928/webrtc-direct/p2p/12D3KooWDesk"]);
    laptop.peer.found_peer(["/ip4/192.168.1.10/tcp/23928/p2p/12D3KooWServ"]);
    laptop.peer.found_peer(["/ip4/192.168.1.11/tcp/23928/p2p/12D3KooWOther"]);
    laptop.peer.found_peer(["/ip4/192.168.1.12/tcp/23928/p2p/12D3KooWGone"]);
    await vi.waitFor(() => expect(sync_device_methods(laptop.peer).list_found_devices()).toHaveLength(2));
    expect(laptop.peer.list_found_devices()).toEqual([
      { device: desktop.peer.device, name: "Desktop", kind: "computer", address: desk_address },
      { device: server.peer.device, name: "Home server", kind: "always_on", address: "/ip4/192.168.1.10/tcp/23928/p2p/12D3KooWServ" },
    ]);

    // Found again soon after, a device's name is not asked for again.
    laptop.peer.found_peer([desk_address]);
    expect(asked.filter((address) => address === desk_address)).toHaveLength(1);

    // Once in the group, it is no longer offered.
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    expect(laptop.peer.list_found_devices().map((found) => found.name)).toEqual(["Home server"]);
  });

  it("finds a member linked over https again once it only answers over libp2p, as after the upgrade", async () => {
    const network = new Network();
    const by_id = new Map<string, SyncPeer>();
    const peer_fetch = async (address: string, path: string, init: RequestInit) => {
      const target = by_id.get(address.split("/p2p/").at(-1)!);
      if (!target) throw new Error("dial failed");
      if (path === "sync/peer/hello") return new Response(JSON.stringify(target.hello()), { status: 200 });
      const headers = init.headers as Record<string, string>;
      const reply = await target.answer({ device: headers[peer_device_header]!, key: headers[peer_key_header], body: new Uint8Array(init.body as Uint8Array) });
      return new Response(reply.body as BodyInit, { status: reply.status });
    };
    const laptop = device(network, "Laptop", "https://laptop.lan:3920/", { peer_fetch });
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { peer_fetch });
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);

    // The desktop now answers only on its libp2p address, which the laptop's saved record doesn't hold.
    network.down.add("https://desktop.lan:3920");
    by_id.set("12D3KooWDesk", desktop.peer);
    desktop.database.prepare("INSERT INTO covers VALUES ('c9', 'after-upgrade')").run();
    laptop.peer.found_peer(["/ip4/192.168.1.5/tcp/23928/p2p/12D3KooWDesk"]);
    await vi.waitFor(async () => {
      await laptop.peer.sync_now();
      expect(laptop.database.prepare("SELECT file FROM covers WHERE id = 'c9'").all()).toEqual([{ file: "after-upgrade" }]);
    }, { interval: 20 });
    expect(laptop.peer.list_found_devices()).toEqual([]);
  });

  it("stops offering a device not found again for a while", async () => {
    const network = new Network();
    const by_id = new Map<string, SyncPeer>();
    const laptop = device(network, "Laptop", null, { peer_fetch: peer_network(by_id, []), found_device_ms: 300 });
    const desktop = device(network, "Desktop", null);
    by_id.set("12D3KooWDesk", desktop.peer);
    laptop.peer.found_peer(["/ip4/192.168.1.5/tcp/23928/p2p/12D3KooWDesk"]);
    await vi.waitFor(() => expect(laptop.peer.list_found_devices()).toHaveLength(1), { interval: 5 });
    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(laptop.peer.list_found_devices()).toEqual([]);
  });
});

describe("inviting a device to link", () => {
  async function settle(...devices: Device[]): Promise<void> {
    for (let round = 0; round < 3; round++) {
      for (const each of devices) await each.peer.sync_now();
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }

  async function group_of_two(network: Network, extra: Partial<SyncPeerOptions> = {}) {
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { link_poll_ms: 5, ...extra });
    const laptop = device(network, "Laptop", null, { link_poll_ms: 5 });
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    return { desktop, laptop };
  }

  it("lets a device of a group invite one outside it, which links back and joins the group once both accept", async () => {
    const network = new Network();
    const { desktop, laptop } = await group_of_two(network);
    const phone = device(network, "Phone", "https://phone.lan:3920/", { link_poll_ms: 5, device_kind: "phone" });

    const sent = await sync_device_methods(desktop.peer).invite_device("https://phone.lan:3920");
    expect(sent.invites).toMatchObject([{ role: "sent", name: "Phone", device: phone.peer.device, kind: "phone" }]);
    const [received] = phone.peer.get_status().invites!;
    expect(received).toMatchObject({ role: "received", name: "Desktop", device: desktop.peer.device });
    // The invite grants nothing: the phone is in no group, and the desktop's group has not changed.
    expect(phone.peer.get_status().peers).toEqual([]);
    expect(desktop.peer.get_status().peers.map((peer) => peer.name)).toEqual(["Laptop"]);

    const asking = await phone.peer.answer_invite(received!.id, true);
    expect(asking.invites).toEqual([]);
    expect(asking.links).toMatchObject([{ role: "new", name: "Desktop", state: "waiting" }]);
    // The request came back, so the desktop shows it as any other, and no longer waits on the invite.
    const request = desktop.peer.get_status().links![0]!;
    expect(request).toMatchObject({ role: "linked", name: "Phone", state: "waiting" });
    expect(desktop.peer.get_status().invites).toEqual([]);

    desktop.peer.answer_link(request.id);
    await vi.waitFor(() => expect(phone.peer.get_status().links![0]!.code).not.toBeNull());
    expect(phone.peer.get_status().links![0]!.code).toEqual(desktop.peer.get_status().links![0]!.code);
    phone.peer.accept_link(request.id);
    desktop.peer.accept_link(request.id);
    await vi.waitFor(async () => {
      await settle(laptop, desktop);
      expect(phone.peer.get_status().peers.map((peer) => peer.name).sort()).toEqual(["Desktop", "Laptop"]);
      expect(laptop.peer.get_status().peers.map((peer) => peer.name).sort()).toEqual(["Desktop", "Phone"]);
    });
  });

  it("is refused by a device in a group of its own, in plain words on the side inviting", async () => {
    const network = new Network();
    const { desktop } = await group_of_two(network);
    const phone = device(network, "Phone", "https://phone.lan:3920/");
    const tablet = device(network, "Tablet", null);
    await tablet.peer.pair_device(phone.peer.create_pairing_code().code);

    await expect(desktop.peer.invite_device("https://phone.lan:3920")).rejects.toThrow("Phone is linked with other devices of its own. Remove its devices on it first, then invite it again.");
    expect(phone.peer.get_status().invites).toEqual([]);
    expect(desktop.peer.get_status().invites).toEqual([]);
  });

  it("lets an invite run out, and either side take it back", async () => {
    const network = new Network();
    const { desktop } = await group_of_two(network, { link_ms: 300, invite_gap_ms: 0 });
    const phone = device(network, "Phone", "https://phone.lan:3920/", { link_ms: 300, invite_gap_ms: 0 });

    await desktop.peer.invite_device("https://phone.lan:3920");
    expect(phone.peer.get_status().invites).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(phone.peer.get_status().invites).toEqual([]);
    expect(desktop.peer.get_status().invites).toEqual([]);
    await expect(phone.peer.answer_invite("gone", true)).rejects.toThrow("ran out");

    const { invites } = await desktop.peer.invite_device("https://phone.lan:3920");
    await phone.peer.answer_invite(phone.peer.get_status().invites![0]!.id, false);
    await vi.waitFor(() => expect(desktop.peer.get_status().invites).toEqual([]));
    void invites;

    const again = await desktop.peer.invite_device("https://phone.lan:3920");
    await desktop.peer.answer_invite(again.invites![0]!.id, false);
    await vi.waitFor(() => expect(phone.peer.get_status().invites).toEqual([]));
  });

  it("takes one invite at a time from the same device, refusing more until a minute has passed", async () => {
    const network = new Network();
    const { desktop } = await group_of_two(network);
    const phone = device(network, "Phone", "https://phone.lan:3920/");

    await desktop.peer.invite_device("https://phone.lan:3920");
    await expect(desktop.peer.invite_device("https://phone.lan:3920")).rejects.toThrow("invited by this device a moment ago");
    expect(phone.peer.get_status().invites).toHaveLength(1);
    expect(desktop.peer.get_status().invites).toHaveLength(1);
  });
});

describe("a device's addresses, tried in order", () => {
  // Carries calls to a libp2p address to the device answering at its host, as a node would; every address dialled is
  // noted, and a host not in the map does not answer.
  function wire(hosts: Map<string, SyncPeer>, dialled: string[]): SyncPeerOptions["peer_fetch"] {
    return async (address, path, init) => {
      dialled.push(address);
      const device = hosts.get(address.split("/")[2]!);
      if (!device) throw new Error("dial failed");
      if (path.endsWith("sync/peer/hello")) return new Response(JSON.stringify(device.hello()), { status: 200 });
      const headers = init.headers as Record<string, string>;
      const reply = await device.answer({ device: headers[peer_device_header]!, key: headers[peer_key_header], body: new Uint8Array(init.body as Uint8Array) });
      return new Response(reply.body as BodyInit, { status: reply.status });
    };
  }

  const desk_id = "12D3KooWDesk";

  async function pair_over_wire() {
    const network = new Network();
    const hosts = new Map<string, SyncPeer>();
    const dialled: string[] = [];
    const peer_fetch = wire(hosts, dialled);
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/", { addresses: () => [`/ip4/10.0.0.5/tcp/23928/p2p/${desk_id}`], peer_fetch });
    const laptop = device(network, "Laptop", null, { peer_fetch, sync_port: 23928 });
    hosts.set("10.0.0.5", desktop.peer);
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    dialled.length = 0;
    return { network, hosts, dialled, desktop, laptop };
  }

  it("tries the user's addresses first, in order, then the ones found, and says which one answered", async () => {
    const { hosts, dialled, desktop, laptop } = await pair_over_wire();
    hosts.set("192.168.1.10", desktop.peer);
    const status = sync_device_methods(laptop.peer).set_device_addresses(desktop.peer.device, ["192.168.1.9", "192.168.1.10:24000", "home.example.org"], true);
    expect(status.peers[0]).toMatchObject({ address_list: ["192.168.1.9", "192.168.1.10:24000", "home.example.org"], find_automatically: true, reached: null });

    await laptop.peer.sync_now();
    expect(dialled.slice(0, 2)).toEqual([`/ip4/192.168.1.9/tcp/23928/p2p/${desk_id}`, `/ip4/192.168.1.10/tcp/24000/p2p/${desk_id}`]);
    expect(laptop.peer.get_status().peers[0]).toMatchObject({ state: "idle", reached: { address: `/ip4/192.168.1.10/tcp/24000/p2p/${desk_id}`, rank: 1 } });

    // When none of them answers, it is found automatically, after them.
    hosts.delete("192.168.1.10");
    dialled.length = 0;
    await laptop.peer.sync_now();
    expect(dialled.slice(0, 4)).toEqual([
      `/ip4/192.168.1.9/tcp/23928/p2p/${desk_id}`, `/ip4/192.168.1.10/tcp/24000/p2p/${desk_id}`, `/dns/home.example.org/tcp/23928/p2p/${desk_id}`, `/ip4/10.0.0.5/tcp/23928/p2p/${desk_id}`,
    ]);
    expect(laptop.peer.get_status().peers[0]).toMatchObject({ state: "idle", reached: { address: `/ip4/10.0.0.5/tcp/23928/p2p/${desk_id}`, rank: null } });
  });

  it("tries only the user's addresses once finding it automatically is off, and keeps them on this device", async () => {
    const { dialled, desktop, laptop } = await pair_over_wire();
    laptop.peer.set_device_addresses(desktop.peer.device, ["192.168.1.9"], false);
    await laptop.peer.sync_now();
    expect(dialled).toEqual([`/ip4/192.168.1.9/tcp/23928/p2p/${desk_id}`]);
    expect(laptop.peer.get_status().peers[0]!.state).toBe("offline");
    expect(() => laptop.peer.set_device_addresses(desktop.peer.device, [], false)).toThrow("Add an address, or let it be found automatically.");

    // The list outlives the app, and never travels to the other device.
    expect(laptop.storage.read_device_addresses!()).toEqual({ [desktop.peer.device]: { addresses: ["192.168.1.9"], find_automatically: false } });
    const again = create_sync_peer({ app: "x-test", engine, database: () => laptop.database, storage: laptop.storage, device_name: "Laptop" });
    expect(again.get_status().peers[0]).toMatchObject({ address_list: ["192.168.1.9"], find_automatically: false });
    expect(JSON.stringify(desktop.storage.read_peers())).not.toContain("192.168.1.9");
  });

  it("refuses an entry that is not an address, in plain words", async () => {
    const { desktop, laptop } = await pair_over_wire();
    expect(() => laptop.peer.set_device_addresses(desktop.peer.device, ["192.168.1.300"], true)).toThrow("192.168.1.300 isn't an IP address: each of its four numbers goes up to 255.");
    expect(() => read_typed_address("192.168.1")).toThrow("it has four numbers parted by dots");
    expect(() => read_typed_address("home.example.org:99999")).toThrow("a port is a number from 1 to 65535");
    expect(() => read_typed_address("https://home.example.org")).toThrow("without https://");
    expect(() => read_typed_address("home_server")).toThrow("isn't a name a device can have");
    expect(() => read_typed_address("/ip4/1.2.3.4")).toThrow("That isn't an address this app can use.");
    expect(() => laptop.peer.set_device_addresses(desktop.peer.device, ["/ip4/1.2.3.4/tcp/1/p2p/12D3KooWOther"], true)).toThrow("1.2.3.4:1 is another device's address.");
    expect(() => laptop.peer.set_device_addresses("NOPE", ["1.2.3.4"], true)).toThrow("isn't one of your devices");
  });

  it("reads every kind of entry, adding the peer ID, and a WebRTC-Direct address where a phone needs one", () => {
    const known = known_from([`/ip4/10.0.0.5/udp/23928/webrtc-direct/certhash/uEiHash/p2p/${desk_id}`]);
    expect(known).toEqual({ peer_id: desk_id, port: 23928, certhash: "uEiHash" });
    expect(addresses_for_entry("192.168.1.10", known, 23928)).toEqual([`/ip4/192.168.1.10/tcp/23928/p2p/${desk_id}`, `/ip4/192.168.1.10/udp/23928/webrtc-direct/certhash/uEiHash/p2p/${desk_id}`]);
    expect(addresses_for_entry("[fd00::5]:24000", known, 23928)[0]).toBe(`/ip6/fd00::5/tcp/24000/p2p/${desk_id}`);
    expect(addresses_for_entry("Home.Example.org:24000", known, 23928)).toEqual([`/dns/home.example.org/tcp/24000/p2p/${desk_id}`]);
    expect(addresses_for_entry("/ip4/192.168.1.11/tcp/23928", known, 23928)).toEqual([`/ip4/192.168.1.11/tcp/23928/p2p/${desk_id}`]);
    expect(read_typed_address("192.168.1.10").kind).toBe("ip");
    // With no peer ID known yet, the node dials the address bare and learns it in the handshake.
    expect(addresses_for_entry("192.168.1.10", known_from(["https://desktop.lan/"]), 23928)).toEqual(["/ip4/192.168.1.10/tcp/23928"]);
  });
});

// ── Permissions ──────────────────────────────────────────────────────────────

describe("what each side of a link allows the other", () => {
  // The device's own list, as an app made with define_app keeps it.
  function keeps_lists(each: Device): Device {
    migrate(each.database, permission_migrations, { owner: permission_owner });
    return each;
  }

  it("records the template each side chose on accepting, Standard unless it chose one", async () => {
    const network = new Network();
    const desktop = keeps_lists(device(network, "Desktop", "https://desktop.lan:3920/"));
    const phone = keeps_lists(device(network, "Phone", null, { link_poll_ms: 5 }));

    await phone.peer.start_linking("https://desktop.lan:3920");
    const request = desktop.peer.get_status().links![0]!;
    desktop.peer.answer_link(request.id);
    await vi.waitFor(() => expect(phone.peer.get_status().links![0]!.code).not.toBeNull());
    expect(() => phone.peer.accept_link(request.id, "owner" as never)).toThrow("is not a template");
    phone.peer.accept_link(request.id, "view_only");
    desktop.peer.accept_link(request.id);
    await vi.waitFor(() => {
      expect(phone.peer.get_status().peers.map((peer) => peer.name)).toEqual(["Desktop"]);
      expect(desktop.peer.get_status().peers.map((peer) => peer.name)).toEqual(["Phone"]);
    });

    expect(read_holder(phone.database, desktop.peer.device)?.template).toBe("view_only");
    expect(read_holder(desktop.database, phone.peer.device)?.template).toBe("standard");
  });

  it("gives a device paired by a code the default on each side, and forgets it once removed here", async () => {
    const network = new Network();
    const desktop = keeps_lists(device(network, "Desktop", "https://desktop.lan:3920/"));
    const phone = keeps_lists(device(network, "Phone", null));
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    expect(read_holder(phone.database, desktop.peer.device)?.template).toBe("standard");
    expect(read_holder(desktop.database, phone.peer.device)?.template).toBe("standard");

    phone.peer.remove_device(desktop.peer.device);
    expect(read_holder(phone.database, desktop.peer.device)).toBeNull();
  });

  it("gives a device met only through another device nothing", async () => {
    const network = new Network();
    const desktop = keeps_lists(device(network, "Desktop", "https://desktop.lan:3920/"));
    const laptop = keeps_lists(device(network, "Laptop", null));
    const phone = keeps_lists(device(network, "Phone", null));
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    await laptop.peer.sync_now();
    phone.database.exec("UPDATE permission_upgrade SET adopt_linked = 0");

    phone.peer.start();
    phone.peer.stop();
    await phone.peer.sync_now();

    expect(phone.peer.get_status().peers.map((peer) => peer.name).sort()).toEqual(["Desktop", "Laptop"]);
    expect(read_holder(phone.database, desktop.peer.device)?.template).toBe("standard");
    expect(read_holder(phone.database, laptop.peer.device)).toBeNull();
  });

  it("gives the server it signs in to the default, and forgets it on signing out", async () => {
    const network = new Network();
    const srv = server(network);
    keeps_lists(srv);
    const laptop = keeps_lists(device(network, "Laptop", null));
    await laptop.peer.sign_in_to_server("srv.example", { name: "alice", password: "secret" });
    expect(read_holder(laptop.database, srv.peer.device)?.template).toBe("standard");
    expect(read_holder(srv.database, laptop.peer.device)?.template).toBe("standard");

    await laptop.peer.sign_out_of_server();
    expect(read_holder(laptop.database, srv.peer.device)).toBeNull();
  });

  it("introduces the devices a followed device lists at the default, asked of that device, and keeps what is chosen here", async () => {
    const network = new Network();
    const desktop = keeps_lists(device(network, "Desktop", "https://desktop.lan:3920/"));
    const phone = keeps_lists(device(network, "Phone", null));
    const laptop = keeps_lists(device(network, "Laptop", null));
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    set_holder_template(desktop.database, laptop.peer.device, "full_access");
    follow_device(phone.database, desktop.peer.device);

    await phone.peer.sync_now();
    // The laptop comes at the default, not at the Full access the desktop gives it; the desktop keeps what it had.
    expect(read_holder(phone.database, laptop.peer.device)).toMatchObject({ template: "standard", introduced_by: [desktop.peer.device] });
    expect(read_holder(phone.database, desktop.peer.device)?.template).toBe("standard");

    set_holder_template(phone.database, laptop.peer.device, "view_only");
    set_holder_template(desktop.database, laptop.peer.device, "execute_only");
    await phone.peer.sync_now();
    expect(read_holder(phone.database, laptop.peer.device)).toMatchObject({ template: "view_only", introduced_by: [desktop.peer.device] });
    // The phone, given Devices at View, is told what each may do; given none, only which devices are listed.
    expect(read_follows(phone.database)[0]?.holders?.find((holder) => holder.holder === laptop.peer.device)?.template).toBe("execute_only");
    set_holder_template(desktop.database, phone.peer.device, "execute_only");
    await phone.peer.sync_now();
    expect(read_follows(phone.database)[0]?.holders?.find((holder) => holder.holder === laptop.peer.device)).toEqual({ holder: laptop.peer.device, kind: "device", template: null, grants: [] });

    forget_holder(desktop.database, laptop.peer.device);
    await phone.peer.sync_now();
    expect(read_holder(phone.database, laptop.peer.device)).toBeNull();

    // A device the desktop does not list is not shown its list, so the phone keeps the one it had.
    set_holder_template(desktop.database, laptop.peer.device, "full_access");
    forget_holder(desktop.database, phone.peer.device);
    await phone.peer.sync_now();
    expect(read_holder(phone.database, laptop.peer.device)).toBeNull();
  });

  it("removes what a followed device drops, but not a device linked here, nor one another followed device lists", async () => {
    const network = new Network();
    const desktop = keeps_lists(device(network, "Desktop", "https://desktop.lan:3920/"));
    const nas = keeps_lists(device(network, "NAS", "https://nas.lan:3920/"));
    const phone = keeps_lists(device(network, "Phone", null));
    const laptop = keeps_lists(device(network, "Laptop", null));
    const tablet = keeps_lists(device(network, "Tablet", "https://tablet.lan:3920/"));
    const tv = keeps_lists(device(network, "TV", null));
    for (const each of [phone, laptop, tv]) await each.peer.pair_device(desktop.peer.create_pairing_code().code);
    for (const each of [phone, laptop]) await each.peer.pair_device(nas.peer.create_pairing_code().code);
    await phone.peer.pair_device(tablet.peer.create_pairing_code().code);
    await tablet.peer.pair_device(desktop.peer.create_pairing_code().code);
    follow_device(phone.database, desktop.peer.device);
    follow_device(phone.database, nas.peer.device);
    await phone.peer.sync_now();
    expect(read_holder(phone.database, laptop.peer.device)?.introduced_by).toEqual([desktop.peer.device, nas.peer.device].sort());
    expect(read_holder(phone.database, tv.peer.device)?.introduced_by).toEqual([desktop.peer.device]);
    expect(read_holder(phone.database, tablet.peer.device)?.introduced_by).toBeUndefined();
    set_holder_template(phone.database, laptop.peer.device, "view_only");

    for (const each of [laptop, tv, tablet]) forget_holder(desktop.database, each.peer.device);
    await phone.peer.sync_now();
    expect(read_holder(phone.database, tv.peer.device)).toBeNull();
    expect(read_holder(phone.database, laptop.peer.device)).toMatchObject({ template: "view_only", introduced_by: [nas.peer.device] });
    expect(read_holder(phone.database, tablet.peer.device)?.template).toBe("standard");
  });

  it("keeps an introduced device set to No access here at No access while the followed device lists it, and drops it once it does not", async () => {
    const network = new Network();
    const desktop = keeps_lists(device(network, "Desktop", "https://desktop.lan:3920/"));
    const phone = keeps_lists(device(network, "Phone", "https://phone.lan:3920/"));
    const laptop = keeps_lists(device(network, "Laptop", null));
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    follow_device(phone.database, desktop.peer.device);
    await phone.peer.sync_now();
    expect(read_holder(phone.database, laptop.peer.device)?.template).toBe("standard");

    // Removing it here, as No access and the menu's Remove both do, keeps it introduced with nothing.
    forget_holder(phone.database, laptop.peer.device);
    set_holder_template(desktop.database, laptop.peer.device, "full_access");
    await phone.peer.sync_now();
    await phone.peer.sync_now();
    expect(read_holder(phone.database, laptop.peer.device)).toMatchObject({ grants: [], introduced_by: [desktop.peer.device] });
    // The laptop would take the row from the phone; it is the phone that sends nothing.
    set_holder_template(laptop.database, phone.peer.device, "full_access");
    phone.database.exec("INSERT INTO lists VALUES ('p1', 'Phone only')");
    await laptop.peer.sync_now();
    expect(names(laptop.database)).not.toContain("Phone only");

    forget_holder(desktop.database, laptop.peer.device);
    await phone.peer.sync_now();
    expect(read_holder(phone.database, laptop.peer.device)).toBeNull();
  });

  it("passes introductions along through a device that follows another", async () => {
    const network = new Network();
    const desktop = keeps_lists(device(network, "Desktop", "https://desktop.lan:3920/"));
    const laptop = keeps_lists(device(network, "Laptop", "https://laptop.lan:3920/"));
    const phone = keeps_lists(device(network, "Phone", null));
    const tv = keeps_lists(device(network, "TV", null));
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    await tv.peer.pair_device(desktop.peer.create_pairing_code().code);
    await phone.peer.pair_device(laptop.peer.create_pairing_code().code);
    follow_device(laptop.database, desktop.peer.device);
    follow_device(phone.database, laptop.peer.device);

    await laptop.peer.sync_now();
    await phone.peer.sync_now();
    expect(read_holder(phone.database, tv.peer.device)).toMatchObject({ template: "standard", introduced_by: [laptop.peer.device] });
    expect(read_holder(phone.database, desktop.peer.device)).toMatchObject({ template: "standard", introduced_by: [laptop.peer.device] });

    forget_holder(desktop.database, tv.peer.device);
    await laptop.peer.sync_now();
    await phone.peer.sync_now();
    expect(read_holder(phone.database, tv.peer.device)).toBeNull();
  });

  it("keeps the entries and levels an earlier release mirrored, once it asks the followed device again", async () => {
    const network = new Network();
    const desktop = keeps_lists(device(network, "Desktop", "https://desktop.lan:3920/"));
    const phone = keeps_lists(device(network, "Phone", null));
    const laptop = keeps_lists(device(network, "Laptop", null));
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
    // As 0.225.0 left the phone: the desktop at Full access while followed, the laptop mirrored at the desktop's level.
    set_holder_template(phone.database, desktop.peer.device, "full_access");
    set_holder_template(phone.database, laptop.peer.device, "view_only");
    phone.database.prepare("UPDATE permission_holders SET set_by = ? WHERE holder = ?").run(JSON.stringify([desktop.peer.device]), laptop.peer.device);
    phone.database.prepare("INSERT INTO permission_follows (device, holders, seen) VALUES (?, '[]', '')").run(desktop.peer.device);

    await phone.peer.sync_now();
    expect(read_holder(phone.database, desktop.peer.device)?.template).toBe("full_access");
    expect(read_holder(phone.database, laptop.peer.device)).toMatchObject({ template: "view_only", introduced_by: [desktop.peer.device] });
  });

  it("gives devices linked before lists existed Full access when it starts", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop", "https://desktop.lan:3920/");
    const phone = device(network, "Phone", null);
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    keeps_lists(phone);

    phone.peer.start();
    phone.peer.stop();

    expect(read_holder(phone.database, desktop.peer.device)?.template).toBe("full_access");
  });
});

// ── Quiet on the network ─────────────────────────────────────────────────────

describe("the choice to stay quiet on the local network", () => {
  // A device that hears of another on the network, with a switch that only keeps what was chosen.
  function switchable() {
    const network = new Network();
    const other = device(network, "Laptop", null);
    let quiet = false;
    const set_announce_on_network = vi.fn(async (on: boolean) => void (quiet = !on));
    const on_status = vi.fn();
    const { peer } = device(network, "Desktop", null, { quiet: () => quiet, set_announce_on_network, on_status, peer_fetch: async () => new Response(JSON.stringify(other.peer.hello())) });
    return { peer, set_announce_on_network, on_status };
  }

  it("is shown in the status, tells the page, and forgets the devices found on the network", async () => {
    const { peer, on_status } = switchable();
    peer.found_peer(["/ip4/192.168.1.7/tcp/3920/p2p/12D3KooWOther"]);
    await vi.waitFor(() => expect(peer.list_found_devices()).toMatchObject([{ name: "Laptop" }]));
    on_status.mockClear();

    const turned_off = await sync_device_methods(peer).set_announce_on_network(false);

    expect(turned_off).toMatchObject({ quiet: true, quiet_can_change: true });
    expect(on_status).toHaveBeenLastCalledWith(expect.objectContaining({ quiet: true }));
    expect(peer.list_found_devices()).toEqual([]);
    expect((await peer.set_announce_on_network(true)).quiet).toBeUndefined();
  });

  it.each(["false", 0, null, undefined])("refuses %j, which is neither on nor off", async (value) => {
    const { peer, set_announce_on_network } = switchable();
    await expect(peer.set_announce_on_network(value as never)).rejects.toThrow("either on or off");
    expect(set_announce_on_network).not.toHaveBeenCalled();
  });

  it("is refused where the host decides, as a server's config does", async () => {
    const { peer } = device(new Network(), "Home server", null, { quiet: true });
    expect(peer.get_status()).toMatchObject({ quiet: true });
    expect(peer.get_status().quiet_can_change).toBeUndefined();
    await expect(peer.set_announce_on_network(true)).rejects.toThrow("set where it runs");
  });
});
