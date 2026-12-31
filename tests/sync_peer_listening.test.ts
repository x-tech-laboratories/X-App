import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { DaemonNodeOptions } from "../src/peer_node.ts";
import type { SyncPeer } from "../src/sync_peer.ts";
import { keep_listening_for_peers } from "../src/sync_peer_listening.ts";

function setup(listen_fails: boolean | number = false, fixed_port?: number, extra: { restart?: () => void; wait_for_port_ms?: number; announce_on_network?: boolean } = {}) {
  const file = join(mkdtempSync(join(tmpdir(), "x-libs-listening-")), "profile", "sync-listening.json");
  const stopped = vi.fn(async () => {});
  const start_node = vi.fn(async ({ port }: DaemonNodeOptions) => {
    // A number fails that many times, as a port the daemon being replaced still holds.
    if (typeof listen_fails === "number" ? listen_fails-- > 0 : listen_fails && port !== null) throw new Error(`listen EADDRINUSE: address already in use :::${port}`);
    return {
      peer_id: "12D3KooWTest",
      addresses: () => (port === null ? [] : [`/ip4/192.168.1.5/tcp/${port}/p2p/12D3KooWTest`, `/ip4/192.168.1.5/udp/${port}/webrtc-direct/certhash/uEiAbc/p2p/12D3KooWTest`]),
      fetch: vi.fn(async () => new Response("ok")),
      open_wire: vi.fn(async () => { throw new Error("no wire"); }),
      stop: stopped,
    };
  });
  const found_peer = vi.fn();
  const lost_peer = vi.fn();
  const peer = { device: "ME", found_peer, lost_peer } as unknown as SyncPeer;
  const published: unknown[] = [];
  const bonjour = () => ({ publish: vi.fn((service: unknown) => (published.push(service), {}) as never), destroy: vi.fn() });
  const control = keep_listening_for_peers({ peer: () => peer, app: "x-test", file, default_port: 3920, start_node, bonjour, ...(fixed_port !== undefined ? { fixed_port } : {}), ...extra });
  return { file, control, start_node, stopped, found_peer, lost_peer, published };
}

