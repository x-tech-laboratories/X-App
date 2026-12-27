// Live streams between devices: real sync peers of a small app, each with its own libp2p node on loopback, in one
// process, and a pair of wires in memory for what a network rarely does on its own.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { generateKeyPair } from "@libp2p/crypto/keys";
import { afterEach, describe, expect, it, vi } from "vitest";

import { define_app } from "../src/app/define.ts";
import { no_services } from "../src/app/services.ts";
import { read_command_runs } from "../src/command_requests.ts";
import { answer_wire, longest_stream_message, open_over, page_streams, stream_window, type DeviceStream, type StreamAnswerer, type StreamWire } from "../src/device_streams.ts";
import { set_holder_grant, set_holder_template } from "../src/permission_store.ts";
import { start_daemon_node, type DaemonNode } from "../src/peer_node.ts";
import { phone_mesh, type PhoneMesh } from "../src/phone_mesh.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { create_sync_peer, type SyncPeer } from "../src/sync_peer.ts";
import type { PeerIdentity, PeerRecord, PeerStorage } from "../src/sync_protocol.ts";
import { create_identity } from "../src/sync_seal.ts";
import { open_device_stream, type StreamClient } from "../src/web/device_stream.ts";
import { sample_app_options } from "./app/sample_app.ts";

// ── The app ──────────────────────────────────────────────────────────────────

// What each command saw, for a test to look at once it is over.
const heard: unknown[] = [];
const told: { from: string; from_name: string | undefined; args: unknown; device_name: string }[] = [];
const held: DeviceStream[] = [];
let sent_ahead = 0;

const app = define_app({
  ...sample_app_options,
  permission_scopes: { commands: { input: { sensitive: true, label: "Pointer and keys" } } },
  commands: {
    input: { scope: "input", stream: async (stream) => { for await (const message of stream) heard.push(message); } },
    count_up: {
      stream: async (stream, args, context) => {
        told.push({ from: context.from, from_name: context.from_name, args, device_name: context.device_name });
        for (let n = 1; n <= (args as { to: number }).to; n += 1) await stream.send({ n });
      },
    },
    // Sums what it is sent and answers once the other end has closed.
    upload: { stream: async (stream) => {
      let size = 0;
      for await (const chunk of stream) size += (chunk as Uint8Array).length;
      await stream.send({ size });
    } },
    pour: { stream: async (stream) => {
      sent_ahead = 0;
      for (;;) {
        await stream.send(new Uint8Array(64 * 1024));
        sent_ahead += 64 * 1024;
      }
    } },
    hold: { stream: async (stream) => {
      held.push(stream);
      while ((await stream.receive()) !== undefined);
    } },
    broken: { stream: async (stream) => {
      await stream.send("before");
      throw new Error("The disk is full.");
    } },
    plain: { handler: () => "done" },
  },
});

// ── Devices ──────────────────────────────────────────────────────────────────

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

interface Device {
  id: string;
  peer: SyncPeer;
  database: SqlDatabase;
  node: DaemonNode;
}

const folders: string[] = [];
const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  heard.length = told.length = held.length = 0;
});

function open_database(): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  app.open_store(database);
  return database;
}

function peer_of(name: string, database: SqlDatabase, node: () => { addresses: () => string[]; fetch: DaemonNode["fetch"]; open_wire: DaemonNode["open_wire"] }): SyncPeer {
  return create_sync_peer({
    app: app.id, engine: app.sync_engine, database: () => database, storage: memory_storage(), device_name: name, addresses: () => node().addresses(),
    peer_fetch: (address, path, init) => node().fetch(address, path, init), peer_stream: (address, signal) => node().open_wire(address, signal),
    commands: app.sync_commands({ database: () => database, services: () => no_services }), stream_times: { recheck_ms: 50 },
  });
}

