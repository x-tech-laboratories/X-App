// POST /api/outside: a browser's request to the outside sites its app names, sent on by the server and streamed back.

// ── Imports ──────────────────────────────────────────────────────────────────

import { PassThrough, Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { FastifyInstance } from "fastify";

import { bytes_of_base64, DROPPED_HEADERS, headers_frame, is_outside_request, NULL_BODY_STATUSES, outside_route, status_header, status_text_header, with_site_headers, type OutsideSites } from "./outside_fetch.ts";
import { is_allowed_url, type HeaderList } from "../electron/fetch.ts";

// ── Server ───────────────────────────────────────────────────────────────────

// POST <prefix>/outside: sends the posted request on to the site and streams its answer back, its status in the
// x-outside- headers and its headers in a frame at the start of the body; refuses any URL outside the sites.
export function register_outside_route(api: FastifyInstance, sites: OutsideSites, send: typeof fetch = fetch): void {
  api.post(outside_route, async (request, reply) => {
    const outside = request.body;
    if (!is_outside_request(outside)) return reply.code(400).type("text/plain").send("A request needs a url, a method and a list of headers.");
    if (!is_allowed_url(outside.url, { hosts: sites.hosts })) return reply.code(403).type("text/plain").send(`Fetching ${outside.url} is not allowed.`);
    const controller = new AbortController();
    // The answer closing before it is finished means the browser left; the request's own close comes once its body is read.
    reply.raw.on("close", () => !reply.raw.writableFinished && controller.abort());
    let response: Response;
    try {
      response = await send(outside.url, {
        method: outside.method,
        headers: with_site_headers(outside.headers, sites),
        ...(outside.body === undefined ? {} : { body: bytes_of_base64(outside.body) }),
        signal: controller.signal,
      });
    } catch (error) {
      return reply.code(502).type("text/plain").send(`Could not reach ${new URL(outside.url).host}: ${error instanceof Error ? error.message : String(error)}`);
    }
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
