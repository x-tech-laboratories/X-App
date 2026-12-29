import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { held_by_this_process, read_or_make_node_key, start_daemon_node, type DaemonNode } from "../src/peer_node.ts";
import { is_peer_address, peer_id_of } from "../src/peer_wire.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { create_sync_engine } from "../src/sync_engine.ts";
import { hash_bytes, put_file, type SyncFileStore } from "../src/sync_files.ts";
import { create_sync_peer, type SyncPeer } from "../src/sync_peer.ts";
import type { PeerIdentity, PeerRecord, PeerStorage } from "../src/sync_protocol.ts";

const engine = create_sync_engine({ tables: [{ name: "covers", key_columns: ["id"] }] });

function open_database(): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE covers (id TEXT PRIMARY KEY, file TEXT NOT NULL)");
  engine.install(database);
  return database;
}

function memory_storage(): PeerStorage {
  let identity: PeerIdentity | null = null;
  let peers: PeerRecord[] = [];
  return {
    read_identity: () => identity,
    write_identity: (written) => void (identity = written),
    read_peers: () => peers,
    write_peers: (written) => void (peers = written),
    back_up_before_replace: () => {},
  };
}

function memory_files(): SyncFileStore {
  const files = new Map<string, Uint8Array>();
  return { read: async (name) => files.get(name), write: async (name, bytes) => void files.set(name, bytes), has: async (name) => files.has(name) };
}

const folders: string[] = [];
const nodes: DaemonNode[] = [];

afterEach(async () => {
  await Promise.all(nodes.splice(0).map((node) => node.stop()));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "peer-node-"));
  folders.push(made);
  return made;
}

// A device whose sync peer is reached through, and reaches out with, a libp2p node on loopback.
async function device(name: string, listens: boolean) {
  const database = open_database();
  const files = memory_files();
  let node: DaemonNode | null = null;
  const referenced = (opened: SqlDatabase) => (opened.prepare("SELECT file FROM covers").all() as { file: string }[]).map((row) => row.file);
  const peer: SyncPeer = create_sync_peer({
    app: "x-test", engine, database: () => database, storage: memory_storage(), device_name: name,
    addresses: () => node?.addresses() ?? [], files: { store: files, referenced },
    peer_fetch: (address, path, init) => node!.fetch(address, path, init),
  });
  node = await start_daemon_node({
    app: "x-test", key_file: join(folder(), "sync-peer-key"), port: listens ? 0 : null, host: "127.0.0.1",
    answerer: peer, local_discovery: false, open_router_port: false,
  });
  nodes.push(node);
  return { peer, node, database, files };
}