// A device that listens on loopback, or with listens false only reaches out, as a phone does; streams false is one older than them.
async function device(name: string, { listens = true, streams = true } = {}): Promise<Device> {
  const folder = mkdtempSync(join(tmpdir(), "device-streams-"));
  folders.push(folder);
  const database = open_database();
  let node: DaemonNode | null = null;
  const peer = peer_of(name, database, () => node ?? { addresses: () => [], fetch: async () => { throw new Error("starting"); }, open_wire: async () => { throw new Error("starting"); } });
  node = await start_daemon_node({
    app: app.id, key_file: join(folder, "key"), port: listens ? 0 : null, host: "127.0.0.1", local_discovery: false, open_router_port: false, webrtc_direct: false,
    answerer: streams ? peer : { hello: peer.hello, answer: peer.answer }, on_found: (addresses) => peer.found_peer(addresses), on_lost: (id) => peer.lost_peer(id),
  });
  stops.push(node.stop);
  return { id: peer.device, peer, database, node };
}

// A pair where the second linked to the first, each giving the other Standard.
async function pair(second_listens = true): Promise<[Device, Device]> {
  const desktop = await device("Desktop");
  const laptop = await device("Laptop", { listens: second_listens });
  await laptop.peer.pair_device(desktop.peer.create_pairing_code().code);
  return [desktop, laptop];
}

const state = (error: unknown) => error as { name: string; state: string; message: string };

// ── Between two devices ──────────────────────────────────────────────────────

