// The sync calls between daemons carried over libp2p instead of https. Each call is one stream on the app's own protocol:
// the caller writes a head (method, path and headers) and a body, each a length-prefixed frame, and reads the answer's
// head (status and content type) and body the same way. The streams are already encrypted end to end by Noise, and every
// call inside is sealed with the device keys besides, as it was over https, so a relay that carries one reads nothing.
// It is the same in a daemon and a phone's page; which transports a node has is up to whoever makes it.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { Connection, Libp2p, Stream } from "@libp2p/interface";
import { lpStream } from "@libp2p/utils";
import { multiaddr } from "@multiformats/multiaddr";

import { DeviceStreamError, longest_stream_frame, type OpenWire, type StreamWire } from "./device_streams.ts";
import type { PeerReply, PeerRequest } from "./sync_peer.ts";
import { peer_device_header, peer_id_of, peer_key_header, sync_hello_path, sync_peer_path, wire_peer_header, type PeerHello } from "./sync_protocol.ts";

export { is_peer_address, peer_id_of } from "./sync_protocol.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

interface WireHead {
  method: string;
  path: string;
  headers: Record<string, string>;
}

interface WireAnswerHead {
  status: number;
  content_type: string;
}

// What a node answers: the same two calls the https routes served.
export interface WireAnswerer {
  hello: () => PeerHello;
  answer: (request: PeerRequest) => Promise<PeerReply>;
  // Answers a stream another device opened, to its end; a node without it takes none.
  answer_stream?: (wire: StreamWire) => Promise<void>;
}

// Sends one call to a peer at a multiaddr and answers what came back as a fetch Response, so the sync peer reads it as before.
export type WireFetch = (address: string, path: string, init: RequestInit) => Promise<Response>;

// ── Settings ─────────────────────────────────────────────────────────────────

// A file sent with a call can be large; this matches the https listener's body limit.
const longest_frame_bytes = 256 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Each app speaks its own protocol, so two apps' daemons on one computer never take each other's calls.
export function sync_wire_protocol(app: string): string {
  return `/x-app/${app}/sync/1.0.0`;
}

// Live streams between devices have a protocol of their own, so a device older than them refuses one at once.
export function stream_wire_protocol(app: string): string {
  return `/x-app/${app}/stream/1.0.0`;
}

// How many streams one device may have open here at a time.
const most_streams_in = 32;

// ── Answering ────────────────────────────────────────────────────────────────

// Answers the app's calls arriving on the node; returns how to stop.
export async function serve_wire(node: Libp2p, app: string, answerer: WireAnswerer): Promise<() => Promise<void>> {
  const protocol = sync_wire_protocol(app);
  await node.handle(protocol, async (stream) => {
    const frames = lpStream(stream, { maxDataLength: longest_frame_bytes });
    let reply: { status: number; content_type: string; body: Uint8Array };
    try {
      const head = JSON.parse(decoder.decode((await frames.read()).subarray())) as WireHead;
      const body = (await frames.read()).subarray();
      reply = await answer_call(answerer, head, body);
    } catch (error) {
      reply = text_reply(400, error instanceof Error ? error.message : String(error));
    }
    const head: WireAnswerHead = { status: reply.status, content_type: reply.content_type };
    await frames.write(encoder.encode(JSON.stringify(head)));
    await frames.write(reply.body);
    await stream.close();
  }, { runOnLimitedConnection: true });
  const { answer_stream } = answerer;
  const stream_protocol = stream_wire_protocol(app);
  if (answer_stream) await node.handle(stream_protocol, (stream) => answer_stream(wire_over(stream)), { runOnLimitedConnection: true, maxInboundStreams: most_streams_in });
  return async () => {
    await node.unhandle(protocol);
    if (answer_stream) await node.unhandle(stream_protocol);
  };
}

function text_reply(status: number, text: string) {
  return { status, content_type: "text/plain; charset=utf-8", body: encoder.encode(text) };
}

