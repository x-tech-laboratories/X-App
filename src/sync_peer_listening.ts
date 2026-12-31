// A desktop daemon's "Let other devices connect": on unless the user turns it off, since devices form a mesh in which
// any member may pass a link request or changes on. Sync with other daemons runs over the daemon's libp2p node
// (peer_node): with the setting on, the node listens on the port, on TCP for daemons and WebRTC-Direct for phones, and
// relays for devices no one can reach; off, it only reaches out. Either way it finds the app's other daemons on the
// local network by mDNS, unless announce_on_network is false, set by the host or by the user. The node's peer ID, made
// once from a key kept beside the data, is what the Sync section shows for the other device's user to check. The
// settings belong to this computer, so they are kept in a file beside the database, never synced.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { Bonjour } from "bonjour-service";

import type { StreamWire } from "./device_streams.ts";
import { start_daemon_node, type DaemonNode } from "./peer_node.ts";
import type { SyncPeer } from "./sync_peer.ts";
import type { PeerListening, PeerListeningMethods } from "./sync_protocol.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface PeerListeningOptions {
  // The sync peer, asked for only once the node starts, since the peer itself asks this for its addresses.
  peer: () => SyncPeer;
  app: string;
  // The JSON file, such as "<profile>/sync-listening.json".
  file: string;
  default_port: number;
  // A port the system set, such as <PREFIX>_PEER_PORT from NixOS: it wins over the saved one and the page can't change it.
  fixed_port?: number;
  // False leaves out all that is said or looked for on the local network: mDNS, the announcement for phones and UPnP.
  // Set, it wins over the saved choice, as a server's config does; the user's own choice, on until turned off, unless set.
  announce_on_network?: boolean;
  // Where the node's key is kept, "sync-peer-key" beside the setting's file unless set.
  key_file?: string;
  // How long a start waits for a port held a moment longer, such as by the daemon this one replaces; 0 unless set.
  wait_for_port_ms?: number;
  // Starts the process again to apply a change, freeing a WebRTC-Direct socket; applied in place unless set.
  restart?: () => void;
  // A test hands in its own; the real ones unless set.
  start_node?: typeof start_daemon_node;
  bonjour?: () => Pick<Bonjour, "publish" | "destroy">;
}

interface SavedListening {
  on: boolean;
  port: number;
}

export type PeerListeningControl = ReturnType<typeof keep_listening_for_peers>;

// ── The file ─────────────────────────────────────────────────────────────────

type ListeningFile = Partial<SavedListening & { announce_on_network: boolean }>;

// A missing or damaged file reads as empty, so each setting has its default.
export function read_listening_file(file: string): ListeningFile {
  try {
    return existsSync(file) ? ((JSON.parse(readFileSync(file, "utf8")) as ListeningFile | null) ?? {}) : {};
  } catch {
    return {};
  }
}

// Writes the settings given and leaves the others in the file as they are.
export function save_listening_file(file: string, changes: ListeningFile): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...read_listening_file(file), ...changes }, null, 2));
}

// ── Listening ────────────────────────────────────────────────────────────────