describe("a stream between two devices", { timeout: 30_000 }, () => {
  it("carries JSON and bytes both ways in order, and is over once the opener closed", async () => {
    const [desktop, laptop] = await pair();
    const stream = await laptop.peer.open_stream(desktop.id, "echo");
    const bytes = new Uint8Array([0, 1, 254, 255]);
    for (const message of [{ x: 1 }, null, "text", bytes, new Uint8Array(), [1, "é"]]) await stream.send(message);
    // The sender's own array is its own again once send was called.
    bytes.fill(9);
    await stream.close();
    const back: unknown[] = [];
    for await (const message of stream) back.push(message);
    expect(back).toEqual([{ x: 1 }, null, "text", new Uint8Array([0, 1, 254, 255]), new Uint8Array(), [1, "é"]]);
    await stream.closed;
    expect(stream.signal.aborted).toBe(true);
    await expect(stream.send("late")).rejects.toMatchObject({ name: "DeviceStreamError", state: "closed" });
    await vi.waitFor(() => expect(read_command_runs(desktop.database)[0]).toMatchObject({ command: "echo", from_device: laptop.id, state: "done" }));
  });

  it("tells the command who opened it and with what, and ends when the command returns", async () => {
    const [desktop, laptop] = await pair();
    const stream = await laptop.peer.open_stream(desktop.id, "count_up", { to: 3 });
    expect([await stream.receive(), await stream.receive(), await stream.receive(), await stream.receive()]).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }, undefined]);
    await stream.closed;
    expect(told).toEqual([{ from: laptop.id, from_name: "Laptop", args: { to: 3 }, device_name: "Desktop" }]);
  });

  it("opens towards a device that only reaches out, over the connection it keeps", async () => {
    const [desktop, laptop] = await pair(false);
    await vi.waitFor(async () => {
      const stream = await desktop.peer.open_stream(laptop.id, "count_up", { to: 1 });
      expect(await stream.receive()).toEqual({ n: 1 });
      await stream.closed;
    }, { timeout: 10_000, interval: 200 });
  });

  it("refuses a sensitive scope until this device's own list grants it, and says why", async () => {
    const [desktop, laptop] = await pair();
    const refused = await laptop.peer.open_stream(desktop.id, "input").catch(state);
    expect(refused).toMatchObject({ name: "DeviceStreamError", state: "refused", message: "Not allowed on this device." });
    expect(read_command_runs(desktop.database)[0]).toMatchObject({ command: "input", from_device: laptop.id, state: "refused", reason: "Not allowed on this device." });

    set_holder_grant(desktop.database, laptop.id, { domain: "commands", scope: "input", level: "use", confirm: true });
    expect(await laptop.peer.open_stream(desktop.id, "input").catch(state)).toMatchObject({ state: "refused", message: "needs confirming here" });

    set_holder_grant(desktop.database, laptop.id, { domain: "commands", scope: "input", level: "use" });
    const stream = await laptop.peer.open_stream(desktop.id, "input");
    await stream.send({ dx: 3, dy: -1 });
    await stream.close();
    await stream.closed;
    expect(heard).toEqual([{ dx: 3, dy: -1 }]);

    set_holder_template(desktop.database, laptop.id, "view_only");
    expect(await laptop.peer.open_stream(desktop.id, "echo").catch(state)).toMatchObject({ state: "refused", message: "Not allowed on this device." });
    // Nobody else's grant counts: the desktop's list says nothing of what the laptop allows it.
    await expect((await desktop.peer.open_stream(laptop.id, "count_up", { to: 1 })).receive()).resolves.toEqual({ n: 1 });
  });

  it("ends an open stream once its grant is taken away, and once the devices are unlinked", async () => {
    const [desktop, laptop] = await pair();
    const first = await laptop.peer.open_stream(desktop.id, "hold");
    set_holder_template(desktop.database, laptop.id, "view_only");
    await expect(first.receive()).rejects.toMatchObject({ state: "cancelled", message: "Not allowed on this device." });

    set_holder_template(desktop.database, laptop.id, "standard");
    const second = await laptop.peer.open_stream(desktop.id, "hold");
    laptop.peer.remove_device(desktop.id);
    await expect(second.receive()).rejects.toMatchObject({ state: "cancelled", message: "The devices are no longer linked." });
    await vi.waitFor(() => expect(held[1]!.signal.aborted).toBe(true));
  });

  it("holds the sender to the reader's pace, with nothing piling up", async () => {
    const [desktop, laptop] = await pair();
    const stream = await laptop.peer.open_stream(desktop.id, "pour");
    await vi.waitFor(() => expect(sent_ahead).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stopped_at = sent_ahead;
    expect(stopped_at).toBeLessThanOrEqual(stream_window + longest_stream_message);
    expect(stream.waiting).toBeLessThanOrEqual((stream_window + longest_stream_message) / (64 * 1024));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(sent_ahead).toBe(stopped_at);
    // Reading lets it go on.
    for (let n = 0; n < 40; n += 1) await stream.receive();
    await vi.waitFor(() => expect(sent_ahead).toBeGreaterThan(stopped_at));
    stream.cancel();
  });

  it("carries a large file in chunks and answers once it is all there", async () => {
    const [desktop, laptop] = await pair();
    const stream = await laptop.peer.open_stream(desktop.id, "upload");
    const chunk = new Uint8Array(longest_stream_message).fill(7);
    for (let n = 0; n < 32; n += 1) await stream.send(chunk);
    await stream.close();
    expect(await stream.receive()).toEqual({ size: 32 * longest_stream_message });
    await stream.closed;
    await expect(stream.send(1)).rejects.toMatchObject({ state: "closed" });
    const other = await laptop.peer.open_stream(desktop.id, "upload");
    await expect(other.send(new Uint8Array(longest_stream_message + 1))).rejects.toThrow("at most 256 KiB");
    await expect(other.send(undefined)).rejects.toThrow("undefined is neither");
    other.cancel();
  });

  it("stops both ends when either cancels, with the reason", async () => {
    const [desktop, laptop] = await pair();
    const mine = await laptop.peer.open_stream(desktop.id, "hold");
    await vi.waitFor(() => expect(held).toHaveLength(1));
    mine.cancel("The window closed.");
    await expect(mine.receive()).rejects.toMatchObject({ state: "cancelled" });
    await expect(held[0]!.closed).rejects.toMatchObject({ state: "cancelled", message: "The window closed." });
    await vi.waitFor(() => expect(read_command_runs(desktop.database)[0]).toMatchObject({ state: "done", reason: "The window closed." }));

    const theirs = await laptop.peer.open_stream(desktop.id, "hold");
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[1]!.cancel("The screen locked.");
    await expect(theirs.receive()).rejects.toMatchObject({ state: "cancelled", message: "The screen locked." });
    await expect(theirs.send(1)).rejects.toMatchObject({ state: "cancelled" });

    // Leaving a loop early cancels too, and so does the signal it was opened with.
    for await (const _ of await laptop.peer.open_stream(desktop.id, "pour")) break;
    const asked = new AbortController();
    const signalled = await laptop.peer.open_stream(desktop.id, "hold", null, { signal: asked.signal });
    asked.abort();
    await expect(signalled.closed).rejects.toMatchObject({ state: "cancelled" });
  });

  it("gives the opener what a failing command sent, then its reason", async () => {
    const [desktop, laptop] = await pair();
    const stream = await laptop.peer.open_stream(desktop.id, "broken");
    expect(await stream.receive()).toBe("before");
    await expect(stream.receive()).rejects.toMatchObject({ state: "failed", message: "The disk is full." });
    await vi.waitFor(() => expect(read_command_runs(desktop.database)[0]).toMatchObject({ command: "broken", state: "failed", reason: "The disk is full." }));
  });

  it("ends both sides when the connection drops, and then cannot reach the device", async () => {
    const [desktop, laptop] = await pair();
    const stream = await laptop.peer.open_stream(desktop.id, "hold");
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await desktop.node.stop();
    await expect(stream.receive()).rejects.toMatchObject({ state: "lost" });
    await expect(held[0]!.closed).rejects.toMatchObject({ state: "lost" });
    expect(await laptop.peer.open_stream(desktop.id, "hold").catch(state)).toMatchObject({ state: "unreachable", message: expect.stringContaining("Desktop cannot be reached") });
  });

  it("says plainly what cannot be opened", async () => {
    const [desktop, laptop] = await pair();
    await expect(laptop.peer.open_stream("NOTADEVICE", "echo")).rejects.toThrow("is not one of this device's devices");
    await expect(laptop.peer.open_stream(desktop.id, "fly")).rejects.toThrow("There is no command fly.");
    await expect(laptop.peer.open_stream(desktop.id, "plain")).rejects.toThrow("plain is not a stream; ask for it with ask_device.");
    const old = await device("Old", { streams: false });
    await laptop.peer.pair_device(old.peer.create_pairing_code().code);
    expect(await laptop.peer.open_stream(old.id, "echo").catch(state)).toMatchObject({ state: "refused", message: expect.stringContaining("older version") });
  });

  it("refuses a device reached only over https, which carries no streams", async () => {
    const database = open_database();
    const server = peer_of("Server", database, () => ({ addresses: () => ["https://server.example.org/api/"], fetch: async () => { throw new Error("none"); }, open_wire: async () => { throw new Error("none"); } }));
    const other = open_database();
    const laptop = create_sync_peer({
      app: app.id, engine: app.sync_engine, database: () => other, storage: memory_storage(), device_name: "Laptop", commands: app.sync_commands(),
      fetch: async (_input, init) => {
        const headers = init!.headers as Record<string, string>;
        const reply = await server.answer({ device: headers["x-sync-device"]!, key: headers["x-sync-key"]!, body: new Uint8Array(init!.body as Uint8Array) });
        return new Response(reply.body as BodyInit, { status: reply.status });
      },
    });
    await laptop.pair_device(server.create_pairing_code().code);
    expect(await laptop.open_stream(server.device, "echo").catch(state)).toMatchObject({ state: "unreachable", message: expect.stringContaining("only reached over https, which carries no streams") });
  });
});

