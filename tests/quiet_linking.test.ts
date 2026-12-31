// Devices kept quiet on the local network over their real libp2p nodes on loopback: they are still linked by a typed
// address, and still reach each other at a known address and through a relay.

import { existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { generateKeyPair } from "@libp2p/crypto/keys";
import { afterEach, describe, expect, it, vi } from "vitest";

import { start_daemon_node, type DaemonNodeOptions } from "../src/peer_node.ts";
import { phone_mesh, type LanDiscoveryPlugin, type PhoneMesh } from "../src/phone_mesh.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { create_sync_engine } from "../src/sync_engine.ts";
import { create_sync_peer, type SyncPeer, type SyncPeerOptions } from "../src/sync_peer.ts";
import { keep_listening_for_peers, save_listening_file } from "../src/sync_peer_listening.ts";
import type { PeerIdentity, PeerRecord } from "../src/sync_protocol.ts";

// ── Setup ────────────────────────────────────────────────────────────────────

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

const engine = create_sync_engine({ tables: [{ name: "covers", key_columns: ["id"] }] });
const waiting = { timeout: 20_000, interval: 50 };

async function free_port(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function make_peer(name: string, extra: Partial<SyncPeerOptions>): { peer: SyncPeer; database: SqlDatabase } {
  const database: SqlDatabase = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE covers (id TEXT PRIMARY KEY, file TEXT NOT NULL)");
  engine.install(database);
  let identity: PeerIdentity | null = null;
  let peers: PeerRecord[] = [];
  const peer = create_sync_peer({
    app: "x-test", engine, database: () => database, device_name: name, link_poll_ms: 20, retry_after_failure_ms: 0,
    storage: {
      read_identity: () => identity, write_identity: (written) => void (identity = written),
      read_peers: () => peers, write_peers: (written) => void (peers = written), back_up_before_replace: () => {},
    },
    ...extra,
  });
  return { peer, database };
}

// A computer whose saved choice starts its node, kept to loopback; one that is not quiet is silenced by the test alone.
async function start_computer(name: string, quiet: boolean) {
  const file = join(mkdtempSync(join(tmpdir(), "quiet-linking-")), "sync-listening.json");
  if (quiet) save_listening_file(file, { announce_on_network: false });
  const started: DaemonNodeOptions[] = [];
  const called: string[] = [];
  const { peer, database } = make_peer(name, {
    addresses: () => control.addresses(),
    peer_fetch: (address, path, init) => (called.push(address), control.fetch(address, path, init)),
    quiet: () => !control.announces_on_network(),
  });
  const port = await free_port();
  const control = keep_listening_for_peers({
    peer: () => peer, app: "x-test", file, default_port: port, bonjour: () => ({ publish: vi.fn(), destroy: vi.fn() }),
    start_node: (options) => (started.push(options), start_daemon_node({ ...options, host: "127.0.0.1", ...(quiet ? {} : { local_discovery: false, open_router_port: false }) })),
  });
  stops.push(() => control.stop());
  await control.start();
  return { peer, control, database, file, port, started, called };
}

const files_in = (database: SqlDatabase) => (database.prepare("SELECT file FROM covers ORDER BY id").all() as { file: string }[]).map((row) => row.file);

// ── Tests ────────────────────────────────────────────────────────────────────

describe("a device kept quiet on the local network", () => {
  it.each(["the quiet one", "the other"])("is linked by an address typed on %s, then reached at it, and its choice stays its own", async (typed_on) => {
    const quiet = await start_computer("Desktop", true);
    const other = await start_computer("Laptop", false);
    const [asking, asked] = typed_on === "the quiet one" ? [quiet, other] : [other, quiet];

    await asking.peer.start_linking(`127.0.0.1:${asked.port}`);
    const [request] = asked.peer.get_status().links!;
    asked.peer.answer_link(request!.id);
    await vi.waitFor(() => {
      expect(asking.peer.get_status().links![0]!.code).not.toBeNull();
      expect(asked.peer.get_status().links![0]!.code).toEqual(asking.peer.get_status().links![0]!.code);
    }, waiting);
    asking.peer.accept_link(request!.id);
    asked.peer.accept_link(request!.id);
    await vi.waitFor(() => {
      expect(asking.peer.get_status().peers).toHaveLength(1);
      expect(asked.peer.get_status().peers).toHaveLength(1);
    }, waiting);
    // The one that typed the address calls the other; on loopback the other is told no address to call back.
    asking.called.splice(0);
    quiet.database.prepare("INSERT INTO covers VALUES ('c1', 'from the quiet one')").run();
    other.database.prepare("INSERT INTO covers VALUES ('c2', 'from the other')").run();
    await vi.waitFor(async () => {
      await asking.peer.sync_now();
      for (const { database } of [quiet, other]) expect(files_in(database)).toEqual(["from the quiet one", "from the other"]);
    }, waiting);

    expect(asking.called.some((address) => address.startsWith(`/ip4/127.0.0.1/tcp/${asked.port}/`))).toBe(true);
    expect(quiet.started).toEqual([expect.objectContaining({ local_discovery: false, open_router_port: false })]);
    expect(quiet.peer.get_status()).toMatchObject({ quiet: true });
    // The other device never hears of the choice.
    expect(other.control.announces_on_network()).toBe(true);
    expect(existsSync(other.file)).toBe(false);
  }, 60_000);

  it("reaches a quiet phone through a quiet computer that relays for it", async () => {
    const desktop = await start_computer("Desktop", true);
    const laptop = await start_computer("Laptop", true);
    let mesh: PhoneMesh | null = null;
    const plugin = { discover: vi.fn(async () => {}), stop_discovering: vi.fn(async () => {}), addListener: vi.fn(async () => ({ remove: async () => {} })) };
    const phone = make_peer("Phone", { device_kind: "phone", addresses: () => mesh?.addresses() ?? [], peer_fetch: (address, path, init) => mesh!.fetch(address, path, init) });
    mesh = phone_mesh({ app: "x-test", peer: () => phone.peer, plugin: plugin as unknown as LanDiscoveryPlugin, look_on_network: false, key: () => generateKeyPair("Ed25519") });
    stops.push(() => mesh!.stop());
    await mesh.start();

    // The phone knows the desktop's addresses, as from its code, and is reached through it from then on.
    await phone.peer.pair_device(desktop.peer.create_pairing_code().code);
    await vi.waitFor(() => expect(mesh!.addresses()[0]).toContain(`/p2p/${desktop.control.methods.get_peer_listening().peer_id}/p2p-circuit/`), waiting);
    await laptop.peer.pair_device(phone.peer.create_pairing_code().code);
    laptop.called.splice(0);
    phone.database.prepare("INSERT INTO covers VALUES ('c1', 'from the phone')").run();
    await laptop.peer.sync_now();

    expect(files_in(laptop.database)).toEqual(["from the phone"]);
    expect(laptop.called.some((address) => address.includes("/p2p-circuit/") && address.includes(mesh!.peer_id()))).toBe(true);
    expect(plugin.discover).not.toHaveBeenCalled();
  }, 60_000);
});
