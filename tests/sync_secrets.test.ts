// Secrets between devices: real engines and peers of a small app, linked over an in-memory network.

import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import { define_app, define_feature } from "../src/app/define.ts";
import { set_holder_grant, set_holder_template } from "../src/permission_store.ts";
import type { SqlDatabase } from "../src/sql.ts";
import type { SyncChange } from "../src/sync_protocol.ts";
import { create_sync_peer, schema_of, type SyncPeer } from "../src/sync_peer.ts";
import { peer_device_header, peer_key_header, type PeerIdentity, type PeerRecord, type PeerStorage, type SavedServer } from "../src/sync_protocol.ts";
import { open_sealed, seal } from "../src/sync_seal.ts";
import { open_secrets, seal_secrets } from "../src/sync_secrets.ts";
import { sample_app_options } from "./app/sample_app.ts";

// ── The app ──────────────────────────────────────────────────────────────────

// A secret setting in X-App's sensitive Secrets scope settings, hosts whose deploy key is a secret in the sensitive scope deploy, and agents each about one device holding its token.
const hosts = define_feature({
  id: "hosts",
  migrations: ["CREATE TABLE hosts (id TEXT PRIMARY KEY, name TEXT NOT NULL, deploy_key TEXT); CREATE TABLE agents (id TEXT PRIMARY KEY, device TEXT NOT NULL, token TEXT)"],
  tables: [{ name: "hosts", key_columns: ["id"], secret_columns: { deploy_key: "deploy" } }, { name: "agents", key_columns: ["id"], device_column: "device", secret_columns: { token: "deploy" } }],
  methods: {},
  api: {},
  settings: { "notes.api_key": { secret: true } },
});

const app = define_app({ ...sample_app_options, features: [hosts], permission_scopes: { secrets: { deploy: { sensitive: true, label: "Deploy keys" } } } });

const key_setting = "notes.api_key";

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

// Delivers each call to the device answering at the address's origin, keeping each answer with who called whom.
class Network {
  devices = new Map<string, SyncPeer>();
  answers: { caller: string; callee: string; body: Uint8Array }[] = [];
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const device = this.devices.get(url.origin);
    if (!device) throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    if (url.pathname.endsWith("/sync/peer/hello")) return new Response(JSON.stringify(device.hello()), { status: 200 });
    const headers = init?.headers as Record<string, string>;
    const reply = await device.answer({ device: headers[peer_device_header]!, key: headers[peer_key_header], body: new Uint8Array(init!.body as Uint8Array) });
    if (reply.body instanceof Uint8Array) this.answers.push({ caller: headers[peer_device_header]!, callee: device.device, body: reply.body });
    return new Response(reply.body as BodyInit, { status: reply.status });
  };
}

interface Device {
  id: string;
  peer: SyncPeer;
  database: SqlDatabase;
  storage: PeerStorage;
  // Every change this device took in through ordinary sync.
  ordinary: SyncChange[];
  // How often a first-heard takes_secrets made this device send a peer everything again.
  resends: { count: number };
}

function device(network: Network, name: string): Device {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  app.open_store(database);
  const ordinary: SyncChange[] = [];
  const resends = { count: 0 };
  const engine = {
    ...app.sync_engine,
    apply_changes: (...args: Parameters<typeof app.sync_engine.apply_changes>) => (ordinary.push(...args[1]), app.sync_engine.apply_changes(...args)),
    heard_takes_secrets: (...args: Parameters<typeof app.sync_engine.heard_takes_secrets>) => {
      const resent = app.sync_engine.heard_takes_secrets(...args);
      if (resent) resends.count += 1;
      return resent;
    },
  };
  const address = `https://${name.toLowerCase()}.lan:3920/`;
  const storage = memory_storage();
  const peer = create_sync_peer({ app: app.id, engine, database: () => database, storage, device_name: name, addresses: () => [address], fetch: network.fetch, retry_after_failure_ms: 0 });
  network.devices.set(new URL(address).origin, peer);
  return { id: peer.device, peer, database, storage, ordinary, resends };
}