describe("a stream through a relay", { timeout: 60_000 }, () => {
  it("reaches a phone's node through a daemon it keeps a reservation on", async () => {
    const folder = mkdtempSync(join(tmpdir(), "device-streams-"));
    folders.push(folder);
    const relay = await start_daemon_node({ app: app.id, key_file: join(folder, "key"), port: 0, host: "127.0.0.1", local_discovery: false, open_router_port: false, answerer: { hello: () => ({ app: app.id, device: "R", public_key: "K", name: "Relay" }), answer: async () => ({ status: 200, body: "" }) } });
    stops.push(relay.stop);
    const laptop = await device("Laptop");
    const database = open_database();
    let mesh: PhoneMesh | null = null;
    const phone = peer_of("Phone", database, () => mesh!);
    const plugin = { discover: async () => {}, stop_discovering: async () => {}, addListener: async () => ({ remove: async () => {} }) };
    mesh = phone_mesh({ app: app.id, peer: () => phone, plugin, key: () => generateKeyPair("Ed25519") });
    await mesh.start();
    stops.push(mesh.stop);
    await mesh.fetch(relay.addresses().find((address) => address.includes("/webrtc-direct/"))!, "sync/peer/hello", { method: "GET" });
    await vi.waitFor(() => expect(mesh!.addresses().length).toBeGreaterThan(0), { timeout: 10_000 });
    await laptop.peer.pair_device(phone.create_pairing_code().code);
    laptop.peer.set_device_addresses(phone.device, [mesh.addresses()[0]!], false);

    const stream = await laptop.peer.open_stream(phone.device, "echo");
    await stream.send(new Uint8Array(200_000).fill(3));
    expect(await stream.receive()).toEqual(new Uint8Array(200_000).fill(3));
    expect(laptop.peer.get_status().peers[0]!.reached!.address).toContain("/p2p-circuit");
    stream.cancel();
  });
});

