// A phone as a member of the mesh: the app's page runs a libp2p node of its own, which reaches the app's daemons over
// WebRTC-Direct (a page can neither open a TCP socket nor trust a self-signed certificate, and WebRTC-Direct checks the
// daemon by the certificate hash in its address), keeps a relay reservation on a daemon it reached, so other devices
// reach the phone through that daemon, and upgrades to a direct WebRTC connection where one can be made. The page
// cannot listen on a port or send mDNS itself, so X-App's XLibsPeerListener plugin finds the app's daemons and servers
// on the local network through Android's NsdManager and hands their addresses over. The node's peer ID comes from a
// key made once and kept in the page's storage.

// ── Imports ──────────────────────────────────────────────────────────────────

import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { circuitRelayTransport } from "@libp2p/circuit-relay-v2";
import { generateKeyPair, privateKeyFromProtobuf, privateKeyToProtobuf } from "@libp2p/crypto/keys";
import { identify, identifyPush } from "@libp2p/identify";
import type { Libp2p, PrivateKey } from "@libp2p/interface";
import { noise } from "@libp2p/noise";
import { ping } from "@libp2p/ping";
import { webRTC, webRTCDirect } from "@libp2p/webrtc";
import { yamux } from "@libp2p/yamux";
import { createLibp2p } from "libp2p";

import type { OpenWire } from "./device_streams.ts";
import { serve_wire, wire_fetch, wire_stream, type WireAnswerer, type WireFetch } from "./peer_wire.ts";
import type { SyncPeer } from "./sync_peer.ts";
import { is_peer_address, type FoundServer } from "./sync_protocol.ts";
import { from_base64, to_base64 } from "./sync_seal.ts";

// ── Plugin ───────────────────────────────────────────────────────────────────

export interface FoundServiceEvent {
  name: string;
  type: string;
  host?: string;
  port?: number;
  txt?: Record<string, string>;
}

// Finding services on the local network through NsdManager; the page cannot send mDNS itself.
export interface LanDiscoveryPlugin {
  discover: (options: { types: string[] }) => Promise<void>;
  stop_discovering: () => Promise<void>;
  addListener(event: "found" | "lost", listener: (event: FoundServiceEvent) => void): Promise<PluginListenerHandle>;
}

export const lan_discovery_plugin = registerPlugin<LanDiscoveryPlugin>("XLibsPeerListener");

// The DNS-SD type a daemon announces its WebRTC-Direct address as (sync_peer_listening), and a server's sign-in.
const daemon_type = (app: string) => `_${app}-sync._udp`;
const server_type = "_x-app-server._tcp";

// ── Node ─────────────────────────────────────────────────────────────────────