describe("keep_listening_for_peers", () => {
  it("is on before anyone chose, listens on the port with a key beside the setting, and tells phones its WebRTC-Direct address", async () => {
    const { file, control, start_node, published } = setup();
    await control.start();
    expect(control.methods.get_peer_listening()).toMatchObject({ on: true, port: 3920, peer_id: "12D3KooWTest", error: "" });
    expect(control.addresses()[0]).toBe("/ip4/192.168.1.5/tcp/3920/p2p/12D3KooWTest");
    expect(published).toEqual([{ name: "x-test-12D3KooWTest".replace("12D3KooWTest", "12D3KooWTest".slice(-12)), type: "x-test-sync", protocol: "udp", port: 3920, txt: { app: "x-test", webrtc: "/ip4/192.168.1.5/udp/3920/webrtc-direct/certhash/uEiAbc/p2p/12D3KooWTest" } }]);
    expect(start_node).toHaveBeenCalledWith(expect.objectContaining({ app: "x-test", port: 3920, key_file: join(dirname(file), "sync-peer-key") }));
    await control.stop();
  });

  it("told not to announce, tells phones nothing, starts a node without mDNS or UPnP, and stays so when its port changes", async () => {
    const { control, start_node, published } = setup(false, undefined, { announce_on_network: false });
    await control.start();
    await control.methods.set_peer_listening(true, 4000);

    expect(published).toEqual([]);
    expect(start_node.mock.calls.map(([options]) => [options.port, options.local_discovery, options.open_router_port])).toEqual([[3920, false, false], [4000, false, false]]);
    expect(control.addresses()[0]).toBe("/ip4/192.168.1.5/tcp/4000/p2p/12D3KooWTest");
    await control.stop();
  });

  it("told not to announce, stays silent when its port is taken and it only reaches out", async () => {
    const { control, start_node, published } = setup(true, undefined, { announce_on_network: false });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await control.start();
    logged.mockRestore();

    expect(start_node).toHaveBeenLastCalledWith(expect.objectContaining({ port: null, local_discovery: false, open_router_port: false }));
    expect(published).toEqual([]);
    await control.stop();
  });

  it.each([true, undefined])("announces and leaves the node's mDNS and UPnP on when announce_on_network is %s", async (announce_on_network) => {
    const { control, start_node, published } = setup(false, undefined, announce_on_network === undefined ? {} : { announce_on_network });
    await control.start();

    expect(published).toHaveLength(1);
    expect(start_node.mock.calls[0]![0].local_discovery).toBeUndefined();
    expect(start_node.mock.calls[0]![0].open_router_port).toBeUndefined();
    await control.stop();
  });

  it("only reaches out once turned off, and hands devices found on the network to the sync peer", async () => {
    const { file, control, start_node, found_peer, lost_peer } = setup();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ on: false, port: 3920 }));
    await control.start();
    expect(control.methods.get_peer_listening()).toEqual({ on: false, port: 3920, port_fixed: false, addresses: [], peer_id: "12D3KooWTest", error: "" });
    expect(start_node).toHaveBeenCalledWith(expect.objectContaining({ port: null }));
    start_node.mock.calls[0]![0].on_found!(["/ip4/192.168.1.7/tcp/3920/p2p/12D3KooWOther"]);
    expect(found_peer).toHaveBeenCalledWith(["/ip4/192.168.1.7/tcp/3920/p2p/12D3KooWOther"]);
    start_node.mock.calls[0]![0].on_lost!("12D3KooWPhone");
    expect(lost_peer).toHaveBeenCalledWith("12D3KooWPhone");
  });

  it("listens on a port the system set over a saved one, says so, and refuses another while still turning off", async () => {
    const { file, control, start_node } = setup(false, 23920);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ on: true, port: 3920 }));
    await control.start();
    expect(start_node).toHaveBeenLastCalledWith(expect.objectContaining({ port: 23920 }));
    expect(control.methods.get_peer_listening()).toMatchObject({ on: true, port: 23920, port_fixed: true });
    await expect(control.methods.set_peer_listening(true, 4000)).rejects.toThrow("the port is set by the system to 23920");
    await control.methods.set_peer_listening(true, 23920);
    expect((await control.methods.set_peer_listening(false)).on).toBe(false);
    expect(control.methods.get_peer_listening()).toMatchObject({ on: false, port: 23920, port_fixed: true });
    await control.stop();
  });

  it("moves the port and stops listening when turned off, keeping the choice", async () => {
    const { file, control, start_node, stopped } = setup();
    await control.methods.set_peer_listening(true);
    await control.methods.set_peer_listening(true, 4000);
    expect(start_node).toHaveBeenLastCalledWith(expect.objectContaining({ port: 4000 }));
    expect(stopped).toHaveBeenCalledTimes(1);
    const later = keep_listening_for_peers({ peer: () => ({}) as SyncPeer, app: "x-test", file, default_port: 3920 });
    expect(later.methods.get_peer_listening().port).toBe(4000);
    await control.methods.set_peer_listening(false);
    expect(control.addresses()).toEqual([]);
    await control.stop();
  });

  it("reports a port it cannot open and still reaches out, refuses a port out of range, and reads a damaged file as on", async () => {
    const { file, control, start_node } = setup(true);
    const state = await control.methods.set_peer_listening(true);
    expect(state.error).toContain("EADDRINUSE");
    expect(start_node).toHaveBeenLastCalledWith(expect.objectContaining({ port: null }));
    await expect(control.methods.set_peer_listening(true, 70000)).rejects.toThrow("1024 to 65535");
    writeFileSync(file, "not json");
    expect(control.methods.get_peer_listening()).toMatchObject({ on: true, port: 3920 });
  });

  it("starts the process again to apply a change, answering first with what it starts on", async () => {
    const restart = vi.fn();
    const { file, control, start_node } = setup(false, undefined, { restart });
    await control.start();
    const answered = await control.methods.set_peer_listening(true, 4000);
    expect(answered).toMatchObject({ on: true, port: 4000, restarting: true, addresses: [] });
    expect(control.methods.get_peer_listening().restarting).toBe(true);
    expect(start_node).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(restart).toHaveBeenCalledTimes(1);
    expect(keep_listening_for_peers({ peer: () => ({}) as SyncPeer, app: "x-test", file, default_port: 3920 }).methods.get_peer_listening().port).toBe(4000);
    await control.stop();
  });

  it("does not wait for a port this process itself still holds, and says in the log that it is not listening", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "x-libs-listening-")), "profile", "sync-listening.json");
    const start_node = vi.fn(async ({ port }: DaemonNodeOptions) => {
      if (port !== null) throw new Error(`port ${port} is still held by this process's earlier sync node, whose WebRTC-Direct socket is only freed when the process ends`);
      return { peer_id: "12D3KooWTest", addresses: () => [], fetch: vi.fn(async () => new Response("ok")), open_wire: vi.fn(async () => { throw new Error("no wire"); }), stop: vi.fn(async () => {}) };
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const peer = { device: "ME", found_peer: vi.fn(), lost_peer: vi.fn() } as unknown as SyncPeer;
    const control = keep_listening_for_peers({ peer: () => peer, app: "x-test", file, default_port: 3920, start_node, wait_for_port_ms: 5000 });
    const started = Date.now();
    await control.start();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(start_node.mock.calls.map(([options]) => options.port)).toEqual([3920, null]);
    expect(control.methods.get_peer_listening().error).toContain("still held by this process");
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("x-test sync node is not listening on port 3920"));
    logged.mockRestore();
    await control.stop();
  });

  it("waits at the start for a port another process holds a moment longer", async () => {
    const { control, start_node } = setup(2, undefined, { wait_for_port_ms: 5000 });
    await control.start();
    expect(start_node).toHaveBeenCalledTimes(3);
    expect(control.methods.get_peer_listening()).toMatchObject({ on: true, port: 3920, error: "" });
    await control.stop();
  });
});