// ── In memory ────────────────────────────────────────────────────────────────

// Two ends of one wire; every frame passes through `carry`, which may keep, change or repeat it.
function wires(carry: (frame: Uint8Array, by: "opener" | "answerer") => Uint8Array[] = (frame) => [frame]): [StreamWire, StreamWire] {
  const side = () => ({ frames: [] as Uint8Array[], waiting: [] as { resolve: (frame: Uint8Array) => void; reject: (error: Error) => void }[], over: null as Error | null });
  const to = { opener: side(), answerer: side() };
  const end = (at: ReturnType<typeof side>, error: Error) => {
    at.over ??= error;
    if (at.frames.length === 0) for (const { reject } of at.waiting.splice(0)) reject(error);
  };
  const make = (me: "opener" | "answerer", other: "opener" | "answerer"): StreamWire => ({
    read: () => new Promise((resolve, reject) => {
      const frame = to[me].frames.shift();
      if (frame) resolve(frame);
      else if (to[me].over) reject(to[me].over!);
      else to[me].waiting.push({ resolve, reject });
    }),
    write: async (frame) => {
      if (to[other].over) throw to[other].over!;
      for (const carried of carry(frame, me)) {
        const reader = to[other].waiting.shift();
        if (reader) reader.resolve(carried);
        else to[other].frames.push(carried);
      }
    },
    close: async () => end(to[other], new Error("closed")),
    abort: (reason) => (end(to[me], reason), end(to[other], new Error("reset"))),
  });
  return [make("opener", "answerer"), make("answerer", "opener")];
}

function two_ends(run: StreamAnswerer["run"], extra: Partial<StreamAnswerer> = {}) {
  const opener = create_identity();
  const answering = create_identity();
  const seen = new Set<string>();
  const answerer: StreamAnswerer = {
    keys: { me: answering.device, secret_key: answering.secret_key },
    public_key_of: (id) => (id === opener.device ? opener.public_key : undefined),
    stale: (nonce) => (seen.has(nonce) ? "the call was already answered" : (seen.add(nonce), null)),
    refusal: () => null, run, ...extra,
  };
  const open = (wire: StreamWire, as: PeerIdentity = opener, signal = AbortSignal.timeout(2000), times = {}) =>
    open_over(wire, { me: as.device, secret_key: as.secret_key }, { device: answering.device, public_key: answering.public_key, name: "Desktop" }, "echo", null, signal, times);
  return { answerer, open, opener };
}

