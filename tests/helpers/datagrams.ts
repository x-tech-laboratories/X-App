// What a program run in a test says on the network over UDP: each port taken and each datagram, none of which leaves.

import { Socket as DatagramSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { vi } from "vitest";

// Records until vi.restoreAllMocks(). Port 0 is left out, as libp2p binds it only to find a free port for WebRTC-Direct,
// whose own sockets are node-datachannel's and do not pass here.
export function record_datagrams(): { sent: string[]; bound_ports: unknown[] } {
  const sent: string[] = [];
  const bound_ports: unknown[] = [];
  const bind = DatagramSocket.prototype.bind as (this: DatagramSocket, ...args: unknown[]) => DatagramSocket;
  vi.spyOn(DatagramSocket.prototype, "bind").mockImplementation(function (this: DatagramSocket, ...args: unknown[]) {
    const [first] = args;
    const port = typeof first === "object" && first !== null ? (first as { port?: number }).port : first;
    if (port !== 0) bound_ports.push(port);
    return bind.apply(this, args);
  });
  vi.spyOn(DatagramSocket.prototype, "send").mockImplementation((...args: unknown[]) => {
    sent.push(Buffer.from(args[0] as Uint8Array).toString("latin1"));
    const done = args.at(-1);
    if (typeof done === "function") queueMicrotask(() => done(null, 0));
  });
  return { sent, bound_ports };
}

// Long enough for each announcement and search to begin, as they all have in the tests where they are on.
export const announcements_begun = () => new Promise((resolve) => setTimeout(resolve, 1500));

// The sample app's service names as an mDNS packet holds them, each part after its length.
export const sign_in_service = "x-app-server\x04_tcp";
export const device_service = "_x-sample\x04_udp";
export const phone_service = "_x-sample-sync\x04_udp";

// A router is searched for on each address other devices could reach, so not where there is only loopback.
export const has_network = Object.values(networkInterfaces()).flat().some((each) => each && !each.internal && !/^(169\.254\.|fe80)/.test(each.address));
