// Requests one device makes of another: real engines and peers of a small app, linked over an in-memory network.

import { DatabaseSync } from "node:sqlite";

import { describe, expect, it, vi } from "vitest";

import { define_app } from "../src/app/define.ts";
import { DeviceRequestError, no_services, services_ask_device } from "../src/app/services.ts";
import { read_command_runs, results_table } from "../src/command_requests.ts";
import { forget_holder, set_holder_grant, set_holder_template } from "../src/permission_store.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { mark_peer_for_resend } from "../src/sync_engine.ts";
import { create_sync_peer, type SyncPeer } from "../src/sync_peer.ts";
import { peer_device_header, peer_key_header, type PeerIdentity, type PeerRecord, type PeerStorage, type RequestView, type SavedServer } from "../src/sync_protocol.ts";
import { from_base64, open_sealed, seal, to_base64 } from "../src/sync_seal.ts";
import { sample_app_options } from "./app/sample_app.ts";

// ── The app ──────────────────────────────────────────────────────────────────

// Each run of count, with what it was given and who asked.
const counted: { device: string; args: unknown; from: string; from_name: string | undefined }[] = [];

const app = define_app({
  ...sample_app_options,
  permission_scopes: { commands: { power: { sensitive: true, label: "Suspend and shut down", wait: "10m" } } },
  commands: {
    count: { handler: (args, context) => (counted.push({ device: context.device_name, args, from: context.from, from_name: context.from_name }), { got: args }) },
    power: { scope: "power", handler: () => "suspended" },
    broken: { handler: () => { throw new Error("The disk is full."); } },
  },
});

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

// Delivers each call to the device answering at the address's origin, but not between two devices cut apart.
class Network {
  devices = new Map<string, SyncPeer>();
  cut = new Set<string>();
  down = new Set<string>();
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const device = this.devices.get(url.origin);
    const headers = init?.headers as Record<string, string> | undefined;
    const caller = headers?.[peer_device_header] ?? "";
    if (!device || this.down.has(device.device) || this.cut.has(`${caller}|${device.device}`)) throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    if (url.pathname.endsWith("/sync/peer/hello")) return new Response(JSON.stringify(device.hello()), { status: 200 });
    const reply = await device.answer({ device: caller, key: headers![peer_key_header], body: new Uint8Array(init!.body as Uint8Array) });
    return new Response(reply.body as BodyInit, { status: reply.status });
  };
  separate(first: Device, second: Device): void {
    this.cut.add(`${first.id}|${second.id}`).add(`${second.id}|${first.id}`);
  }
}

interface Device {
  id: string;
  peer: SyncPeer;
  database: SqlDatabase;
  storage: PeerStorage;
}

function device(network: Network, name: string): Device {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  app.open_store(database);
  const address = `https://${name.toLowerCase()}.lan:3920/`;
  const storage = memory_storage();
  const peer = create_sync_peer({ app: app.id, engine: app.sync_engine, database: () => database, storage, device_name: name, addresses: () => [address], fetch: network.fetch, retry_after_failure_ms: 0, commands: app.sync_commands({ database: () => database, services: () => no_services }) });
  network.devices.set(new URL(address).origin, peer);
  return { id: peer.device, peer, database, storage };
}

async function paired(first: Device, second: Device): Promise<void> {
  await second.peer.pair_device(first.peer.create_pairing_code().code);
}

// Syncs every device and runs what reached it, a few rounds, so a request and its answer go the whole way.
async function settle(...devices: Device[]): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    for (const each of devices) await each.peer.sync_now();
    await Promise.all(devices.map((each) => each.peer.run_requests()));
  }
}

const state_of = (asker: Device, view: RequestView) => asker.peer.get_request(view.id);
const secret_of = (each: Device) => each.storage.read_identity()!.secret_key;
const public_of = (each: Device) => each.storage.read_identity()!.public_key;

// ── Tests ────────────────────────────────────────────────────────────────────

