// A daemon's libp2p node, which carries sync between daemons in place of the https port: it listens on TCP for other
// daemons and on WebRTC-Direct for phones, whose page cannot open a TCP socket or trust a self-signed certificate but can
// check the daemon's by the hash in its address. It finds the app's other daemons on the local network by mDNS, opens a
// port on the router where UPnP allows, relays for devices that cannot be reached themselves (a phone, or a computer
// behind a strict NAT), and upgrades a relayed connection to a direct one where a hole can be punched. Its peer ID comes
// from a key made once and kept beside the data, so other devices keep knowing it across restarts.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createSocket } from "node:dgram";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { X509Certificate } from "node:crypto";
import { dirname } from "node:path";

import { autoNAT } from "@libp2p/autonat";
import { circuitRelayServer, circuitRelayTransport } from "@libp2p/circuit-relay-v2";
import { generateKeyPair, privateKeyFromProtobuf, privateKeyToProtobuf } from "@libp2p/crypto/keys";
import { dcutr } from "@libp2p/dcutr";
import { identify, identifyPush } from "@libp2p/identify";
import type { Libp2p, Listener, PrivateKey, Transport } from "@libp2p/interface";
import { mdns } from "@libp2p/mdns";
import { noise } from "@libp2p/noise";
import { ping } from "@libp2p/ping";
import { tcp } from "@libp2p/tcp";
import type { TransportCertificate } from "@libp2p/webrtc";
import { yamux } from "@libp2p/yamux";
import { createLibp2p } from "libp2p";
import { base64url } from "multiformats/bases/base64";
import { sha256 } from "multiformats/hashes/sha2";

import { make_web_ui_certificate } from "./web_ui_certificate.ts";
import type { OpenWire } from "./device_streams.ts";
import { is_phone_node } from "./phone_daemon_start.ts";

import { serve_wire, wire_fetch, wire_stream, type WireAnswerer, type WireFetch } from "./peer_wire.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface DaemonNodeOptions {
  app: string;
  // Whether it dials and listens on WebRTC-Direct too; unless set, everywhere but on a phone and where the native addon it needs does not load.
  webrtc_direct?: boolean;
  // Where the node's key is kept, such as "<profile>/sync-peer-key"; made the first time.
  key_file: string;
  // The port other devices connect to, on TCP and UDP alike, or null to only reach out.
  port: number | null;
  // The interface it listens on; every one unless set, such as "127.0.0.1" in a test.
  host?: string;
  answerer: WireAnswerer;
  // Runs for each of the app's daemons found on the local network, with its addresses, and for each device that
  // connected to this one and cannot be reached directly, such as a phone, with the address it is reached at here.
  on_found?: (addresses: string[]) => void;
  // Runs when such a connected device's last connection closes, with its peer ID.
  on_lost?: (peer_id: string) => void;
  // Finds daemons on the local network, and opens a port on the router; both on unless set to false.
  local_discovery?: boolean;
  open_router_port?: boolean;
}

export interface DaemonNode {
  peer_id: string;
  // Where other devices reach this one, each ending in its peer ID; none while it only reaches out.
  addresses: () => string[];
  fetch: WireFetch;
  // Opens a stream's wire to a device at a multiaddr.
  open_wire: OpenWire;
  stop: () => Promise<void>;
}

// ── Key ──────────────────────────────────────────────────────────────────────

// The node's key from its file, or a new one kept only its owner can read.
export async function read_or_make_node_key(file: string): Promise<PrivateKey> {
  if (existsSync(file)) return privateKeyFromProtobuf(readFileSync(file));
  const key = await generateKeyPair("Ed25519");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, privateKeyToProtobuf(key), { mode: 0o600 });
  chmodSync(file, 0o600);
  return key;
}

// ── Node ─────────────────────────────────────────────────────────────────────

// Loopback and link-local addresses only reach this computer or its own link, so they are left out of what others are told.
function is_reachable_elsewhere(address: string): boolean {
  return !/^\/ip4\/127\.|^\/ip6\/::1\/|^\/ip6\/fe80/i.test(address);
}

// Throws when another program holds the port on TCP or UDP. libp2p does not release a WebRTC-Direct UDP port it opened
// when another of its listeners fails, so the port is checked before the node opens anything.
async function check_port_free(host: string, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, host, () => server.close(() => resolve()));
  });
  await new Promise<void>((resolve, reject) => {
    const socket = createSocket("udp4");
    socket.once("error", (error) => (socket.close(), reject(error)));
    socket.bind(port, host, () => socket.close(() => resolve()));
  });
}

// A table of sockets under /proc/net, one line each; empty where it is missing or may not be read, as in an Android app.
function read_socket_table(file: string): string[] {
  try {
    return readFileSync(file, "utf8").split("\n").slice(1);
  } catch {
    return [];
  }
}

