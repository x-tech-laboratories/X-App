// The listening half of a sync peer on Fastify: the one route other devices send their sealed calls to, under a server's
// prefix. Every call is sealed between the two devices, so the route needs no sign-in. A desktop daemon answers other
// devices through its libp2p node instead (peer_node).

// ── Imports ──────────────────────────────────────────────────────────────────

import type { FastifyInstance } from "fastify";

import type { SyncPeer } from "../sync_peer.ts";
import { peer_device_header, peer_key_header, sync_hello_path, sync_peer_path } from "../sync_protocol.ts";
import { send_text } from "./replies.ts";

// ── Routes ───────────────────────────────────────────────────────────────────

// The headers a phone's page sends with its calls, for an app that registers its own open CORS.
export const sync_peer_headers = [peer_device_header, peer_key_header];

export interface SyncPeerRoutesOptions {
  // A device sending every row it holds needs room; 256 MiB unless set.
  body_limit?: number;
}

// Served at "/sync/peer" under the plugin's prefix, so an address such as "https://tasks.example.org/api/" reaches it.
export function register_sync_peer_routes(app: FastifyInstance, peer: SyncPeer, options: SyncPeerRoutesOptions = {}): void {
  const body_limit = options.body_limit ?? 256 * 1024 * 1024;
  if (!app.hasContentTypeParser("application/octet-stream")) {
    app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: body_limit }, (_request, body, done) => done(null, body));
  }

  // Who answers here, without a seal, so a device not in the group yet can seal its first call to this one.
  app.get(`/${sync_hello_path}`, async () => peer.hello());

  app.post(`/${sync_peer_path}`, { bodyLimit: body_limit }, async (request, reply) => {
    const device = request.headers[peer_device_header];
    const key = request.headers[peer_key_header];
    if (typeof device !== "string" || !Buffer.isBuffer(request.body)) return send_text(reply, 400, "send a sealed call as application/octet-stream");
    const answered = await peer.answer({ device, key: typeof key === "string" ? key : undefined, body: new Uint8Array(request.body) });
    if (typeof answered.body === "string") return send_text(reply, answered.status, answered.body);
    return reply.code(answered.status).header("content-type", "application/octet-stream").send(Buffer.from(answered.body));
  });
}