describe("asking another device", () => {
  it("pings a linked device and gets its name back, sent at once", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);

    const asked = phone.peer.ask_device(desktop.id, "ping");
    expect(asked).toMatchObject({ state: "waiting", command: "ping", scope: "ping", from_device: phone.id, to_device: desktop.id });
    expect(asked.expires_at - asked.asked_at).toBe(15_000);
    // No sync is started here: asking sends the request, and the answer comes back as soon as it is written.
    await vi.waitFor(() => expect(state_of(phone, asked)).toMatchObject({ state: "done", result: { name: "Desktop" } }));
    expect(read_command_runs(desktop.database)).toEqual([expect.objectContaining({ request: asked.id, from_device: phone.id, command: "ping", state: "done" })]);
  });

  it("goes through a device in between that can read neither the arguments nor the result, and takes no result it forged", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    await paired(desktop, phone);
    await paired(desktop, laptop);
    network.separate(phone, laptop);
    await settle(phone, desktop, laptop);
    // The laptop met the phone through the desktop, so it gives it nothing until told.
    set_holder_template(laptop.database, phone.id, "standard");

    const asked = phone.peer.ask_device(laptop.id, "count", { secret: "the garden key" });
    await desktop.peer.sync_now();
    const relayed = desktop.database.prepare("SELECT sealed FROM command_requests WHERE id = ?").get(asked.id) as { sealed: string };
    expect(relayed.sealed).not.toContain("garden");
    expect(open_sealed(from_base64(relayed.sealed), public_of(phone), secret_of(desktop))).toBeNull();
    expect(open_sealed(from_base64(relayed.sealed), public_of(laptop), secret_of(desktop))).toBeNull();

    // The desktop writes a result of its own, sealed by itself, then one claiming to be the laptop's.
    const forged = to_base64(seal({ kind: "result", id: asked.id, from: laptop.id, state: "done", result: { got: "forged" } }, undefined, public_of(phone), secret_of(desktop)).body);
    desktop.database.prepare(`INSERT INTO ${results_table} (id, device, state, at, sealed) VALUES (?, ?, 'done', ?, ?)`).run(asked.id, laptop.id, Date.now(), forged);
    await phone.peer.sync_now();
    expect(state_of(phone, asked)?.state).toBe("waiting");
    expect(phone.database.prepare(`SELECT 1 FROM ${results_table}`).get()).toBeUndefined();
    expect(app.sync_engine.read_refusals(phone.database).latest.map((each) => each.table)).toContain(results_table);

    // The laptop's own answer replaces the forged row on the desktop, and the phone takes it.
    desktop.database.prepare(`DELETE FROM ${results_table} WHERE id = ?`).run(asked.id);
    await settle(phone, desktop, laptop);
    expect(state_of(phone, asked)).toMatchObject({ state: "done", result: { got: { secret: "the garden key" } } });
    const answer = desktop.database.prepare(`SELECT sealed FROM ${results_table} WHERE id = ?`).get(asked.id) as { sealed: string };
    expect(answer.sealed).not.toContain("garden");
    expect(desktop.peer.get_request(asked.id)).toMatchObject({ state: "done" });
    expect(desktop.peer.get_request(asked.id)).not.toHaveProperty("result");
    expect(counted.filter((run) => run.device === "Laptop" && run.from === phone.id)).toHaveLength(1);
    // The handler is told the asker's name from the laptop's own list of devices.
    expect(counted.find((run) => run.device === "Laptop" && run.from === phone.id)?.from_name).toBe("Phone");
  });

  it("refuses a View only asker, and one with No access, running nothing", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const tablet = device(network, "Tablet");
    await paired(desktop, phone);
    await paired(desktop, tablet);
    set_holder_template(desktop.database, phone.id, "view_only");
    forget_holder(desktop.database, tablet.id);
    const before = counted.length;

    const viewed = phone.peer.ask_device(desktop.id, "count", 1);
    const unlisted = tablet.peer.ask_device(desktop.id, "count", 2);
    await settle(phone, tablet, desktop);

    expect(state_of(phone, viewed)).toMatchObject({ state: "refused", reason: "Not allowed on this device." });
    expect(state_of(tablet, unlisted)?.state).toBe("waiting");
    expect(desktop.database.prepare("SELECT id FROM command_requests").all().map((row) => (row as { id: string }).id)).toEqual([viewed.id]);
    expect(app.sync_engine.read_refusals(desktop.database).latest.map((each) => [each.sender, each.table])).toContainEqual([tablet.id, "command_requests"]);
    expect(counted.length).toBe(before);
  });

  it("runs a sensitive command only for a grant that names its scope, and Full access", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const laptop = device(network, "Laptop");
    await paired(desktop, phone);
    await paired(desktop, laptop);
    set_holder_template(desktop.database, laptop.id, "full_access");

    const standard = phone.peer.ask_device(desktop.id, "power");
    const full = laptop.peer.ask_device(desktop.id, "power");
    await settle(phone, laptop, desktop);
    expect(state_of(phone, standard)?.state).toBe("refused");
    expect(state_of(laptop, full)).toMatchObject({ state: "done", result: "suspended" });

    set_holder_grant(desktop.database, phone.id, { domain: "commands", scope: "power", level: "use" });
    const named = phone.peer.ask_device(desktop.id, "power");
    set_holder_template(desktop.database, laptop.id, "standard");
    set_holder_grant(desktop.database, laptop.id, { domain: "commands", scope: "power", level: "use", confirm: true });
    const confirming = laptop.peer.ask_device(desktop.id, "power");
    await settle(phone, laptop, desktop);
    expect(state_of(phone, named)).toMatchObject({ state: "done", result: "suspended" });
    expect(state_of(laptop, confirming)).toMatchObject({ state: "refused", reason: "needs confirming here" });
  });

  it("does not run a request that ran out before it arrived, which the asker sees as ran out", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    network.down.add(desktop.id);
    const before = counted.length;
    const asked = phone.peer.ask_device(desktop.id, "count", 3, "1s");
    expect(asked.expires_at - asked.asked_at).toBe(1000);
    await new Promise((done) => setTimeout(done, 1100));
    expect(state_of(phone, asked)?.state).toBe("ran_out");

    network.down.delete(desktop.id);
    await settle(phone, desktop);
    expect(counted.length).toBe(before);
    expect(read_command_runs(desktop.database)).toEqual([expect.objectContaining({ request: asked.id, state: "ran_out" })]);
    expect(state_of(phone, asked)?.state).toBe("ran_out");
  });

  it("runs a request once, though it arrives again or its result is lost", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    const before = counted.length;
    const asked = phone.peer.ask_device(desktop.id, "count", 4);
    await settle(phone, desktop);
    expect(counted.length).toBe(before + 1);

    mark_peer_for_resend(desktop.database, phone.id);
    mark_peer_for_resend(phone.database, desktop.id);
    desktop.database.prepare(`DELETE FROM ${results_table} WHERE id = ?`).run(asked.id);
    await settle(phone, desktop);
    expect(counted.length).toBe(before + 1);
  });

  it("waits as long as the scope says, or two minutes, and shorter only when the asker says", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    const wait = (view: RequestView) => view.expires_at - view.asked_at;
    expect(wait(phone.peer.ask_device(desktop.id, "count"))).toBe(120_000);
    expect(wait(phone.peer.ask_device(desktop.id, "count", null, "30s"))).toBe(30_000);
    expect(wait(phone.peer.ask_device(desktop.id, "power", null, "1h"))).toBe(600_000);
    expect(wait(phone.peer.ask_device(desktop.id, "ping", null, "5s"))).toBe(5000);
    expect(() => phone.peer.ask_device(desktop.id, "fly")).toThrow("There is no command fly.");
  });

  it("reports a handler that failed, with its reason", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    const asked = phone.peer.ask_device(desktop.id, "broken");
    await settle(phone, desktop);
    expect(state_of(phone, asked)).toMatchObject({ state: "failed", reason: "The disk is full." });
  });
});