async function paired(first: Device, second: Device): Promise<void> {
  await second.peer.pair_device(first.peer.create_pairing_code().code);
}

const set = (each: Device, key: string, value: unknown) => app.settings_store.methods.set_setting(each.database, key, value);
const stored = (each: Device, key: string) => app.settings_store.value_of(each.database, key);
const secret_of = (each: Device) => each.storage.read_identity()!.secret_key;
const public_of = (each: Device) => each.storage.read_identity()!.public_key;
const refused_tables = (each: Device) => app.sync_engine.read_refusals(each.database).latest.map((refusal) => refusal.table);

// An exchange as the sender would make it, with the changes and sealed secrets given.
async function exchange_as(sender: Device, receiver: Device, extra: { changes?: SyncChange[]; secrets?: string; takes_secrets?: boolean }): Promise<Record<string, unknown>> {
  const state = app.sync_engine.read_state(sender.database);
  const args = { site: state.site, generation: state.generation, cursor: { generation: "", seq: 0 }, changes: extra.changes ?? [], up_to_seq: state.last_seq, replaces: false, peers: [], schema: schema_of(sender.database), ...extra };
  const sealed = seal({ to: receiver.id, at: Date.now(), call: "exchange", args }, undefined, public_of(receiver), secret_of(sender));
  const reply = await receiver.peer.answer({ device: sender.id, body: sealed.body });
  const opened = open_sealed(reply.body as Uint8Array, public_of(receiver), secret_of(sender))!.json as { result?: Record<string, unknown>; error?: string };
  if (opened.error) throw new Error(opened.error);
  return opened.result!;
}

