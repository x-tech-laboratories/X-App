// A host without a page: the devices its configuration names link with it without codes, others are refused, and the
// section's access, removals and follows are applied at start and on each reread.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { keep_declared_sync, read_declared_record } from "../src/app/server.ts";
import { followed_devices, read_holder, set_holder_template } from "../src/permission_store.ts";
import { template_grants } from "../src/permissions.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { apply_declared_sync, read_declared_sync, read_device_id, type DeclaredSync } from "../src/sync_declared.ts";
import { create_sync_peer, type SyncPeer, type SyncPeerOptions } from "../src/sync_peer.ts";
import { one_time_key } from "../src/sync_link.ts";
import { create_identity, open_sealed, seal } from "../src/sync_seal.ts";
import { format_device_id, peer_device_header, peer_key_header, type LinkEntry, type PeerAnswerBody, type PeerCallBody, type PeerIdentity, type PeerRecord, type PeerStorage } from "../src/sync_protocol.ts";
import { sample_app } from "./app/sample_app.ts";

// ── Devices ──────────────────────────────────────────────────────────────────

function memory_storage(): PeerStorage {
  let identity: PeerIdentity | null = null;
  let peers: PeerRecord[] = [];
  return {
    read_identity: () => identity,
    write_identity: (written) => void (identity = written),
    read_peers: () => peers,
    write_peers: (written) => void (peers = written),
    back_up_before_replace: vi.fn(),
  };
}

// Delivers each call to the device answering at the address's origin.
class Network {
  devices = new Map<string, SyncPeer>();
  // Changes a device's sealed answer on the way back, as a member passing on a forged answer could.
  tamper: ((reply: Uint8Array, request: { device: string; key?: string; body: Uint8Array }) => Uint8Array) | null = null;
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const device = this.devices.get(url.origin);
    if (!device) throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
    if (url.pathname.endsWith("/sync/peer/hello")) return new Response(JSON.stringify(device.hello()), { status: 200 });
    const headers = init?.headers as Record<string, string>;
    const request = { device: headers[peer_device_header]!, key: headers[peer_key_header], body: new Uint8Array(init!.body as Uint8Array) };
    const reply = await device.answer(request);
    const body = this.tamper && reply.status === 200 ? this.tamper(reply.body as Uint8Array, request) : reply.body;
    return new Response(body as BodyInit, { status: reply.status });
  };
}

interface Device {
  peer: SyncPeer;
  database: SqlDatabase;
  id: string;
  address: string;
  storage: PeerStorage;
}

function device(network: Network, name: string, extra: Partial<SyncPeerOptions> = {}): Device {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  sample_app.open_store(database);
  const address = `https://${name.toLowerCase()}.lan:3920/`;
  const storage = memory_storage();
  const peer = create_sync_peer({ app: sample_app.id, engine: sample_app.sync_engine, database: () => database, storage, device_name: name, addresses: () => [address], fetch: network.fetch, retry_after_failure_ms: 0, link_poll_ms: 5, ...extra });
  network.devices.set(new URL(address).origin, peer);
  peer.get_status();
  return { peer, database, id: peer.device, address, storage };
}

// A host whose configuration's sync section is the one given, which a test may change.
function host(network: Network, section: () => unknown): Device & { declared: () => DeclaredSync | null } {
  const declared = () => read_declared_sync(section());
  return { ...device(network, "Host", { device_kind: "always_on", declared }), declared };
}