// Which of TCP and UDP this process itself still has bound on the port, read from /proc; none where /proc cannot tell.
export function held_by_this_process(port: number, proc = "/proc"): ("tcp" | "udp")[] {
  let descriptors: string[];
  try {
    descriptors = readdirSync(`${proc}/self/fd`);
  } catch {
    return [];
  }
  // The inodes of this process's sockets; a descriptor closed while being read is skipped.
  const owned = new Set<string>();
  for (const name of descriptors) {
    try {
      const inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(`${proc}/self/fd/${name}`))?.[1];
      if (inode) owned.add(inode);
    } catch {
      continue;
    }
  }
  const held: ("tcp" | "udp")[] = [];
  for (const protocol of ["tcp", "udp"] as const) {
    const lines = [`${proc}/net/${protocol}`, `${proc}/net/${protocol}6`].flatMap(read_socket_table);
    // Each line: slot, local address:port in hex, remote address, state, queues, timers, uid, timeout, inode.
    const bound = lines.some((line) => {
      const fields = line.trim().split(/\s+/);
      return fields.length > 9 && parseInt(fields[1]!.split(":").pop()!, 16) === port && owned.has(fields[9]!);
    });
    if (bound) held.push(protocol);
  }
  return held;
}

// Why node-datachannel's native addon does not load here, such as on 32-bit ARM Linux, in one line, or null when it does or cannot be looked up.
function why_addon_does_not_load(): string | null {
  let require_from_transport: NodeJS.Require;
  try {
    require_from_transport = createRequire(createRequire(import.meta.url).resolve("@libp2p/webrtc"));
  } catch {
    return null;
  }
  try {
    require_from_transport("node-datachannel");
    return null;
  } catch (failure) {
    return (failure instanceof Error ? failure.message : String(failure)).split("\n")[0]!;
  }
}

// The WebRTC transport's module, or null, said in the log, where its native addon does not load; any other failure is thrown.
async function load_webrtc_where_it_runs(app: string) {
  try {
    return await import("@libp2p/webrtc");
  } catch (failure) {
    const reason = why_addon_does_not_load();
    if (reason === null) throw failure;
    console.warn(`${app} sync node runs without WebRTC-Direct, so other devices connect to it over TCP only: ${reason}`);
    return null;
  }
}

// The native close of each WebRTC-Direct socket a stopped node left open, kept so the socket is not garbage collected either.
const closes_left_undone = new Set<() => Promise<void>>();

// The WebRTC-Direct transport with listeners that leave their native socket open when they close. Closing it crashes the
// process at the next STUN request to its port, until node-datachannel has libdatachannel 0.24.7; left open, a closed
// listener refuses each request. The open socket keeps the process running, so a program ends with process.exit.
function without_native_close<Components>(make_transport: (components: Components) => Transport): (components: Components) => Transport {
  return (components) => {
    const transport = make_transport(components);
    const create_listener = transport.createListener.bind(transport);
    transport.createListener = (options) => {
      const listener = create_listener(options) as Listener & { stunServer?: { close: () => Promise<void> } };
      const listen = listener.listen.bind(listener);
      listener.listen = async (address) => {
        await listen(address);
        const socket = listener.stunServer!;
        const close = socket.close;
        socket.close = async () => void closes_left_undone.add(close);
      };
      return listener;
    };
    return transport;
  };
}