describe("a stream's seal and its end", () => {
  it("refuses a device it does not know, and one using another's id", async () => {
    const run = vi.fn(async () => {});
    const { answerer, open, opener } = two_ends(run);
    const stranger = create_identity();
    const [mine, theirs] = wires();
    void answer_wire(theirs, answerer);
    await expect(open(mine, stranger)).rejects.toMatchObject({ state: "refused", message: expect.stringContaining("not paired") });
    const [second, its] = wires();
    void answer_wire(its, answerer);
    await expect(open(second, { ...stranger, device: opener.device })).rejects.toMatchObject({ state: "refused", message: expect.stringContaining("not sealed for this device") });
    expect(run).not.toHaveBeenCalled();
  });

  it("runs nothing for an opening replayed later, even where its nonce was forgotten", async () => {
    const run = vi.fn(async () => {});
    const { answerer, open } = two_ends(run);
    const recorded: Uint8Array[] = [];
    const [mine, theirs] = wires((frame, by) => (by === "opener" && recorded.push(frame), [frame]));
    const answered = answer_wire(theirs, answerer);
    await (await open(mine)).closed;
    await answered;
    expect(run).toHaveBeenCalledTimes(1);

    const [again, its] = wires();
    const replayed = answer_wire(its, { ...answerer, stale: () => null });
    for (const frame of recorded) await again.write(frame);
    await expect(replayed).rejects.toMatchObject({ state: "lost" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["changed", (frame: Uint8Array) => [frame.map((byte, at) => (at === frame.length - 1 ? byte ^ 1 : byte))]],
    ["repeated", (frame: Uint8Array) => [frame, frame]],
  ])("ends a stream whose message was %s on the way", async (_how, tamper) => {
    const got: unknown[] = [];
    const { answerer, open } = two_ends(async (_command, stream) => { for await (const message of stream) got.push(message); });
    let tampering = false;
    const [mine, theirs] = wires((frame, by) => (by === "opener" && tampering ? tamper(frame) : [frame]));
    void answer_wire(theirs, answerer);
    const stream = await open(mine);
    await stream.send("first");
    tampering = true;
    await stream.send("second");
    await expect(stream.closed).rejects.toMatchObject({ state: "lost" });
    expect(got.filter((message) => message === "second").length).toBeLessThanOrEqual(1);
  });

  it("ends a stream whose other end went quiet, and keeps a quiet one that is still there", async () => {
    const times = { ping_ms: 20, silent_ms: 200 };
    const { answerer, open } = two_ends(async (_command, stream) => { await stream.receive(); });
    const [mine, theirs] = wires();
    void answer_wire(theirs, answerer, times);
    const alive = await open(mine, undefined, undefined, times);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(alive.signal.aborted).toBe(false);
    alive.cancel();

    let cut = false;
    const [second, its] = wires((frame) => (cut ? [] : [frame]));
    void answer_wire(its, answerer, times);
    const dying = await open(second, undefined, undefined, times);
    cut = true;
    await expect(dying.closed).rejects.toMatchObject({ state: "lost" });
  });

  it("gives up on a device that never answers the opening", async () => {
    const { open } = two_ends(async () => {});
    await expect(open(wires()[0], undefined, AbortSignal.timeout(50))).rejects.toThrow();
  });
});

// ── A page ───────────────────────────────────────────────────────────────────

describe("a page's stream through its daemon", { timeout: 30_000 }, () => {
  // Each call and its answer cross as JSON, as they do to a daemon.
  function client_of(methods: ReturnType<typeof page_streams>): StreamClient {
    const crossed = (value: unknown): unknown => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
    return Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, async (...args: unknown[]) => crossed(await (method as (...args: unknown[]) => unknown)(...args.map(crossed)))])) as unknown as StreamClient;
  }

  it("carries messages both ways and ends as the daemon's does", async () => {
    const [desktop, laptop] = await pair();
    const client = client_of(page_streams(laptop.peer.open_stream, { wait_ms: 100 }));
    const stream = await open_device_stream(client, desktop.id, "echo");
    const large = new Uint8Array(longest_stream_message).fill(5);
    const sent = [{ x: 1 }, new Uint8Array([1, 2]), "three", ...Array.from({ length: 12 }, () => large)];
    const sending = (async () => {
      await Promise.all(sent.map((message) => stream.send(message)));
      await stream.close();
    })();
    const back: unknown[] = [];
    for await (const message of stream) back.push(message);
    await sending;
    expect(back).toEqual(sent);
    await stream.closed;

    expect(await open_device_stream(client, desktop.id, "input").catch(state)).toMatchObject({ name: "DeviceStreamError", state: "refused", message: "Not allowed on this device." });
    const broken = await open_device_stream(client, desktop.id, "broken");
    expect(await broken.receive()).toBe("before");
    await expect(broken.receive()).rejects.toMatchObject({ state: "failed", message: "The disk is full." });
    const quiet = await open_device_stream(client, desktop.id, "hold");
    quiet.cancel("The page moved on.");
    await vi.waitFor(() => expect(held[0]?.signal.aborted).toBe(true));
  });

  it("lets a stream go once the page that opened it stopped asking", async () => {
    const [desktop, laptop] = await pair();
    const methods = page_streams(laptop.peer.open_stream, { gone_ms: 200 });
    const { id } = await methods.open_stream(desktop.id, "hold");
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await expect(held[0]!.closed).rejects.toMatchObject({ state: "cancelled", message: "The page that opened it went away." });
    await expect(methods.receive_from_stream(id!)).rejects.toThrow("no longer open");
  });
});