describe("the saved choice to stay quiet on the local network", () => {
  const save = (file: string, text: string) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as unknown;

  it("off, starts a node without mDNS or a router port and announces nothing for phones", async () => {
    const { file, control, start_node, published } = setup();
    save(file, JSON.stringify({ announce_on_network: false }));
    await control.start();

    expect(control.announces_on_network()).toBe(false);
    expect(start_node.mock.calls.map(([options]) => [options.port, options.local_discovery, options.open_router_port])).toEqual([[3920, false, false]]);
    expect(published).toEqual([]);
    await control.stop();
  });

  it("is applied at once, and kept with the port when either changes and by a later start", async () => {
    const { file, control, start_node, published } = setup();
    await control.start();
    expect(existsSync(file)).toBe(false);

    await control.set_announce_on_network(false);
    await control.methods.set_peer_listening(true, 4000);
    expect(start_node.mock.calls.map(([options]) => [options.port, options.local_discovery, options.open_router_port])).toEqual([[3920, undefined, undefined], [3920, false, false], [4000, false, false]]);
    expect(published).toHaveLength(1);
    expect(read(file)).toEqual({ announce_on_network: false, on: true, port: 4000 });
    const later = keep_listening_for_peers({ peer: () => ({}) as SyncPeer, app: "x-test", file, default_port: 3920 });
    expect(later.announces_on_network()).toBe(false);

    await control.set_announce_on_network(true);
    expect(start_node.mock.lastCall![0]).not.toHaveProperty("local_discovery");
    expect(start_node.mock.lastCall![0]).not.toHaveProperty("open_router_port");
    expect(published).toHaveLength(2);
    expect(read(file)).toEqual({ announce_on_network: true, on: true, port: 4000 });
    await control.stop();
  });

  it.each(["not json", "null", "{}", '{"announce_on_network":"false"}', '{"announce_on_network":0}'])("reads as on from a file holding %s", async (text) => {
    const { file, control, published } = setup();
    save(file, text);
    await control.start();

    expect(control.announces_on_network()).toBe(true);
    expect(published).toHaveLength(1);
    await control.stop();
  });

  it.each([true, false])("gives way to %s from the host, such as a server's config", async (announce_on_network) => {
    const { file, control, published } = setup(false, undefined, { announce_on_network });
    save(file, JSON.stringify({ announce_on_network: !announce_on_network }));
    await control.start();

    expect(control.announces_on_network()).toBe(announce_on_network);
    expect(published).toHaveLength(announce_on_network ? 1 : 0);
    await control.stop();
  });

  it("starts the process again to apply a change, and not when nothing changes", async () => {
    const restart = vi.fn();
    const { file, control, start_node } = setup(false, undefined, { restart });
    await control.start();
    await control.set_announce_on_network(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(restart).not.toHaveBeenCalled();

    await control.set_announce_on_network(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(restart).toHaveBeenCalledTimes(1);
    expect(start_node).toHaveBeenCalledTimes(1);
    expect(read(file)).toEqual({ announce_on_network: false });
    await control.stop();
  });

  it("changed while the node starts, ends with what was chosen last", async () => {
    const { control, start_node, stopped, published } = setup();
    await Promise.all([control.start(), control.set_announce_on_network(false), control.set_announce_on_network(true), control.set_announce_on_network(false)]);

    expect(start_node.mock.lastCall![0]).toMatchObject({ local_discovery: false, open_router_port: false });
    expect(stopped).toHaveBeenCalledTimes(start_node.mock.calls.length - 1);
    expect(published).toEqual([]);
    await control.stop();
  });
});
