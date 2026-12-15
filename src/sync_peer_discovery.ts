// Servers of an app announcing where their sign-in is on the local network by mDNS, on bonjour-service, for a device's
// sign-in to offer. Devices themselves find each other through their libp2p nodes (peer_node), not here.

// ── Imports ──────────────────────────────────────────────────────────────────

import { Bonjour, type Service } from "bonjour-service";

import { is_https_or_loopback, type FoundServer } from "./sync_protocol.ts";

// Only servers announcing an https sign-in are offered.
function is_https(address: string): boolean {
  try {
    return is_https_or_loopback(address);
  } catch {
    return false;
  }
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
