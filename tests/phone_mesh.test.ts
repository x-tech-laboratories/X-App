import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DatabaseSync } from "node:sqlite";

import { generateKeyPair } from "@libp2p/crypto/keys";
import { afterEach, describe, expect, it, vi } from "vitest";

import { start_daemon_node, type DaemonNode } from "../src/peer_node.ts";
import { kept_page_key, phone_mesh, type FoundServiceEvent, type LanDiscoveryPlugin, type PhoneMesh } from "../src/phone_mesh.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { create_sync_engine } from "../src/sync_engine.ts";
import { create_sync_peer, type SyncPeer } from "../src/sync_peer.ts";
import type { PeerHello, PeerIdentity, PeerRecord, PeerStorage } from "../src/sync_protocol.ts";

function fake_plugin() {
  const listeners: Record<string, (event: FoundServiceEvent) => void> = {};
  const removed = vi.fn(async () => {});
  const plugin: LanDiscoveryPlugin = {
    discover: vi.fn(async () => {}),
    stop_discovering: vi.fn(async () => {}),
    addListener: vi.fn(async (event: string, listener: (event: FoundServiceEvent) => void) => {
      listeners[event] = listener;
      return { remove: removed };
    }) as never,
  };
  return { plugin, removed, emit: (event: string, service: FoundServiceEvent) => listeners[event]!(service) };
}

function answerer(name: string) {
  const hello: PeerHello = { app: "x-test", device: name.toUpperCase(), public_key: "KEY", name };
  return { hello: () => hello, answer: vi.fn(async () => ({ status: 200, body: new TextEncoder().encode(`${name} answered`) })), found_peer: vi.fn() };
}

const folders: string[] = [];
const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

async function daemon(name: string): Promise<DaemonNode> {
  const folder = mkdtempSync(join(tmpdir(), "phone-mesh-"));
  folders.push(folder);
  const node = await start_daemon_node({ app: "x-test", key_file: join(folder, "key"), port: 0, host: "127.0.0.1", answerer: answerer(name), local_discovery: false, open_router_port: false });
  stops.push(() => node.stop());
  return node;
}

async function phone(peer = answerer("phone")): Promise<PhoneMesh> {
  const mesh = phone_mesh({ app: "x-test", peer: () => peer, plugin: fake_plugin().plugin, key: () => generateKeyPair("Ed25519") });
  await mesh.start();
  stops.push(() => mesh.stop());
  return mesh;
}

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 100));
}

