// POST /api/outside: a browser's request to the outside sites its app names, sent on by the server and streamed back.

// ── Imports ──────────────────────────────────────────────────────────────────

import { PassThrough, Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { FastifyInstance } from "fastify";

import { bytes_of_base64, DROPPED_HEADERS, headers_frame, is_outside_request, NULL_BODY_STATUSES, outside_route, status_header, status_text_header, with_site_headers, type OutsideSites } from "./outside_fetch.ts";
import { fetch_within_policy, is_allowed_url, is_refusal, type HeaderList, type Refusal } from "../electron/fetch.ts";
import { guarded_fetch, NotPublicAddress, public_addresses, type GuardOptions } from "../server/address_guard.ts";

// ── Addresses ────────────────────────────────────────────────────────────────

// Each hop's host must lead only to public addresses, unless the app allows private ones on purpose.
function address_check(sites: OutsideSites, guard: GuardOptions): (url: URL) => Promise<Refusal | null> {
  return async (url) => {
    if (sites.allow_private_addresses) return null;
    try {
      await public_addresses(url.hostname, guard);
      return null;
    } catch (error) {
      // A host that cannot be found is left for the connection to say so.
      return error instanceof NotPublicAddress ? { code: 403, refused: error.message } : null;
    }
  };
}

// ── Server ───────────────────────────────────────────────────────────────────

// POST <prefix>/outside: sends the posted request on to the site and streams its answer back, its status in the
// x-outside- headers and its headers in a frame at the start of the body; refuses any URL outside the sites.
// A host's addresses are checked as each hop is sent and again as it connects; `guard` is for tests, such as a resolver.
export function register_outside_route(api: FastifyInstance, sites: OutsideSites, send?: typeof fetch, guard: GuardOptions = {}): void {
  const reach = sites.allow_private_addresses ? { ...guard, allow_address: () => true } : guard;
  const sender = send ?? guarded_fetch(reach);
  const check_hop = address_check(sites, guard);
  api.post(outside_route, async (request, reply) => {
    const outside = request.body;
    if (!is_outside_request(outside)) return reply.code(400).type("text/plain").send("A request needs a url, a method and a list of headers.");
    if (!is_allowed_url(outside.url, { hosts: sites.hosts })) return reply.code(403).type("text/plain").send(`Fetching ${outside.url} is not allowed.`);
    const controller = new AbortController();
    // The answer closing before it is finished means the browser left; the request's own close comes once its body is read.
    reply.raw.on("close", () => !reply.raw.writableFinished && controller.abort());
    let response: Response | Refusal;
    try {
      response = await fetch_within_policy(sender, { hosts: sites.hosts }, {
        url: outside.url,
        method: outside.method,
        headers: with_site_headers(outside.headers, sites),
        ...(outside.body === undefined ? {} : { body: bytes_of_base64(outside.body) }),
      }, { signal: controller.signal, check_hop });
    } catch (error) {
      if (error instanceof NotPublicAddress) return reply.code(403).type("text/plain").send(error.message);
      return reply.code(502).type("text/plain").send(`Could not reach ${new URL(outside.url).host}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (is_refusal(response)) return reply.code(response.code).type("text/plain").send(response.refused);
    const headers: HeaderList = [];
    response.headers.forEach((value, name) => {
      if (!DROPPED_HEADERS.has(name)) headers.push([name, value]);
    });
    reply
      .header(status_header, String(response.status))
      .header(status_text_header, encodeURIComponent(response.statusText))
      .header("cache-control", "no-store")
      .type("application/octet-stream");
    const has_body = response.body !== null && !NULL_BODY_STATUSES.has(response.status) && outside.method !== "HEAD";
    if (!has_body) return reply.send(Buffer.from(headers_frame(headers)));
    // The browser leaving mid-answer, such as a player dropping a segment, ends the answer quietly rather than as an error.
    const body = Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>);
    const answer = new PassThrough();
    answer.write(headers_frame(headers));
    body.on("error", (error) => (controller.signal.aborted ? answer.end() : answer.destroy(error)));
    body.pipe(answer);
    return reply.send(answer);
  });
}