// The page's node: it dials daemons over WebRTC-Direct, takes calls relayed by a daemon it reached, and talks WebRTC
// directly once a relay has introduced it. A page keeps to its default of refusing private addresses unless told, so it
// is told to dial them: the app's daemons are on the home network.
export async function make_page_node(privateKey: PrivateKey): Promise<Libp2p> {
  return createLibp2p({
    privateKey,
    addresses: { listen: ["/p2p-circuit", "/webrtc"] },
    transports: [webRTCDirect(), webRTC(), circuitRelayTransport()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
    connectionGater: { denyDialMultiaddr: async () => false },
    // Identify push tells the daemons it is connected to of its relayed addresses once it holds a reservation.
    services: { identify: identify(), identifyPush: identifyPush(), ping: ping() },
  });
}

// The page's key, kept under "<app>-peer-key" so its peer ID stays the same; a missing or damaged one is made again.
export async function kept_page_key(app: string, storage: Pick<Storage, "getItem" | "setItem"> = localStorage): Promise<PrivateKey> {
  const name = `${app}-peer-key`;
  const saved = storage.getItem(name);
  if (saved) {
    try {
      return privateKeyFromProtobuf(from_base64(saved));
    } catch {
      // A damaged key is replaced below.
    }
  }
  const key = await generateKeyPair("Ed25519");
  storage.setItem(name, to_base64(privateKeyToProtobuf(key)));
  return key;
}

// ── Mesh ─────────────────────────────────────────────────────────────────────

export interface PhoneMeshOptions {
  app: string;
  peer: () => WireAnswerer & Pick<SyncPeer, "found_peer">;
  plugin?: LanDiscoveryPlugin;
  // False starts it without looking for daemons and servers on the local network.
  look_on_network?: boolean;
  // A test hands in its own; the page's kept key and node unless set.
  key?: () => Promise<PrivateKey>;
  make_node?: (key: PrivateKey) => Promise<Libp2p>;
}

export interface PhoneMesh {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  // Where other devices reach this phone: through the daemons it keeps a relay reservation on, once it has one.
  addresses: () => string[];
  // Looks for daemons and servers on the local network, or stops looking and forgets the servers found.
  set_look_on_network: (on: boolean) => Promise<void>;
  // The app's servers announcing themselves on this network.
  found_servers: () => FoundServer[];
  // The peer ID other devices know this phone by; empty before it started.
  peer_id: () => string;
  // Calls to a device at a multiaddr, for the sync peer.
  fetch: WireFetch;
  // Opens a stream's wire to a device at a multiaddr, for the sync peer.
  open_wire: OpenWire;
}

export function phone_mesh(options: PhoneMeshOptions): PhoneMesh {
  const plugin = options.plugin ?? lan_discovery_plugin;
  const servers = new Map<string, FoundServer>();
  let node: Libp2p | null = null;
  let call: WireFetch | null = null;
  let stop_serving: (() => Promise<void>) | null = null;
  let handles: Promise<PluginListenerHandle>[] = [];
  let looking = options.look_on_network !== false;
  // Settles once the node is up or failed to start, so a call made while the page starts waits for it.
  let started: Promise<void> | null = null;

  // A daemon's announcement carries the WebRTC-Direct address a page can dial in its TXT record.
  function found(service: FoundServiceEvent): void {
    if (!looking) return;
    const txt = service.txt ?? {};
    if (service.type.includes("x-app-server")) {
      if (txt.app === options.app && typeof txt.address === "string" && txt.address.startsWith("https://")) servers.set(service.name, { name: service.name, address: txt.address });
      return;
    }
    if (txt.app === options.app && typeof txt.webrtc === "string" && is_peer_address(txt.webrtc) && txt.webrtc.includes("/webrtc-direct/")) {
      options.peer().found_peer([txt.webrtc]);
    }
  }

  function remove_listeners(): void {
    for (const handle of handles) void handle.then((each) => each.remove(), () => {});
    handles = [];
  }

  const may_look = (): boolean => looking && node !== null;

  // Starts looking on the local network, unless it is to stay quiet, looks already or has no node to reach what it finds.
  async function look(): Promise<void> {
    if (!may_look() || handles.length > 0) return;
    handles = [plugin.addListener("found", found), plugin.addListener("lost", (service) => void servers.delete(service.name))];
    const settled = await Promise.allSettled(handles);
    const refused = settled.find((each) => each.status === "rejected");
    if (refused) {
      remove_listeners();
      throw refused.reason;
    }
    // Asked again, as it may have been told to stop while the listeners were added.
    if (may_look()) await plugin.discover({ types: [daemon_type(options.app), server_type] });
  }

  async function stop_looking(): Promise<void> {
    if (handles.length === 0) return;
    remove_listeners();
    servers.clear();
    await plugin.stop_discovering();
  }

  return {
    start() {
      started = (async () => {
        const key = await (options.key ?? (() => kept_page_key(options.app)))();
        node = await (options.make_node ?? make_page_node)(key);
        call = wire_fetch(node, options.app);
        stop_serving = await serve_wire(node, options.app, options.peer());
        await look();
      })();
      return started;
    },
    async stop() {
      await Promise.allSettled([stop_looking(), stop_serving?.()]);
      const stopping = node;
      node = null;
      call = null;
      await stopping?.stop();
    },
    async set_look_on_network(on) {
      looking = on;
      await (on ? look() : stop_looking());
    },
    // Relayed addresses only, as a page answers nothing directly until a relay has introduced the caller; the plain relayed
    // ones first, since a daemon has no browser WebRTC to take the others with.
    addresses: () => (node?.getMultiaddrs().map((address) => address.toString()).filter((address) => address.includes("/p2p-circuit")) ?? [])
      .sort((a, b) => Number(a.includes("/webrtc/")) - Number(b.includes("/webrtc/"))),
    found_servers: () => [...servers.values()].sort((a, b) => a.name.localeCompare(b.name)),
    peer_id: () => node?.peerId.toString() ?? "",
    fetch: async (address, path, init) => {
      await started?.catch(() => {});
      if (call === null) throw new Error("the phone's sync node is not running");
      return call(address, path, init);
    },
    open_wire: async (address, signal) => {
      await started?.catch(() => {});
      if (node === null) throw new Error("the phone's sync node is not running");
      return wire_stream(node, options.app)(address, signal);
    },
  };
}