async function answer_call(answerer: WireAnswerer, head: WireHead, body: Uint8Array) {
  const path = head.path.replace(/^\/+/, "");
  if (head.method === "GET" && path === sync_hello_path) {
    return { status: 200, content_type: "application/json", body: encoder.encode(JSON.stringify(answerer.hello())) };
  }
  if (head.method === "POST" && path === sync_peer_path) {
    const device = head.headers[peer_device_header];
    if (typeof device !== "string") return text_reply(400, "send a sealed call with the device it comes from");
    const key = head.headers[peer_key_header];
    const answered = await answerer.answer({ device, ...(typeof key === "string" ? { key } : {}), body });
    if (typeof answered.body === "string") return text_reply(answered.status, answered.body);
    return { status: answered.status, content_type: "application/octet-stream", body: answered.body };
  }
  return text_reply(404, `nothing answers ${head.method} ${path}`);
}

// ── Calling ──────────────────────────────────────────────────────────────────

// A fetch that reaches a peer by its multiaddr over the node, for the sync peer's calls.
export function wire_fetch(node: Libp2p, app: string): WireFetch {
  const protocol = sync_wire_protocol(app);
  return async (address, path, init) => {
    const signal = init.signal ?? undefined;
    // An address with no peer ID, such as "/ip4/192.168.1.5/tcp/23928" a user typed, is dialled as it is: Noise tells
    // whose node answered during the handshake, and the answer says so, for the caller to keep the whole address.
    const { stream, connection } = await dial_protocol(node, address, protocol, signal);
    try {
      const frames = lpStream(stream, { maxDataLength: longest_frame_bytes });
      const head: WireHead = { method: init.method ?? "GET", path, headers: plain_headers(init.headers) };
      await frames.write(encoder.encode(JSON.stringify(head)), signal ? { signal } : {});
      await frames.write(body_bytes(init.body), signal ? { signal } : {});
      const answer = JSON.parse(decoder.decode((await frames.read(signal ? { signal } : {})).subarray())) as WireAnswerHead;
      const body = (await frames.read(signal ? { signal } : {})).subarray();
      const headers: Record<string, string> = { "content-type": answer.content_type, ...(connection ? { [wire_peer_header]: connection.remotePeer.toString() } : {}) };
      return new Response(answer.status === 204 ? null : (body as Uint8Array<ArrayBuffer>), { status: answer.status, headers });
    } finally {
      await stream.close().catch(() => stream.abort(new Error("closed")));
    }
  };
}

async function dial_protocol(node: Libp2p, address: string, protocol: string, signal?: AbortSignal): Promise<{ stream: Stream; connection: Connection | null }> {
  const options = { ...(signal ? { signal } : {}), runOnLimitedConnection: true };
  const target = multiaddr(address);
  const connection = peer_id_of(address) === null ? await node.dial(target, options) : null;
  const stream = connection ? await connection.newStream(protocol, options) : await node.dialProtocol(target, protocol, options);
  return { stream, connection };
}

// ── Streams ──────────────────────────────────────────────────────────────────

// Opens a stream's wire to a peer by its multiaddr over the node, on a connection already open when there is one.
export function wire_stream(node: Libp2p, app: string): OpenWire {
  return async (address, signal) => {
    try {
      return wire_over((await dial_protocol(node, address, stream_wire_protocol(app), signal)).stream);
    } catch (error) {
      if (error instanceof Error && error.name === "UnsupportedProtocolError") throw new DeviceStreamError("refused", "The other device runs an older version of the app, which takes no streams; update it.");
      throw error;
    }
  };
}

// A libp2p stream as whole frames; the credit in device_streams keeps what waits unread well under the buffer's bound.
function wire_over(stream: Stream): StreamWire {
  const frames = lpStream(stream, { maxDataLength: longest_stream_frame });
  return {
    read: async () => (await frames.read()).subarray(),
    write: (frame) => frames.write(frame),
    close: () => stream.close({ signal: AbortSignal.timeout(5000) }),
    abort: (reason) => stream.abort(reason),
  };
}

function plain_headers(headers: RequestInit["headers"]): Record<string, string> {
  if (!headers) return {};
  return Object.fromEntries(new Headers(headers).entries());
}

function body_bytes(body: RequestInit["body"]): Uint8Array {
  if (body === null || body === undefined) return new Uint8Array();
  if (typeof body === "string") return encoder.encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  throw new Error("a sync call's body is bytes or text");
}