describe("the phone's mesh", () => {
  it("keeps the page's key under the app's name and makes a new one when it is damaged", async () => {
    const stored = new Map<string, string>();
    const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) };
    const first = await kept_page_key("x-test", storage);
    expect((await kept_page_key("x-test", storage)).publicKey.toString()).toBe(first.publicKey.toString());
    stored.set("x-test-peer-key", "not a key");
    expect((await kept_page_key("x-test", storage)).publicKey.toString()).not.toBe(first.publicKey.toString());
  });

  it("calls a daemon over WebRTC-Direct, then takes a call another daemon relays through it", async () => {
    const desktop = await daemon("desktop");
    const laptop = await daemon("laptop");
    const phone_peer = answerer("phone");
    const mesh = await phone(phone_peer);
    const webrtc = desktop.addresses().find((address) => address.includes("/webrtc-direct/"))!;
    expect(webrtc).toBeTruthy();

    const reply = await mesh.fetch(webrtc, "sync/peer", { method: "POST", headers: { "x-sync-device": "PHONE" }, body: new Uint8Array([1]) });
    expect(await reply.text()).toBe("desktop answered");

    await until(() => mesh.addresses().length > 0);
    const relayed = mesh.addresses()[0];
    expect(relayed).toContain(`/p2p/${desktop.peer_id}/p2p-circuit/p2p/`);
    expect(relayed).toBeTruthy();
    const through = await laptop.fetch(relayed!, "sync/peer/hello", { method: "GET" });
    expect(await through.json()).toMatchObject({ name: "phone" });
  }, 60_000);

  it("holds a call made while the node starts until it is up", async () => {
    const desktop = await daemon("desktop");
    const mesh = phone_mesh({ app: "x-test", peer: () => answerer("phone"), plugin: fake_plugin().plugin, key: () => generateKeyPair("Ed25519") });
    const starting = mesh.start();
    stops.push(() => mesh.stop());
    const webrtc = desktop.addresses().find((address) => address.includes("/webrtc-direct/"))!;
    const reply = await mesh.fetch(webrtc, "sync/peer/hello", { method: "GET" });
    await starting;
    expect(await reply.json()).toMatchObject({ name: "desktop" });
  }, 60_000);

  it("hands the WebRTC-Direct address of the app's daemons found on the network to the sync peer, and lists the app's servers", async () => {
    const peer = answerer("phone");
    const { plugin, emit } = fake_plugin();
    const mesh = phone_mesh({ app: "x-test", peer: () => peer, plugin, key: () => generateKeyPair("Ed25519") });
    await mesh.start();
    stops.push(() => mesh.stop());
    expect(plugin.discover).toHaveBeenCalledWith({ types: ["_x-test-sync._udp", "_x-app-server._tcp"] });

    const direct = "/ip4/192.168.1.5/udp/3920/webrtc-direct/certhash/uEiAbc/p2p/12D3KooWDesktop";
    emit("found", { name: "desktop", type: "_x-test-sync._udp", txt: { app: "x-test", webrtc: direct } });
    emit("found", { name: "other", type: "_x-test-sync._udp", txt: { app: "x-other", webrtc: direct.replace("Desktop", "Other") } });
    expect(peer.found_peer).toHaveBeenCalledWith([direct]);
    emit("found", { name: "Home server", type: "_x-app-server._tcp", txt: { app: "x-test", address: "https://tasks.example.org/" } });
    emit("found", { name: "Other app", type: "_x-app-server._tcp", txt: { app: "x-other", address: "https://other.example.org/" } });
    expect(mesh.found_servers()).toEqual([{ name: "Home server", address: "https://tasks.example.org/" }]);
  });

  it("kept quiet, asks Android to look for nothing until told to look", async () => {
    const { plugin } = fake_plugin();
    const mesh = phone_mesh({ app: "x-test", peer: () => answerer("phone"), plugin, look_on_network: false, key: () => generateKeyPair("Ed25519") });
    await mesh.start();
    stops.push(() => mesh.stop());

    expect(plugin.addListener).not.toHaveBeenCalled();
    expect(plugin.discover).not.toHaveBeenCalled();
    await mesh.set_look_on_network(true);
    expect(plugin.discover).toHaveBeenCalledTimes(1);
    expect(plugin.discover).toHaveBeenCalledWith({ types: ["_x-test-sync._udp", "_x-app-server._tcp"] });
  });

  it("told to be quiet, stops Android's search, forgets the servers found and takes in no more", async () => {
    const peer = answerer("phone");
    const { plugin, removed, emit } = fake_plugin();
    const mesh = phone_mesh({ app: "x-test", peer: () => peer, plugin, key: () => generateKeyPair("Ed25519") });
    await mesh.start();
    stops.push(() => mesh.stop());
    const server = { name: "Home server", type: "_x-app-server._tcp", txt: { app: "x-test", address: "https://tasks.example.org/" } };
    emit("found", server);
    expect(mesh.found_servers()).toHaveLength(1);

    await mesh.set_look_on_network(false);
    emit("found", server);
    emit("found", { name: "desktop", type: "_x-test-sync._udp", txt: { app: "x-test", webrtc: "/ip4/192.168.1.5/udp/3920/webrtc-direct/certhash/uEiAbc/p2p/12D3KooWDesktop" } });

    expect(plugin.stop_discovering).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledTimes(2);
    expect(mesh.found_servers()).toEqual([]);
    expect(peer.found_peer).not.toHaveBeenCalled();
    expect(plugin.discover).toHaveBeenCalledTimes(1);
  });
});

