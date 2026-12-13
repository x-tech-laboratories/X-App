// A phone as a full member of the mesh: it answers other devices on a port of its own while the app is open, announces
// itself on the local network, and finds the app's other devices and servers there, through X-App's XLibsPeerListener
// plugin (a small HTTP listener and Android's NsdManager). Every call is sealed between the two devices by the sync
// peer, so plain http is safe on the network, as between any two devices.

// ── Imports ──────────────────────────────────────────────────────────────────

import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

import type { SyncPeer } from "./sync_peer.ts";
import { peer_device_header, peer_key_header, type FoundServer } from "./sync_protocol.ts";
import { from_base64, to_base64 } from "./sync_seal.ts";

// ── Plugin ───────────────────────────────────────────────────────────────────

export interface PeerRequestEvent {
  id: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

export interface FoundServiceEvent {
  name: string;
  type: string;
  host?: string;
  port?: number;
  txt?: Record<string, string>;
}

export interface PeerListenerPlugin {
  start: (options: { port: number }) => Promise<{ port: number; addresses: string[] }>;
  stop: () => Promise<void>;
  addresses: () => Promise<{ addresses: string[] }>;
  reply: (options: { id: number; status: number; body: string; base64: boolean; content_type: string }) => Promise<void>;
  announce: (options: { name: string; type: string; port: number; txt: Record<string, string> }) => Promise<void>;
  unannounce: () => Promise<void>;
  discover: (options: { types: string[] }) => Promise<void>;
  stop_discovering: () => Promise<void>;
  addListener(event: "request", listener: (event: PeerRequestEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: "found" | "lost", listener: (event: FoundServiceEvent) => void): Promise<PluginListenerHandle>;
}

export const peer_listener_plugin = registerPlugin<PeerListenerPlugin>("XLibsPeerListener");

// The DNS-SD types desktops announce through bonjour as "x-sync" and "x-app-server".
const sync_type = "_x-sync._tcp";
const server_type = "_x-app-server._tcp";

// ── Mesh ─────────────────────────────────────────────────────────────────────

export interface PhoneMeshOptions {
  app: string;
  peer: () => Pick<SyncPeer, "device" | "answer" | "hello" | "found_address">;
  // The port it asks for; another is used when that one is taken.
  port: number;
  plugin?: PeerListenerPlugin;
}

export interface PhoneMesh {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  // Where other devices reach this phone, once it listens.
  addresses: () => string[];
  // Reads the phone's addresses again, such as after it moved to another network.
  refresh: () => Promise<void>;
  // The app's servers announcing themselves on this network.
  found_servers: () => FoundServer[];
}

export function phone_mesh(options: PhoneMeshOptions): PhoneMesh {
  const plugin = options.plugin ?? peer_listener_plugin;
  let reached_at: string[] = [];
  let listening = false;
  const servers = new Map<string, FoundServer>();
  let handles: Promise<PluginListenerHandle>[] = [];

  const reply = (id: number, status: number, body: Uint8Array | string, content_type: string) =>
    plugin.reply(typeof body === "string" ? { id, status, body, base64: false, content_type } : { id, status, body: to_base64(body), base64: true, content_type });

  async function answer(request: PeerRequestEvent): Promise<void> {
    const path = request.path.split("?")[0]!;
    try {
      if (request.method === "GET" && path.endsWith("/sync/peer/hello")) {
        return void (await reply(request.id, 200, JSON.stringify(options.peer().hello()), "application/json"));
      }
      const device = request.headers[peer_device_header];
      if (request.method !== "POST" || !path.endsWith("/sync/peer") || !device) {
        return void (await reply(request.id, 404, "not found", "text/plain; charset=utf-8"));
      }
      const key = request.headers[peer_key_header];
      const answered = await options.peer().answer({ device, ...(key ? { key } : {}), body: from_base64(request.body) });
      await reply(request.id, answered.status, answered.body, typeof answered.body === "string" ? "text/plain; charset=utf-8" : "application/octet-stream");
    } catch (error) {
      await reply(request.id, 500, error instanceof Error ? error.message : String(error), "text/plain; charset=utf-8").catch(() => {});
    }
  }

  function found(service: FoundServiceEvent): void {
    if (!service.host || !service.port) return;
    const txt = service.txt ?? {};
    if (txt.app !== options.app) return;
    const host = service.host.includes(":") ? `[${service.host}]` : service.host;
    if (service.type.includes("x-app-server")) {
      if (typeof txt.address === "string" && /^https?:\/\//.test(txt.address)) servers.set(service.name, { name: service.name, address: txt.address });
      return;
    }
    if (service.type.includes("x-sync") && txt.device && txt.device !== options.peer().device) {
      options.peer().found_address(txt.device, `http://${host}:${service.port}/`);
    }
  }

  return {
    async start() {
      handles = [
        plugin.addListener("request", (request) => void answer(request)),
        plugin.addListener("found", found),
        plugin.addListener("lost", (service) => void servers.delete(service.name)),
      ];
      const settled = await Promise.allSettled(handles);
      const refused = settled.find((each) => each.status === "rejected");
      if (refused) throw refused.reason;
      const opened = await plugin.start({ port: options.port });
      reached_at = opened.addresses;
      listening = true;
      const device = options.peer().device;
      await plugin.announce({ name: `${options.app}-${device}`, type: sync_type, port: opened.port, txt: { app: options.app, device } });
      await plugin.discover({ types: [sync_type, server_type] });
    },
    async stop() {
      await Promise.allSettled([plugin.stop_discovering(), plugin.unannounce(), plugin.stop()]);
      for (const handle of handles) void handle.then((each) => each.remove(), () => {});
      handles = [];
      reached_at = [];
      listening = false;
    },
    addresses: () => reached_at,
    async refresh() {
      if (listening) reached_at = (await plugin.addresses()).addresses;
    },
    found_servers: () => [...servers.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}