// A desktop holding the secret setting, and a laptop that trusts it and is given Secrets at Use.
async function desktop_and_laptop(network: Network): Promise<{ desktop: Device; laptop: Device }> {
  const desktop = device(network, "Desktop");
  const laptop = device(network, "Laptop");
  await paired(desktop, laptop);
  set_holder_template(laptop.database, desktop.id, "full_access");
  set_holder_grant(desktop.database, laptop.id, { domain: "secrets", scope: "settings", level: "use" });
  set(desktop, key_setting, "the garden key");
  return { desktop, laptop };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("secrets between devices", () => {
  it("never sends a secret as an ordinary cell, even to a peer given the settings", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    set_holder_template(phone.database, desktop.id, "full_access");
    set_holder_grant(desktop.database, phone.id, { domain: "data", scope: "settings", level: "use" });
    set(desktop, "currency", "EUR");
    set(desktop, key_setting, "the garden key");
    await phone.peer.sync_now();

    expect(stored(phone, "currency")).toBe("EUR");
    expect(stored(phone, key_setting)).toBeUndefined();
    expect(phone.ordinary.filter((change) => change.key === key_setting)).toEqual([]);
  });

  it("sends a peer given Secrets at Use the secret sealed, which a device relaying the rest can neither read nor forge", async () => {
    const network = new Network();
    const { desktop, laptop } = await desktop_and_laptop(network);
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    await paired(laptop, phone);
    // The phone carries every row between the two, but is given no Secrets on either.
    for (const [giver, taker] of [[desktop, phone], [laptop, phone], [phone, desktop], [phone, laptop]] as const) {
      set_holder_template(giver.database, taker.id, "full_access");
      set_holder_grant(giver.database, taker.id, { domain: "secrets", level: "none" });
    }
    await phone.peer.sync_now();
    await laptop.peer.sync_now();

    expect(stored(laptop, key_setting)).toBe("the garden key");
    expect(laptop.ordinary.filter((change) => change.key === key_setting)).toEqual([]);
    expect(stored(phone, key_setting)).toBeUndefined();

    // What the desktop sealed to the laptop does not open for the phone.
    const sealed = network.answers
      .filter((answer) => answer.caller === laptop.id && answer.callee === desktop.id)
      .map((answer) => (open_sealed(answer.body, public_of(desktop), secret_of(laptop))?.json as { result?: { secrets?: string } } | undefined)?.result?.secrets)
      .find((secrets) => secrets !== undefined)!;
    expect(sealed).not.toContain("garden");
    expect(open_secrets(sealed, { me: phone.id, secret_key: secret_of(phone), other: desktop.id, other_key: public_of(desktop) })).toBeNull();

    // Passed on by the phone, it does not open as the phone's, and one the phone seals itself it may not set.
    await exchange_as(phone, laptop, { secrets: sealed });
    expect(refused_tables(laptop)).toContain("secrets");
    const forged: SyncChange[] = [{ table: "settings", key: key_setting, column: "value", value: JSON.stringify("forged"), ts: Date.now() + 60_000, site: "phone" }];
    await exchange_as(phone, laptop, { secrets: seal_secrets(forged, { me: phone.id, secret_key: secret_of(phone), other: laptop.id, other_key: public_of(laptop) }) });
    expect(refused_tables(laptop)[0]).toBe("settings");
    expect(stored(laptop, key_setting)).toBe("the garden key");
  });

  it("refuses a secret from a peer this device does not let set it, keeping its own", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const laptop = device(network, "Laptop");
    await paired(desktop, laptop);
    set_holder_grant(desktop.database, laptop.id, { domain: "secrets", scope: "settings", level: "use" });
    // The laptop lets the desktop have its secret settings, not set them.
    set_holder_grant(laptop.database, desktop.id, { domain: "secrets", scope: "settings", level: "use" });
    set(laptop, key_setting, "mine");
    await new Promise((resolve) => setTimeout(resolve, 5));
    set(desktop, key_setting, "theirs");
    await laptop.peer.sync_now();

    expect(stored(laptop, key_setting)).toBe("mine");
    expect(refused_tables(laptop)).toContain("settings");
  });

  it("stops sending a peer secrets once its access is lowered, leaving what it already has", async () => {
    const network = new Network();
    const { desktop, laptop } = await desktop_and_laptop(network);
    await laptop.peer.sync_now();
    expect(stored(laptop, key_setting)).toBe("the garden key");

    set_holder_template(desktop.database, laptop.id, "standard");
    set(desktop, key_setting, "the new key");
    await laptop.peer.sync_now();
    await desktop.peer.sync_now();
    expect(stored(laptop, key_setting)).toBe("the garden key");
  });

  it("refuses a secret that comes as an ordinary cell, as from a device older than secrets, even from Full access", async () => {
    const network = new Network();
    const { desktop, laptop } = await desktop_and_laptop(network);
    await laptop.peer.sync_now();

    const old_style: SyncChange[] = [{ table: "settings", key: key_setting, column: "value", value: JSON.stringify("from an old release"), ts: Date.now() + 60_000, site: "old" }];
    await exchange_as(desktop, laptop, { changes: old_style });
    expect(stored(laptop, key_setting)).toBe("the garden key");
    expect(refused_tables(laptop)[0]).toBe("settings");
  });

  it("sends a device that does not say it takes secrets none, and the ones it missed once it does", async () => {
    const network = new Network();
    const { desktop, laptop } = await desktop_and_laptop(network);
    await laptop.peer.sync_now();
    set(desktop, key_setting, "changed while the laptop was older");

    const older = await exchange_as(laptop, desktop, { takes_secrets: undefined });
    expect(older.secrets).toBeUndefined();
    expect(older.changes).not.toContainEqual(expect.objectContaining({ key: key_setting }));

    // As if the laptop took everything else while older: its cursor is current, and neither side knows the other takes secrets.
    laptop.database.prepare("UPDATE sync_peers SET received_seq = ? WHERE device = ?").run(app.sync_engine.read_state(desktop.database).last_seq, desktop.id);
    desktop.database.prepare("UPDATE sync_peers SET takes_secrets = 0 WHERE device = ?").run(laptop.id);
    laptop.database.prepare("UPDATE sync_peers SET takes_secrets = 0 WHERE device = ?").run(desktop.id);
    await laptop.peer.sync_now();
    expect(stored(laptop, key_setting)).toBe("changed while the laptop was older");
  });

  it("resends everything once to a peer first heard to take secrets, then nothing, between two devices that call each other", async () => {
    const network = new Network();
    const { desktop, laptop } = await desktop_and_laptop(network);
    for (let round = 0; round < 2; round += 1) for (const each of [desktop, laptop]) await each.peer.sync_now();
    // As if both were older than secrets until now: neither knows the other takes them.
    desktop.database.prepare("UPDATE sync_peers SET takes_secrets = 0 WHERE device = ?").run(laptop.id);
    laptop.database.prepare("UPDATE sync_peers SET takes_secrets = 0 WHERE device = ?").run(desktop.id);
    desktop.resends.count = 0;
    laptop.resends.count = 0;
    for (let round = 0; round < 3; round += 1) for (const each of [desktop, laptop]) await each.peer.sync_now();
    expect([desktop.resends.count, laptop.resends.count]).toEqual([1, 1]);

    const rounds: number[] = [];
    for (let round = 0; round < 4; round += 1) {
      const before = desktop.ordinary.length + laptop.ordinary.length;
      for (const each of [desktop, laptop]) await each.peer.sync_now();
      rounds.push(desktop.ordinary.length + laptop.ordinary.length - before);
    }
    expect(rounds).toEqual([0, 0, 0, 0]);
    expect(stored(laptop, key_setting)).toBe("the garden key");
  });

  it("sends a secret column in a sensitive scope only to a peer given that scope by name, the row going as usual", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const laptop = device(network, "Laptop");
    const phone = device(network, "Phone");
    await paired(desktop, laptop);
    await paired(desktop, phone);
    for (const taker of [laptop, phone]) set_holder_template(taker.database, desktop.id, "full_access");
    set_holder_grant(desktop.database, laptop.id, { domain: "secrets", scope: "deploy", level: "use" });
    set_holder_grant(desktop.database, phone.id, { domain: "secrets", level: "use" });
    desktop.database.prepare("INSERT INTO hosts (id, name, deploy_key) VALUES ('h1', 'Web', 'ssh-ed25519 AAAA')").run();
    await laptop.peer.sync_now();
    await phone.peer.sync_now();

    expect(laptop.database.prepare("SELECT name, deploy_key FROM hosts").get()).toEqual({ name: "Web", deploy_key: "ssh-ed25519 AAAA" });
    expect(phone.database.prepare("SELECT name, deploy_key FROM hosts").get()).toEqual({ name: "Web", deploy_key: null });
    expect([...laptop.ordinary, ...phone.ordinary].filter((change) => change.column === "deploy_key")).toEqual([]);
  });

  it("sends an Execute only peer no secret setting, and a Full access one every one", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const host = device(network, "Host");
    const laptop = device(network, "Laptop");
    await paired(desktop, host);
    await paired(desktop, laptop);
    for (const taker of [host, laptop]) set_holder_template(taker.database, desktop.id, "full_access");
    set_holder_template(desktop.database, host.id, "execute_only");
    set_holder_template(desktop.database, laptop.id, "full_access");
    set(desktop, key_setting, "the garden key");
    await host.peer.sync_now();
    await laptop.peer.sync_now();

    expect(stored(host, key_setting)).toBeUndefined();
    expect(stored(laptop, key_setting)).toBe("the garden key");
  });

  it("sends a peer with Secrets own the secret column of the row about itself, not of a row about another device", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const host = device(network, "Host");
    await paired(desktop, host);
    set_holder_template(host.database, desktop.id, "full_access");
    // Execute only, with the ordinary rows too, so both agents reach the host and only the token tells them apart.
    set_holder_template(desktop.database, host.id, "execute_only");
    set_holder_grant(desktop.database, host.id, { domain: "data", level: "use" });
    desktop.database.prepare("INSERT INTO agents (id, device, token) VALUES ('mine', ?, 'my token'), ('other', 'ELSEWHERE', 'their token')").run(host.id);
    await host.peer.sync_now();

    expect(host.database.prepare("SELECT id, token FROM agents ORDER BY id").all().map((row) => ({ ...(row as Record<string, unknown>) }))).toEqual([{ id: "mine", token: "my token" }, { id: "other", token: null }]);
  });

  it("leaves no secret cell behind when a row with a secret column is withdrawn", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const host = device(network, "Host");
    await paired(desktop, host);
    set_holder_template(host.database, desktop.id, "full_access");
    set_holder_template(desktop.database, host.id, "execute_only");
    desktop.database.prepare("INSERT INTO agents (id, device, token) VALUES ('mine', ?, 'my token')").run(host.id);
    await host.peer.sync_now();
    expect(host.database.prepare("SELECT token FROM agents WHERE id = 'mine'").get()).toEqual({ token: "my token" });

    // The row is now about another device, so it leaves the host's view and is withdrawn there.
    desktop.database.prepare("UPDATE agents SET device = 'ELSEWHERE' WHERE id = 'mine'").run();
    for (let round = 0; round < 3; round += 1) await host.peer.sync_now();
    expect(host.database.prepare("SELECT 1 FROM agents").get()).toBeUndefined();
    expect(host.database.prepare("SELECT column_name FROM sync_cells WHERE table_name = 'agents'").all()).toEqual([]);
    expect(desktop.database.prepare("SELECT token FROM agents WHERE id = 'mine'").get()).toEqual({ token: "my token" });
  });

  it("never withdraws a secret setting, which only its sealed sends carry", async () => {
    const network = new Network();
    const { desktop, laptop } = await desktop_and_laptop(network);
    // Full access at first, so the desktop keeps no record of what it sent, then Standard with the secret settings given apart.
    set_holder_template(desktop.database, laptop.id, "full_access");
    await laptop.peer.sync_now();
    expect(stored(laptop, key_setting)).toBe("the garden key");
    set_holder_template(desktop.database, laptop.id, "standard");
    set_holder_grant(desktop.database, laptop.id, { domain: "secrets", scope: "settings", level: "use" });
    for (let round = 0; round < 3; round += 1) await laptop.peer.sync_now();
    expect(stored(laptop, key_setting)).toBe("the garden key");
  });

  it("carries secrets in a resend asked for again after a withdrawal, without a second first-heard resend", async () => {
    const network = new Network();
    const { desktop, laptop } = await desktop_and_laptop(network);
    for (let round = 0; round < 2; round += 1) for (const each of [laptop, desktop]) await each.peer.sync_now();
    const first = desktop.resends.count + laptop.resends.count;

    // The laptop loses its copy without a trace, then asks the desktop for everything again, as after applying a withdrawal.
    laptop.database.exec("UPDATE sync_state SET is_applying = 1");
    laptop.database.prepare("DELETE FROM settings WHERE key = ?").run(key_setting);
    laptop.database.prepare("DELETE FROM sync_cells WHERE table_name = 'settings' AND row_key = ?").run(key_setting);
    laptop.database.exec("UPDATE sync_state SET is_applying = 0");
    app.sync_engine.ask_peers_again(laptop.database, "nobody");
    await desktop.peer.sync_now();
    await laptop.peer.sync_now();

    expect(stored(laptop, key_setting)).toBe("the garden key");
    expect(desktop.resends.count + laptop.resends.count).toBe(first);
  });

  it("refuses at start a secret in a Secrets scope no one declared, or in own, which only a device column gives", () => {
    const own = define_feature({ id: "own", migrations: [], tables: [], methods: {}, api: {}, settings: { token: { secret: true, secret_scope: "own" } } });
    expect(() => define_app({ ...sample_app_options, features: [own] })).toThrow(/secrets scope own/);
    const loose = define_feature({ id: "loose", migrations: [], tables: [], methods: {}, api: {}, settings: { token: { secret: true, secret_scope: "vault" } } });
    expect(() => define_app({ ...sample_app_options, features: [loose] })).toThrow(/secrets scope vault/);
  });
});