export function keep_listening_for_peers(options: PeerListeningOptions) {
  const start_node = options.start_node ?? start_daemon_node;
  const key_file = options.key_file ?? join(dirname(options.file), "sync-peer-key");
  let node: DaemonNode | null = null;
  let announcer: Pick<Bonjour, "publish" | "destroy"> | null = null;
  let error = "";
  // Set once a change has started the process again, so a read before it has gone says so.
  let restarting = false;

  // A missing or damaged file reads as on, on the default port; only a saved "off" keeps the port closed.
  // A port the system set wins over the saved one.
  function read_saved(): SavedListening {
    const saved = read_listening_file(options.file);
    const port = Number.isInteger(saved.port) && saved.port! > 0 && saved.port! < 65536 ? saved.port! : options.default_port;
    return { on: saved.on !== false, port: options.fixed_port ?? port };
  }

  // Whether this device shows itself and looks for others on the local network; only a plain "off" keeps it quiet.
  function announces_on_network(): boolean {
    return options.announce_on_network ?? read_listening_file(options.file).announce_on_network !== false;
  }

  async function close(): Promise<void> {
    announcer?.destroy();
    announcer = null;
    const stopping = node;
    node = null;
    await stopping?.stop();
  }

  // Starts the node as the setting says; a port that cannot be opened is reported, and the node then only reaches out.
  // A port in use is tried again until wait_ms has passed.
  async function apply(wait_ms = 0): Promise<void> {
    await close();
    const saved = read_saved();
    const quiet = !announces_on_network();
    error = "";
    const peer = options.peer();
    const base = { app: options.app, key_file, answerer: peer, on_found: (addresses: string[]) => peer.found_peer(addresses), on_lost: (peer_id: string) => peer.lost_peer(peer_id), ...(quiet ? { local_discovery: false, open_router_port: false } : {}) };
    const deadline = Date.now() + wait_ms;
    try {
      for (;;) {
        try {
          node = await start_node({ ...base, port: saved.on ? saved.port : null });
          break;
        } catch (failure) {
          if (!String(failure).includes("EADDRINUSE") || Date.now() >= deadline) throw failure;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
      if (saved.on) {
        console.error(`${options.app} sync node is not listening on port ${saved.port}, so other devices cannot connect to it: ${error}`);
        node = await start_node({ ...base, port: null });
      }
    }
    if (!quiet) announce_for_phones();
  }

  // One at a time, so a change made while the node starts ends with the node the newest settings ask for.
  let applying: Promise<void> = Promise.resolve();
  function apply_in_turn(wait_ms = 0): Promise<void> {
    applying = applying.catch(() => undefined).then(() => apply(wait_ms));
    return applying;
  }

  // Applies what was just saved: by starting the process again where the host does so, else in place.
  async function apply_change(): Promise<void> {
    if (!options.restart) return apply_in_turn();
    // Answered before the process goes, with what it starts again on.
    restarting = true;
    setTimeout(options.restart, 0);
  }

  async function set_announce_on_network(on: boolean): Promise<void> {
    if (on === announces_on_network()) return;
    save_listening_file(options.file, { announce_on_network: on });
    await apply_change();
  }

  // A phone finds daemons through Android's NsdManager, which keeps one value per TXT key and so loses all but one of
  // the addresses libp2p's own mDNS lists; this announces the one a phone can use, WebRTC-Direct on an IPv4 address.
  function announce_for_phones(): void {
    const webrtc = addresses().find((address) => address.startsWith("/ip4/") && address.includes("/webrtc-direct/"));
    if (!node || !webrtc) return;
    announcer = (options.bonjour ?? (() => new Bonjour()))();
    const port = Number(/\/udp\/(\d+)\//.exec(webrtc)![1]);
    announcer.publish({ name: `${options.app}-${node.peer_id.slice(-12)}`, type: `${options.app}-sync`, protocol: "udp", port, txt: { app: options.app, webrtc } });
  }

  function addresses(): string[] {
    return node?.addresses() ?? [];
  }

  // Calls to a device at a multiaddr, for the sync peer; refused while the node is starting or stopped.
  function fetch(address: string, path: string, init: RequestInit): Promise<Response> {
    if (node === null) return Promise.reject(new Error("this computer's sync node is not running"));
    return node.fetch(address, path, init);
  }

  // Opens a stream's wire to a device at a multiaddr, for the sync peer, as fetch does its calls.
  function open_wire(address: string, signal: AbortSignal): Promise<StreamWire> {
    if (node === null) return Promise.reject(new Error("this computer's sync node is not running"));
    return node.open_wire(address, signal);
  }

  function get_peer_listening(): PeerListening {
    const saved = read_saved();
    return { ...saved, port_fixed: options.fixed_port !== undefined, ...(restarting ? { restarting } : {}), addresses: addresses(), peer_id: node?.peer_id ?? "", error };
  }

  const methods: PeerListeningMethods = {
    get_peer_listening,
    set_peer_listening: async (on, port) => {
      const fixed = options.fixed_port;
      if (fixed !== undefined && port !== undefined && port !== fixed) throw new Error(`the port is set by the system to ${fixed}`);
      const next: SavedListening = { on, port: port ?? read_saved().port };
      // Below 1024 a port needs root, so only the registered and dynamic ports may be picked; the default sits in sync_port_range.
      if (!Number.isInteger(next.port) || next.port < 1024 || next.port > 65535) throw new Error("the port must be a whole number from 1024 to 65535");
      save_listening_file(options.file, next);
      await apply_change();
      return restarting ? { ...get_peer_listening(), addresses: [], error: "" } : get_peer_listening();
    },
  };

  return { start: () => apply_in_turn(options.wait_for_port_ms ?? 0), stop: close, addresses, fetch, open_wire, methods, announces_on_network, set_announce_on_network };
}
