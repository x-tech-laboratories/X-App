// Finding paired devices on the local network by mDNS, on bonjour-service, so a laptop that moved to another address or
// network is reached again without anyone typing it: each listening device announces its app and device id, and each
// device hands the addresses it hears of to its sync peer, which still only talks to devices it is paired with.

// ── Imports ──────────────────────────────────────────────────────────────────

import { Bonjour, type Service } from "bonjour-service";

import type { SyncPeer } from "./sync_peer.ts";
import { is_https_or_loopback, type FoundServer } from "./sync_protocol.ts";

// Only servers announcing an https sign-in are offered.
function is_https(address: string): boolean {
  try {
    return is_https_or_loopback(address);
  } catch {
    return false;
  }
}

// ── Discovery ────────────────────────────────────────────────────────────────

export const sync_service_type = "x-sync";

export interface PeerDiscoveryOptions {
  peer: Pick<SyncPeer, "device" | "found_address">;
  app: string;
  // The port this device answers other devices on; it only listens for others when unset.
  port?: number;
  // A test hands in its own; one on the local network unless set.
  bonjour?: Pick<Bonjour, "publish" | "find" | "destroy">;
}

export interface PeerDiscovery {
  stop: () => void;
}

// The address a found service answers at, preferring IPv4, which every device on a home network can reach.
export function address_of_service(service: Pick<Service, "addresses" | "port" | "referer">): string | null {
  const candidates = [...(service.addresses ?? []), ...(service.referer ? [service.referer.address] : [])];
  const chosen = candidates.find((address) => !address.includes(":")) ?? candidates.find((address) => !address.toLowerCase().startsWith("fe80"));
  if (!chosen) return null;
  // Every device answers others over https.
  return chosen.includes(":") ? `https://[${chosen}]:${service.port}/` : `https://${chosen}:${service.port}/`;
}

export function discover_peers(options: PeerDiscoveryOptions): PeerDiscovery {
  const bonjour = options.bonjour ?? new Bonjour();
  if (options.port !== undefined) {
    bonjour.publish({ name: `${options.app}-${options.peer.device}`, type: sync_service_type, port: options.port, txt: { app: options.app, device: options.peer.device } });
  }
  const browser = bonjour.find({ type: sync_service_type }, (service) => {
    const txt = (service.txt ?? {}) as { app?: unknown; device?: unknown };
    if (txt.app !== options.app || typeof txt.device !== "string" || txt.device === options.peer.device) return;
    const address = address_of_service(service);
    if (address) options.peer.found_address(txt.device, address);
  });
  return {
    stop: () => {
      browser.stop();
      bonjour.destroy();
    },
  };
}

// ── Servers ──────────────────────────────────────────────────────────────────

// A server announces where its sign-in is, so a device on the same network offers it instead of asking for the address.
export const server_service_type = "x-app-server";

export interface ServerAnnouncementOptions {
  app: string;
  // What the device offers it as, such as "X-Tasks server on nas".
  name: string;
  // Where its sign-in is, such as "https://tasks.example.org".
  address: string;
  // The port the server listens on, which mDNS carries beside the address.
  port: number;
  bonjour?: Pick<Bonjour, "publish" | "destroy">;
}

export function announce_server(options: ServerAnnouncementOptions): { stop: () => void } {
  const bonjour = options.bonjour ?? new Bonjour();
  bonjour.publish({ name: options.name, type: server_service_type, port: options.port, txt: { app: options.app, address: options.address } });
  return { stop: () => bonjour.destroy() };
}

// The sync address a server's config names, such as "https://tasks.example.org/api/", as the address its sign-in is at.
export function sign_in_address_of(sync_address: string): string {
  return sync_address.replace(/\/+$/, "").replace(/\/api$/, "");
}

export interface ServerFinderOptions {
  app: string;
  bonjour?: Pick<Bonjour, "find" | "destroy">;
}

// Listens for servers of the app while it runs; `list` gives those heard of and not since gone.
export function find_servers(options: ServerFinderOptions): { list: () => FoundServer[]; stop: () => void } {
  const bonjour = options.bonjour ?? new Bonjour();
  const found = new Map<string, FoundServer>();
  const browser = bonjour.find({ type: server_service_type });
  browser.on("up", (service: Service) => {
    const txt = (service.txt ?? {}) as { app?: unknown; address?: unknown };
    if (txt.app !== options.app || typeof txt.address !== "string" || !is_https(txt.address)) return;
    found.set(service.name, { name: service.name, address: txt.address });
  });
  browser.on("down", (service: Service) => void found.delete(service.name));
  return {
    list: () => [...found.values()].sort((a, b) => a.name.localeCompare(b.name)),
    stop: () => {
      browser.stop();
      bonjour.destroy();
    },
  };
}
