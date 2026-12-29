// A daemon's sync node where node-datachannel's native addon does not load, as on 32-bit ARM Linux, which has no build of
// it. The addon's own loader picks its build by process.arch, so naming a processor without one makes it fail for real.

import { mkdtempSync } from "node:fs";
import { registerHooks } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { start_daemon_node, type DaemonNodeOptions } from "../src/peer_node.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { create_sync_engine } from "../src/sync_engine.ts";
import { create_sync_peer, type SyncPeer } from "../src/sync_peer.ts";
import { keep_listening_for_peers, type PeerListeningControl } from "../src/sync_peer_listening.ts";
import type { PeerIdentity, PeerRecord } from "../src/sync_protocol.ts";
import { make_web_ui_certificate } from "../src/web_ui_certificate.ts";

// ── Setup ────────────────────────────────────────────────────────────────────

const real_arch = process.arch;
beforeAll(() => void Object.defineProperty(process, "arch", { value: "arm", configurable: true }));
afterAll(() => void Object.defineProperty(process, "arch", { value: real_arch, configurable: true }));

const controls: PeerListeningControl[] = [];
afterEach(async () => {
  await Promise.all(controls.splice(0).map((control) => control.stop()));
  vi.restoreAllMocks();
});

const engine = create_sync_engine({ tables: [{ name: "covers", key_columns: ["id"] }] });

async function free_port(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

// A device whose node its listening setting starts, as a desktop daemon's is, kept to loopback.
async function start_device(name: string) {
  const database: SqlDatabase = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE covers (id TEXT PRIMARY KEY, file TEXT NOT NULL)");
  engine.install(database);
  let identity: PeerIdentity | null = null;
  let peers: PeerRecord[] = [];
  const peer: SyncPeer = create_sync_peer({
    app: "x-test", engine, database: () => database, device_name: name,
    storage: {
      read_identity: () => identity, write_identity: (written) => void (identity = written),
      read_peers: () => peers, write_peers: (written) => void (peers = written), back_up_before_replace: () => {},
    },
    addresses: () => control.addresses(),
    peer_fetch: (address, path, init) => control.fetch(address, path, init),
  });
  const control = keep_listening_for_peers({
    peer: () => peer, app: "x-test", file: join(mkdtempSync(join(tmpdir(), "without-webrtc-")), "sync-listening.json"), default_port: await free_port(),
    start_node: (options) => start_daemon_node({ ...options, host: "127.0.0.1", local_discovery: false, open_router_port: false }),
  });
  controls.push(control);
  await control.start();
  return { peer, control, database };
}

// A node that only reaches out, started by itself.
function node_options(): DaemonNodeOptions {
  return {
    app: "x-test", key_file: join(mkdtempSync(join(tmpdir(), "without-webrtc-")), "key"), port: null, host: "127.0.0.1", local_discovery: false,
    answerer: { hello: () => ({ app: "x-test", device: "D", public_key: "K", name: "D" }), answer: async () => ({ status: 200, body: "" }) },
  };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("a daemon where WebRTC's native addon does not load", () => {
  it("starts listening on TCP alone, says so in one log line, and syncs", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

    const glass = await start_device("Glass");
    const lines = warned.mock.calls.map((call) => String(call[0]));
    const desktop = await start_device("Desktop");
    glass.database.prepare("INSERT INTO covers VALUES ('c1', 'from the glass')").run();
    await desktop.peer.pair_device(glass.peer.create_pairing_code().code);

    const listening = glass.control.methods.get_peer_listening();
    expect(listening).toMatchObject({ on: true, error: "" });
    expect(listening.addresses).toEqual([`/ip4/127.0.0.1/tcp/${listening.port}/p2p/${listening.peer_id}`]);
    expect(lines).toEqual([expect.stringMatching(/^x-test sync node runs without WebRTC-Direct, .*Unsupported platform\/architecture for node-datachannel: \w+ \(arm\)/)]);
    expect(desktop.database.prepare("SELECT * FROM covers").all()).toEqual([{ id: "c1", file: "from the glass" }]);
  }, 30_000);

  it("fails to start when the caller asked for WebRTC-Direct itself", async () => {
    await expect(start_daemon_node({ ...node_options(), webrtc_direct: true })).rejects.toThrow("node-datachannel");
  });

  it("fails with the addon's own error where the transport's folder cannot be found, as in a daemon bundled whole", async () => {
    const hooks = registerHooks({
      resolve: (specifier, context, next) => next(specifier === "@libp2p/webrtc" && context.conditions.includes("require") ? "not-installed" : specifier, context),
    });

    const failure = await start_daemon_node(node_options()).then(() => null, String);
    hooks.deregister();

    expect(failure).toContain("Unsupported platform/architecture for node-datachannel");
  });

  it("still makes the web UI's certificate, whose library is found through the WebRTC transport", async () => {
    expect((await make_web_ui_certificate("this computer", { dns: ["localhost"], ip: [] })).cert).toContain("BEGIN CERTIFICATE");
  });
});
