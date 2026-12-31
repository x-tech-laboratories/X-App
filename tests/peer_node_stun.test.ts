// Whether a daemon's sync node asks a STUN server for its own address when it dials or is dialled over WebRTC-Direct, read
// from the log of the native WebRTC library, which names each STUN server a connection is about to ask.

import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type * as NodeDatachannel from "node-datachannel";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { start_daemon_node, type DaemonNode } from "../src/peer_node.ts";

// ── Setup ────────────────────────────────────────────────────────────────────

// The one copy of the native library that the WebRTC transport itself uses.
const native_webrtc = createRequire(createRequire(import.meta.url).resolve("@libp2p/webrtc"))("node-datachannel") as typeof NodeDatachannel;

const log_lines: string[] = [];
const stun_servers_used = () => log_lines.flatMap((line) => /Using STUN server "?([^"\s]+)/.exec(line)?.[1] ?? []);

beforeAll(() => native_webrtc.initLogger("Info", (_level, message) => void log_lines.push(message)));
beforeEach(() => void log_lines.splice(0));

const nodes: DaemonNode[] = [];
afterEach(async () => {
  await Promise.all(nodes.splice(0).map((node) => node.stop()));
});

// A daemon on loopback that answers each call with the bytes it was sent.
async function start_echoing_daemon(port: number | null): Promise<DaemonNode> {
  const node = await start_daemon_node({
    app: "x-test", key_file: join(mkdtempSync(join(tmpdir(), "peer-node-stun-")), "key"), port, host: "127.0.0.1",
    local_discovery: false, open_router_port: false, webrtc_direct: true,
    answerer: { hello: () => ({ app: "x-test", device: "D", public_key: "K", name: "D" }), answer: async ({ body }) => ({ status: 200, body }), is_known: () => true },
  });
  nodes.push(node);
  return node;
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("STUN servers and a daemon's sync node", () => {
  it("are named in the native library's log when a connection is given one", async () => {
    const connection = new native_webrtc.PeerConnection("with a server", { iceServers: ["stun:127.0.0.1:9"] });
    connection.createDataChannel("any");

    await vi.waitFor(() => expect(stun_servers_used()).toContain("127.0.0.1:9"));
    connection.close();
  });

  it("are asked by neither side when one daemon calls another over WebRTC-Direct", async () => {
    const listening = await start_echoing_daemon(0);
    const calling = await start_echoing_daemon(null);
    const address = listening.addresses().find((each) => each.includes("/webrtc-direct/"))!;

    const answer = await calling.fetch(address, "sync/peer", { method: "POST", headers: { "x-sync-device": "KNOWN" }, body: "over WebRTC-Direct", signal: AbortSignal.timeout(20_000) });

    expect(await answer.text()).toBe("over WebRTC-Direct");
    expect(stun_servers_used()).toEqual([]);
  }, 30_000);
});