describe("an app's services asking another device", () => {
  it("writes the same request the page does and resolves with the result the device sent back", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    const ask = services_ask_device(phone.peer);

    await expect(ask(desktop.id, "count", { note: "dismissed" })).resolves.toEqual({ got: { note: "dismissed" } });
    expect(counted.filter((run) => run.device === "Desktop" && run.from === phone.id).map((run) => run.args)).toEqual([{ note: "dismissed" }]);
    expect(read_command_runs(desktop.database)).toEqual([expect.objectContaining({ from_device: phone.id, command: "count", state: "done" })]);
  });

  it("rejects with the refusal's reason when the asking device has no grant, running nothing", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    set_holder_template(desktop.database, phone.id, "view_only");
    const before = counted.length;

    const asked = services_ask_device(phone.peer)(desktop.id, "count", 5);
    await settle(phone, desktop);
    const error = await asked.then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(DeviceRequestError);
    expect(error).toMatchObject({ state: "refused", message: "Not allowed on this device." });
    expect(counted.length).toBe(before);
  });

  it("rejects when the wait runs out, and for a device or command it does not know", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    await paired(desktop, phone);
    network.down.add(desktop.id);
    const ask = services_ask_device(phone.peer);

    await expect(ask(desktop.id, "count", 6, { wait: "1s" })).rejects.toMatchObject({ name: "DeviceRequestError", state: "ran_out", message: "No answer came before the request ran out." });
    await expect(ask("NOTADEVICE", "count")).rejects.toThrow("is not one of this device's devices");
    await expect(ask(desktop.id, "fly")).rejects.toThrow("There is no command fly.");
    await expect(ask(desktop.id, "echo")).rejects.toThrow("echo is a stream; open it with open_stream.");
  });
});

describe("declaring commands", () => {
  it("refuses at start a command in a scope no one declared, or with a name a grant could not carry", () => {
    expect(() => define_app({ ...sample_app_options, commands: { lock: { scope: "lock", handler: () => null } } })).toThrow("names the commands scope lock");
    expect(() => define_app({ ...sample_app_options, commands: { Lock: { handler: () => null } } })).toThrow("needs a name of lower case letters");
    expect(() => define_app({ ...sample_app_options, commands: { ping: { handler: () => null } } })).toThrow("offers the command ping twice");
    expect(Object.keys(define_app(sample_app_options).commands)).toEqual(["ping", "echo"]);
    expect(() => define_app({ ...sample_app_options, commands: { lock: {} as never } })).toThrow("needs a handler, or a stream instead of one");
    expect(() => define_app({ ...sample_app_options, commands: { lock: { handler: () => null, stream: () => null } as never } })).toThrow("needs a handler, or a stream instead of one");
  });
});