export async function start_daemon_node(options: DaemonNodeOptions): Promise<DaemonNode> {
  const privateKey = await read_or_make_node_key(options.key_file);
  const host = options.host ?? "0.0.0.0";
  if (options.port !== null && options.port !== 0) {
    // node-datachannel keeps a stopped node's WebRTC-Direct UDP socket until the process ends, so that fails at once.
    if (held_by_this_process(options.port).includes("udp")) throw new Error(`port ${options.port} is still held by this process's earlier sync node, whose WebRTC-Direct socket is only freed when the process ends`);
    await check_port_free(host, options.port);
  }
  // A phone never loads the native addon, a computer goes without it where it does not load, and a caller that asks for WebRTC-Direct gets it or an error.
  const wanted = options.webrtc_direct ?? !is_phone_node();
  const webrtc_module = !wanted ? null : options.webrtc_direct ? await import("@libp2p/webrtc") : await load_webrtc_where_it_runs(options.app);
  const webrtc_direct = webrtc_module !== null;
  const listen = options.port === null ? [] : [
    `/ip4/${host}/tcp/${options.port}`,
    ...(webrtc_direct ? [`/ip4/${host}/udp/${options.port}/webrtc-direct`] : []),
    ...(options.host === undefined ? [`/ip6/::/tcp/${options.port}`, ...(webrtc_direct ? [`/ip6/::/udp/${options.port}/webrtc-direct`] : [])] : []),
  ];
  // A phone opens no router port; loaded only where used, as its SSDP library reads a package.json no bundle carries.
  const upnp = options.port !== null && options.open_router_port !== false && !is_phone_node() ? (await import("@libp2p/upnp-nat")).uPnPNAT() : null;
  // The empty list keeps the transport from asking its default public STUN servers, which WebRTC-Direct does not need as the address dialled is known.
  const webrtc = webrtc_module ? [without_native_close(webrtc_module.webRTCDirect({ certificate: await kept_webrtc_certificate(`${options.key_file}.webrtc.json`), rtcConfiguration: { iceServers: [] } }))] : [];
  const local_discovery = options.local_discovery !== false;
  // Made stopped and then started, so a listen that fails (a port another program holds) stops whatever the node had
  // opened already, rather than leaving its other sockets bound.
  const node: Libp2p = await createLibp2p({
    start: false,
    privateKey,
    addresses: { listen },
    transports: [tcp(), ...webrtc, circuitRelayTransport()],
    connectionEncrypters: [noise()],
    streamMuxers: [yamux()],
    peerDiscovery: local_discovery ? [mdns({ serviceTag: `_${options.app}._udp.local` })] : [],
    services: {
      identify: identify(),
      // A phone tells this node its relayed address once it holds a reservation here, so the address it is listed at follows.
      identifyPush: identifyPush(),
      ping: ping(),
      autoNAT: autoNAT(),
      dcutr: dcutr(),
      // Relaying carries sync for a phone or a computer no one can reach, so it is not held to the default byte limit.
      relay: circuitRelayServer({ reservations: { applyDefaultLimit: false } }),
      ...(upnp ? { upnp } : {}),
    },
  });
  try {
    await node.start();
  } catch (error) {
    await Promise.resolve(node.stop()).catch(() => {});
    throw error;
  }
  if (options.on_found) {
    const on_found = options.on_found;
    node.addEventListener("peer:discovery", (event) => {
      const id = event.detail.id.toString();
      const addresses = event.detail.multiaddrs.map((address) => (address.toString().includes("/p2p/") ? address.toString() : `${address.toString()}/p2p/${id}`));
      if (addresses.length > 0) on_found(addresses.filter(is_reachable_elsewhere));
    });
    // A phone never announces itself, so it is found by connecting: a device listening on no direct address is reported
    // at its relayed address through this node once it holds a reservation here, at the one it connected from until
    // then. A call to either goes over the connection it keeps open. A daemon listens directly and is found by mDNS.
    const connected = new Set<string>();
    node.addEventListener("peer:identify", (event) => {
      const id = event.detail.peerId.toString();
      const listening = event.detail.listenAddrs.map((address) => address.toString());
      if (listening.some((address) => !address.includes("/p2p-circuit") && !address.endsWith("/webrtc"))) return;
      const relayed = listening.find((address) => address.includes(`/p2p/${node.peerId.toString()}/p2p-circuit`) && !address.includes("/webrtc/") && !address.endsWith("/webrtc"));
      const address = relayed ?? event.detail.connection.remoteAddr.toString();
      connected.add(id);
      on_found([address.endsWith(`/p2p/${id}`) ? address : `${address}/p2p/${id}`]);
    });
    node.addEventListener("peer:disconnect", (event) => {
      if (connected.delete(event.detail.toString())) options.on_lost?.(event.detail.toString());
    });
  }
  const stop_serving = await serve_wire(node, options.app, options.answerer);
  return {
    peer_id: node.peerId.toString(),
    // A node kept to one interface, such as loopback in a test, tells others that interface's addresses as they are.
    addresses: () => node.getMultiaddrs().map((address) => address.toString()).filter((address) => options.host !== undefined || is_reachable_elsewhere(address)),
    fetch: wire_fetch(node, options.app),
    open_wire: wire_stream(node, options.app),
    stop: async () => {
      await stop_serving();
      await node.stop();
      if (options.port === null || options.port === 0) return;
      const held = held_by_this_process(options.port);
      if (held.length > 0) console.warn(`${options.app} sync node stopped, but this process still holds port ${options.port} on ${held.join(" and ")} until it ends`);
    },
  };
}

// The WebRTC-Direct certificate, made once for ten years and kept beside the node's key. Its hash is part of every
// WebRTC-Direct address, so one made fresh at each start would leave phones holding addresses that no longer work.
export async function kept_webrtc_certificate(file: string): Promise<TransportCertificate> {
  if (existsSync(file)) {
    const kept = JSON.parse(readFileSync(file, "utf8")) as TransportCertificate;
    if (kept.privateKey && kept.pem && kept.certhash) return kept;
  }
  const made = await make_web_ui_certificate("webrtc-direct", { dns: [], ip: [] });
  const der = new Uint8Array(new X509Certificate(made.cert).raw);
  const certificate: TransportCertificate = { privateKey: made.key, pem: made.cert, certhash: base64url.encode((await sha256.digest(der)).bytes) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(certificate), { mode: 0o600 });
  chmodSync(file, 0o600);
  return certificate;
}