describe("a phone connected to a daemon", () => {
  const engine = create_sync_engine({ tables: [{ name: "lists", key_columns: ["id"] }] });

  function sync_peer(name: string, extra: { addresses: () => string[]; peer_fetch: (address: string, path: string, init: RequestInit) => Promise<Response>; device_kind?: "phone" }): SyncPeer {
    const database: SqlDatabase = new DatabaseSync(":memory:");
    database.exec("CREATE TABLE lists (id TEXT PRIMARY KEY)");
    engine.install(database);
    let identity: PeerIdentity | null = null;
    let peers: PeerRecord[] = [];
    const storage: PeerStorage = {
      read_identity: () => identity, write_identity: (written) => void (identity = written),
      read_peers: () => peers, write_peers: (written) => void (peers = written), back_up_before_replace: () => {},
    };
    return create_sync_peer({ app: "x-test", engine, database: () => database, storage, device_name: name, ...extra });
  }

  it("is listed by the daemon among the devices found, takes its invite, and asks back to link", async () => {
    const folder = mkdtempSync(join(tmpdir(), "phone-mesh-"));
    folders.push(folder);
    let node: DaemonNode | null = null;
    const desktop = sync_peer("Desktop", { addresses: () => node?.addresses() ?? [], peer_fetch: (address, path, init) => node!.fetch(address, path, init) });
    node = await start_daemon_node({
      app: "x-test", key_file: join(folder, "key"), port: 0, host: "127.0.0.1", answerer: desktop, local_discovery: false, open_router_port: false,
      on_found: (addresses) => desktop.found_peer(addresses), on_lost: (peer_id) => desktop.lost_peer(peer_id),
    });
    stops.push(() => node!.stop());

    let mesh: PhoneMesh | null = null;
    const phone_peer = sync_peer("Phone", { addresses: () => mesh?.addresses() ?? [], peer_fetch: (address, path, init) => mesh!.fetch(address, path, init), device_kind: "phone" });
    const { plugin, emit } = fake_plugin();
    mesh = phone_mesh({ app: "x-test", peer: () => phone_peer, plugin, key: () => generateKeyPair("Ed25519") });
    await mesh.start();
    stops.push(() => mesh!.stop());

    // The phone finds the daemon as NsdManager would, and asks who it is, which connects it.
    const webrtc = node.addresses().find((address) => address.includes("/webrtc-direct/"))!;
    emit("found", { name: "desktop", type: "_x-test-sync._udp", txt: { app: "x-test", webrtc } });
    await vi.waitFor(() => expect(desktop.list_found_devices()).toMatchObject([{ name: "Phone", kind: "phone" }]), { timeout: 20_000, interval: 100 });
    // Once the phone holds a reservation here, it is listed at its relayed address through this daemon.
    await vi.waitFor(() => expect(desktop.list_found_devices()[0]!.address).toContain(`/p2p/${node!.peer_id}/p2p-circuit/p2p/${mesh!.peer_id()}`), { timeout: 20_000, interval: 100 });
    const [found] = desktop.list_found_devices();

    await desktop.invite_device(found!.address);
    const [received] = phone_peer.get_status().invites!;
    expect(received).toMatchObject({ role: "received", name: "Desktop" });

    await phone_peer.answer_invite(received!.id, true);
    expect(desktop.get_status().links).toMatchObject([{ role: "linked", name: "Phone", state: "waiting" }]);

    // Once the phone's connection closes, the daemon no longer offers it.
    await mesh.stop();
    await vi.waitFor(() => expect(desktop.list_found_devices()).toEqual([]), { timeout: 20_000, interval: 100 });
  }, 60_000);
});