async function settle(...devices: Device[]): Promise<void> {
  for (let round = 0; round < 3; round++) {
    for (const each of devices) await each.peer.sync_now();
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

const names = (each: Device) => each.peer.get_status().peers.map((peer) => peer.name).sort();

// ── Reading the section ──────────────────────────────────────────────────────

describe("the sync section of a host's configuration", () => {
  const id = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

  it("reads access names, grants in the written form and ids written in groups, and the devices followed", () => {
    const errors: string[] = [];
    const read = read_declared_sync({
      devices: { [format_device_id(id)]: "full_access", ["B".repeat(32)]: ["commands.ping:use", "data:view"], ["C".repeat(32)]: "no_access", ["D".repeat(32)]: "trusted" },
      follow: [id.toLowerCase()],
    }, { error: (message) => errors.push(message) });
    expect(errors).toEqual([]);
    expect(read!.devices.get(id)).toEqual(template_grants("full_access"));
    expect(read!.devices.get("B".repeat(32))).toEqual([{ domain: "commands", scope: "ping", level: "use" }, { domain: "data", level: "view" }]);
    expect(read!.devices.get("C".repeat(32))).toEqual([]);
    expect(read!.devices.get("D".repeat(32))).toEqual(template_grants("full_access"));
    expect(read!.follow).toEqual([id]);
  });

  it("is null without a section, skips what is not a device id, and leaves a device whose access is wrong as it is", () => {
    expect(read_declared_sync(undefined)).toBeNull();
    const errors: string[] = [];
    const read = read_declared_sync({ devices: { laptop: "standard", [id]: "everything" }, follow: ["nope"] }, { error: (message) => errors.push(message) });
    expect(read).toEqual({ devices: new Map(), unreadable: [id], follow: [] });
    expect(errors).toHaveLength(3);
    expect(read_device_id("abcdefgh-ijklmnop qrstuvwx-yz234567")).toBe(id);
    expect(read_device_id("too short")).toBeNull();
  });
});

// ── Linking ──────────────────────────────────────────────────────────────────

describe("linking with a host that takes its devices from its configuration", () => {
  it("links back from the managing device's invite with no code to compare on it, the host listed there as Execute only", async () => {
    const network = new Network();
    const laptop = device(network, "Laptop");
    const tablet = device(network, "Tablet");
    await tablet.peer.pair_device(laptop.peer.create_pairing_code().code);
    const server = host(network, () => ({ devices: { [laptop.id]: "full_access" }, follow: [laptop.id] }));

    await laptop.peer.invite_device(server.address);
    // The host asked back on its own, so the laptop has its request, which says the host takes it from its configuration.
    const request = await vi.waitFor(() => {
      const found = laptop.peer.get_status().links!.find((link) => link.device === server.id);
      expect(found).toBeDefined();
      return found!;
    });
    expect(request).toMatchObject({ role: "linked", name: "Host", state: "waiting", configured: true });
    laptop.peer.answer_link(request.id);
    await vi.waitFor(() => expect(laptop.peer.get_status().links![0]).toMatchObject({ state: "comparing", configured: true, code: expect.anything() }));
    // Nobody accepted on the host: it accepted the laptop from its configuration.
    expect(server.peer.get_status().links![0]).toMatchObject({ role: "new", device: laptop.id, state: "accepted" });

    laptop.peer.accept_link(request.id);
    await vi.waitFor(async () => {
      await settle(laptop, tablet);
      expect(names(server)).toEqual(["Laptop", "Tablet"]);
      expect(names(laptop)).toEqual(["Host", "Tablet"]);
    });
    expect(read_holder(laptop.database, server.id)?.template).toBe("execute_only");
    expect(read_holder(server.database, laptop.id)?.template).toBe("full_access");
  });

  it("answers and accepts a link request from a device it names at once, with the access its configuration gives", async () => {
    const network = new Network();
    const server = host(network, () => ({ devices: { [laptop.id]: ["data:view", "devices:view"] } }));
    const laptop = device(network, "Laptop");

    await laptop.peer.start_linking(server.address);
    await vi.waitFor(() => expect(laptop.peer.get_status().links![0]).toMatchObject({ role: "new", device: server.id, state: "comparing", configured: true }));
    laptop.peer.accept_link(laptop.peer.get_status().links![0]!.id);
    await vi.waitFor(() => expect(names(laptop)).toEqual(["Host"]));
    await vi.waitFor(() => expect(names(server)).toEqual(["Laptop"]));
    expect(read_holder(laptop.database, server.id)?.template).toBe("execute_only");
    expect(read_holder(server.database, laptop.id)?.grants).toEqual([{ domain: "data", level: "view" }, { domain: "devices", level: "view" }]);
  });

  it("refuses a link request and an invite from a device it does not name, or names at No access", async () => {
    const network = new Network();
    const stranger = device(network, "Stranger");
    const switched_off = device(network, "Retired");
    const server = host(network, () => ({ devices: { [switched_off.id]: "no_access" } }));
    await expect(stranger.peer.start_linking(server.address)).rejects.toThrow("this device links only with the devices its configuration names");
    await expect(switched_off.peer.start_linking(server.address)).rejects.toThrow("this device links only with the devices its configuration names");
    const tablet = device(network, "Tablet");
    await tablet.peer.pair_device(stranger.peer.create_pairing_code().code);
    await expect(stranger.peer.invite_device(server.address)).rejects.toThrow("this device links only with the devices its configuration names");
    expect(server.peer.get_status().links).toEqual([]);
    expect(server.peer.get_status().invites).toEqual([]);
  });

  it("passes over a link answer whose key is not the one its device id is the hash of", async () => {
    const network = new Network();
    const desktop = device(network, "Desktop");
    const phone = device(network, "Phone");
    const contact = desktop.storage.read_identity()!;
    const stranger = create_identity();
    // An answer claiming an id that sorts first, with a key that id is not the hash of.
    const forged = { by: "A".repeat(32), device_key: stranger.public_key, name: "Forger", one_time: one_time_key().public_key, configured: true };
    network.tamper = (reply, request) => {
      const asked = open_sealed(request.body, request.key ?? phone.storage.read_identity()!.public_key, contact.secret_key)?.json as PeerCallBody | undefined;
      if (asked?.call !== "link_poll") return reply;
      const opened = open_sealed(reply, request.key ?? phone.storage.read_identity()!.public_key, contact.secret_key)!;
      const answer = opened.json as PeerAnswerBody;
      const entry = (answer.result as { entry: LinkEntry | null }).entry;
      if (!entry) return reply;
      const changed = { ...answer, result: { entry: { ...entry, answers: { ...entry.answers, [forged.by]: forged } } } };
      return seal(changed, undefined, request.key ?? phone.storage.read_identity()!.public_key, contact.secret_key).body;
    };
    await phone.peer.start_linking(desktop.address);
    desktop.peer.answer_link(desktop.peer.get_status().links![0]!.id);
    await vi.waitFor(() => expect(phone.peer.get_status().links![0]).toMatchObject({ state: "comparing", code: expect.anything() }));
    expect(phone.peer.get_status().links![0]).toMatchObject({ device: desktop.id, name: "Desktop" });
    expect(phone.peer.get_status().links![0]!.configured).toBeUndefined();
  });

  it("links as before on a device whose configuration has no sync section: the request waits for someone to compare codes", async () => {
    const network = new Network();
    const server = host(network, () => undefined);
    const laptop = device(network, "Laptop");
    await laptop.peer.start_linking(server.address);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.peer.get_status().links).toMatchObject([{ role: "linked", device: laptop.id, state: "waiting", code: null }]);
    expect(server.peer.get_status().links![0]!.configured).toBeUndefined();
    expect(laptop.peer.get_status().links![0]).toMatchObject({ state: "waiting" });
  });
});

// ── Applying the section ─────────────────────────────────────────────────────

describe("applying the section", () => {
  // A host linked with the laptop and the tablet, both named in its section, which the test changes.
  async function linked_host() {
    const network = new Network();
    const laptop = device(network, "Laptop");
    const tablet = device(network, "Tablet");
    let section: { devices: Record<string, unknown>; follow?: string[] } = { devices: {} };
    const server = host(network, () => section);
    section = { devices: { [laptop.id]: "standard", [tablet.id]: "standard" } };
    await tablet.peer.pair_device(server.peer.create_pairing_code().code);
    await laptop.peer.pair_device(server.peer.create_pairing_code().code);
    const removed: string[] = [];
    let record = { devices: [] as string[], follows: [] as string[] };
    const apply = () => (record = apply_declared_sync(server.database, server.declared(), record, (each) => (removed.push(each), void server.peer.remove_device(each))));
    const change = (next: typeof section) => ((section = next), apply());
    return { network, server, laptop, tablet, removed, apply, change, record: () => record };
  }

  it("gives each device named its access at start and again at each reread, over a change made on the page", async () => {
    const { server, laptop, tablet, apply, change } = await linked_host();
    change({ devices: { [laptop.id]: "full_access", [tablet.id]: ["data:view"] } });
    expect(read_holder(server.database, laptop.id)?.template).toBe("full_access");
    expect(read_holder(server.database, tablet.id)?.grants).toEqual([{ domain: "data", level: "view" }]);
    set_holder_template(server.database, laptop.id, "view_only");
    apply();
    expect(read_holder(server.database, laptop.id)?.template).toBe("full_access");
    change({ devices: { [laptop.id]: "view_only", [tablet.id]: ["data:view"] } });
    expect(read_holder(server.database, laptop.id)?.template).toBe("view_only");
  });

  it("removes a device taken out of the file, and leaves one it never named and one whose access cannot be read", async () => {
    const { server, laptop, tablet, removed, change, record } = await linked_host();
    const phone = device(new Network(), "Phone");
    set_holder_template(server.database, phone.id, "standard");
    change({ devices: { [laptop.id]: "standard", [tablet.id]: "standard" } });
    change({ devices: { [laptop.id]: "nonsense" } });
    expect(removed).toEqual([tablet.id]);
    expect(names(server)).toEqual(["Laptop"]);
    expect(read_holder(server.database, tablet.id)).toBeNull();
    expect(read_holder(server.database, laptop.id)?.template).toBe("standard");
    expect(read_holder(server.database, phone.id)?.template).toBe("standard");
    expect(record().devices).toEqual([laptop.id]);
    // Without a section at all, the devices it named before are taken out too.
    change(undefined as never);
    expect(removed).toEqual([tablet.id, laptop.id]);
  });

  it("follows the devices the file names, ends a follow taken out of it, and keeps two devices from following each other", async () => {
    const { server, laptop, tablet, change } = await linked_host();
    change({ devices: { [laptop.id]: "standard", [tablet.id]: "standard" }, follow: [laptop.id] });
    expect(followed_devices(server.database)).toEqual([laptop.id]);
    set_holder_template(laptop.database, server.id, "execute_only");
    set_holder_template(laptop.database, tablet.id, "standard");
    await laptop.peer.sync_now();
    await server.peer.sync_now();
    // The follow is introduce-only: the tablet keeps what the file gives it here, whatever the laptop gives it.
    expect(read_holder(server.database, tablet.id)?.template).toBe("standard");
    change({ devices: { [laptop.id]: "standard", [tablet.id]: "standard" }, follow: [] });
    expect(followed_devices(server.database)).toEqual([]);

    const errors: string[] = [];
    server.database.prepare("UPDATE published_permissions SET follows = ? WHERE device = ?").run(JSON.stringify([server.id]), laptop.id);
    server.database.prepare("INSERT INTO published_permissions (device, holders, follows, updated_at) SELECT ?, '[]', ?, '' WHERE NOT EXISTS (SELECT 1 FROM published_permissions WHERE device = ?)").run(laptop.id, JSON.stringify([server.id]), laptop.id);
    apply_declared_sync(server.database, read_declared_sync({ devices: {}, follow: [laptop.id] }), { devices: [], follows: [] }, () => {}, { error: (message) => errors.push(message) });
    expect(followed_devices(server.database)).toEqual([]);
    expect(errors).toEqual([expect.stringContaining("two devices may not follow each other")]);
  });
});

// ── The server's watch ───────────────────────────────────────────────────────

describe("the server reading its configuration again", () => {
  let folder = "";
  afterEach(() => (folder ? rmSync(folder, { recursive: true, force: true }) : undefined));

  it("applies the section at start, keeps what it named beside the database, and applies it again once the file changes", async () => {
    folder = mkdtempSync(join(tmpdir(), "declared-"));
    const network = new Network();
    const laptop = device(network, "Laptop");
    let declared: DeclaredSync | null = null;
    const server = device(network, "Host", { declared: () => declared });
    const config_file = join(folder, "config.json");
    const record_file = join(folder, "sync-declared.json");
    writeFileSync(config_file, JSON.stringify({ sync: { devices: { [laptop.id]: "standard" } } }));
    declared = read_declared_sync({ devices: { [laptop.id]: "standard" } });
    const report = { error: vi.fn(), warn: vi.fn() };
    const stop = await keep_declared_sync({ sync: server.peer, database: () => server.database, config_file, record_file, current: () => declared, take: (next) => void (declared = next), report, interval_ms: 10 });
    try {
      expect(read_holder(server.database, laptop.id)?.template).toBe("standard");
      expect(read_declared_record(record_file)).toEqual({ devices: [laptop.id], follows: [] });
      writeFileSync(config_file, JSON.stringify({ sync: { devices: { [laptop.id]: "view_only" } } }));
      await vi.waitFor(() => expect(read_holder(server.database, laptop.id)?.template).toBe("view_only"), { timeout: 3000 });
      writeFileSync(config_file, JSON.stringify({ sync: { devices: {} } }));
      await vi.waitFor(() => expect(read_holder(server.database, laptop.id)).toBeNull(), { timeout: 3000 });
      expect(read_declared_record(record_file)).toEqual({ devices: [], follows: [] });
    } finally {
      stop();
    }
  });
});