describe("a daemon's libp2p node", () => {
  it("keeps one key, made once and readable only by its owner", async () => {
    const file = join(folder(), "sync-peer-key");
    const first = await read_or_make_node_key(file);
    const again = await read_or_make_node_key(file);
    expect(again.publicKey.toString()).toBe(first.publicKey.toString());
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("pairs and syncs rows and files over libp2p, the phone-like side only reaching out", async () => {
    const desktop = await device("Desktop", true);
    const phone = await device("Phone", false);
    expect(desktop.node.addresses().length).toBeGreaterThan(0);
    expect(desktop.node.addresses().every((address) => is_peer_address(address) && peer_id_of(address) === desktop.node.peer_id)).toBe(true);
    expect(phone.node.addresses()).toEqual([]);

    const name = await put_file(phone.files, new TextEncoder().encode("phone photo"));
    phone.database.prepare("INSERT INTO covers VALUES ('c1', ?)").run(name);

    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);

    expect(desktop.database.prepare("SELECT file FROM covers").all()).toEqual([{ file: name }]);
    expect(await hash_bytes((await desktop.files.read(name))!)).toBe(name);
  }, 30_000);

  // Two nodes whose answerer sends back the bytes it was sent, knowing only the device KNOWN.
  async function echoing(): Promise<{ call: (device: string, body: Uint8Array) => Promise<Response> }> {
    const start = (port: number | null) => start_daemon_node({
      app: "x-test", key_file: join(folder(), "key"), port, host: "127.0.0.1", local_discovery: false, open_router_port: false, webrtc_direct: false,
      answerer: { hello: () => ({ app: "x-test", device: "D", public_key: "K", name: "D" }), answer: async ({ body }) => ({ status: 200, body }), is_known: (device) => device === "KNOWN" },
    });
    const listening = await start(0);
    const calling = await start(null);
    nodes.push(listening, calling);
    return { call: (device, body) => calling.fetch(listening.addresses()[0]!, "sync/peer", { method: "POST", headers: { "x-sync-device": device }, body: body as Uint8Array<ArrayBuffer>, signal: AbortSignal.timeout(30_000) }) };
  }

  it.each([6, 20])("carries a call and an answer of %i MiB whole", async (size) => {
    const { call } = await echoing();
    const body = new Uint8Array(size * 1024 * 1024).map((_byte, at) => at % 251);
    const response = await call("KNOWN", body);
    expect(response.status).toBe(200);
    expect(Buffer.compare(new Uint8Array(await response.arrayBuffer()), body)).toBe(0);
  }, 60_000);

  it("holds no more than 4 MiB for a device it does not know, and still answers a small call from one", async () => {
    const { call } = await echoing();
    await expect(call("STRANGER", new Uint8Array(6 * 1024 * 1024))).rejects.toThrow();
    expect((await (await call("STRANGER", new Uint8Array(1024))).arrayBuffer()).byteLength).toBe(1024);
  }, 60_000);

  it("refuses a call over the 256 MiB limit before sending any of it", async () => {
    const { call } = await echoing();
    await expect(call("KNOWN", new Uint8Array(256 * 1024 * 1024 + 1))).rejects.toThrow("at most 256 MiB");
  }, 60_000);

  it("syncs a file over 4 MiB each way", async () => {
    const desktop = await device("Desktop", true);
    const phone = await device("Phone", false);
    const from_phone = await put_file(phone.files, new Uint8Array(6 * 1024 * 1024).fill(1));
    const from_desktop = await put_file(desktop.files, new Uint8Array(6 * 1024 * 1024).fill(2));
    phone.database.prepare("INSERT INTO covers VALUES ('c1', ?)").run(from_phone);
    desktop.database.prepare("INSERT INTO covers VALUES ('c2', ?)").run(from_desktop);
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    await expect.poll(async () => [await desktop.files.has(from_phone), await phone.files.has(from_desktop)], { timeout: 20_000 }).toEqual([true, true]);
    expect(await hash_bytes((await desktop.files.read(from_phone))!)).toBe(from_phone);
    expect(await hash_bytes((await phone.files.read(from_desktop))!)).toBe(from_desktop);
  }, 60_000);

  it("links to a typed IP address and port, dialled over TCP with no peer ID, which the handshake tells", async () => {
    const desktop = await device("Desktop", true);
    const laptop = await device("Laptop", false);
    const port = /\/tcp\/(\d+)/.exec(desktop.node.addresses().find((address) => address.includes("/tcp/"))!)![1];

    const started = await laptop.peer.start_linking(`127.0.0.1:${port}`);

    expect(started.links).toEqual([expect.objectContaining({ role: "new", name: "Desktop", state: "waiting" })]);
    await expect.poll(() => desktop.peer.get_status().links?.length).toBe(1);
    expect(desktop.peer.get_status().links![0]).toMatchObject({ role: "linked", name: "Laptop" });
    // The answer named the node that took the call, so the bare address is kept whole.
    const response = await laptop.node.fetch(`/ip4/127.0.0.1/tcp/${port}`, "sync/peer/hello", { method: "GET" });
    expect(response.headers.get("x-libp2p-peer")).toBe(desktop.node.peer_id);
  }, 30_000);

  it("says in plain words that nothing answered at a typed address", async () => {
    const laptop = await device("Laptop", false);
    const closed = await device("Closed", true);
    const port = /\/tcp\/(\d+)/.exec(closed.node.addresses().find((address) => address.includes("/tcp/"))!)![1];
    await closed.node.stop();
    nodes.splice(nodes.indexOf(closed.node), 1);

    await expect(laptop.peer.start_linking(`127.0.0.1:${port}`)).rejects.toThrow(`Nothing answered at 127.0.0.1:${port}. Check that the app is open on that device, and that its firewall lets in TCP port ${port}.`);
  }, 30_000);

  it("answers a call it does not know in plain words", async () => {
    const desktop = await device("Desktop", true);
    const phone = await device("Phone", false);
    const response = await phone.node.fetch(desktop.node.addresses()[0]!, "nowhere", { method: "GET" });
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("nothing answers GET nowhere");
  }, 30_000);
});

describe("a daemon's WebRTC-Direct certificate", () => {
  it("is kept across restarts, so the addresses phones saved still work", async () => {
    const key_file = join(folder(), "sync-peer-key");
    const options = { app: "x-test", key_file, port: 0, host: "127.0.0.1", answerer: { hello: () => ({ app: "x-test", device: "D", public_key: "K", name: "D" }), answer: async () => ({ status: 200, body: "" }) }, local_discovery: false, open_router_port: false };
    const hash_of = (node: DaemonNode) => node.addresses().map((address) => address.match(/certhash\/([^/]+)/)?.[1]).find(Boolean);
    const first = await start_daemon_node(options);
    const before = hash_of(first);
    await first.stop();
    const again = await start_daemon_node(options);
    nodes.push(again);
    expect(before).toBeTruthy();
    expect(hash_of(again)).toBe(before);
    expect(statSync(`${key_file}.webrtc.json`).mode & 0o777).toBe(0o600);
  }, 30_000);
});

describe("a daemon's node whose WebRTC transport does not load though its native addon does", () => {
  it("fails to start rather than running without WebRTC-Direct", async () => {
    vi.doMock("@libp2p/webrtc", () => { throw new Error("the transport is damaged"); });
    const options = { app: "x-test", key_file: join(folder(), "key"), port: 0, host: "127.0.0.1", answerer: { hello: () => ({ app: "x-test", device: "D", public_key: "K", name: "D" }), answer: async () => ({ status: 200, body: "" }) }, local_discovery: false, open_router_port: false };

    const failure = await start_daemon_node(options).then((node) => (nodes.push(node), null), (error: Error) => error);
    vi.doUnmock("@libp2p/webrtc");

    expect(String(failure?.cause ?? failure)).toContain("the transport is damaged");
  }, 30_000);
});

describe("a daemon's node on a port that is taken", () => {
  it("fails to start and leaves nothing bound, so the port is free once the other program lets it go", async () => {
    const { createServer } = await import("node:net");
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
    const port = (holder.address() as { port: number }).port;
    const options = { app: "x-test", key_file: join(folder(), "key"), port, host: "127.0.0.1", answerer: { hello: () => ({ app: "x-test", device: "D", public_key: "K", name: "D" }), answer: async () => ({ status: 200, body: "" }) }, local_discovery: false, open_router_port: false };
    await expect(start_daemon_node(options)).rejects.toThrow("EADDRINUSE");
    await new Promise<void>((resolve) => holder.close(() => resolve()));
    const node = await start_daemon_node(options);
    nodes.push(node);
    expect(node.addresses().some((address) => address.includes(`/udp/${port}/`))).toBe(true);
  }, 30_000);
});

describe("a daemon's node started again on one port in one process", () => {
  it("frees TCP at each stop, and fails at once on a port whose WebRTC-Direct socket this process still holds", async () => {
    const { createServer } = await import("node:net");
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const options = { app: "x-test", key_file: join(folder(), "key"), port, host: "127.0.0.1", answerer: { hello: () => ({ app: "x-test", device: "D", public_key: "K", name: "D" }), answer: async () => ({ status: 200, body: "" }) }, local_discovery: false, open_router_port: false };
    for (let round = 0; round < 4; round++) {
      const started = Date.now();
      try {
        const node = await start_daemon_node(options);
        expect(node.addresses().some((address) => address.includes(`/udp/${port}/`))).toBe(true);
        await node.stop();
      } catch (failure) {
        // node-datachannel keeps the UDP socket until the process ends, which is said at once rather than as EADDRINUSE.
        expect(String(failure)).toContain("still held by this process");
        expect(Date.now() - started).toBeLessThan(1000);
      }
      expect(held_by_this_process(port)).not.toContain("tcp");
    }
  }, 30_000);
});

describe("which sockets this process holds, read from /proc", () => {
  // A /proc of one process holding port 27795 (6C93 in hex) on TCP and UDP; a folder in a table's place cannot be read, whoever runs the test.
  function make_proc(unreadable: readonly string[]): string {
    const proc = folder();
    mkdirSync(join(proc, "self/fd"), { recursive: true });
    symlinkSync("socket:[4242]", join(proc, "self/fd/20"));
    mkdirSync(join(proc, "net"));
    for (const table of ["tcp", "tcp6", "udp", "udp6"]) {
      if (unreadable.includes(table)) mkdirSync(join(proc, "net", table));
      else writeFileSync(join(proc, "net", table), `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 00000000:6C93 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4242 1\n`);
    }
    return proc;
  }

  it("names the protocols it holds the port on", () => {
    expect(held_by_this_process(27795, make_proc([]))).toEqual(["tcp", "udp"]);
    expect(held_by_this_process(27796, make_proc([]))).toEqual([]);
  });

  it("holds nothing where /proc/net may not be read, as in an Android app, so the node goes on to bind", () => {
    expect(held_by_this_process(27795, make_proc(["tcp", "tcp6", "udp", "udp6"]))).toEqual([]);
    expect(held_by_this_process(27795, make_proc(["tcp", "tcp6"]))).toEqual(["udp"]);
  });
});
