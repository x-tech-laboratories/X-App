// POST /api/outside: a browser's request to the outside sites its app names, sent on by the server and streamed back.

// ── Imports ──────────────────────────────────────────────────────────────────

import { PassThrough, Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { FastifyInstance } from "fastify";

import { bytes_of_base64, DROPPED_HEADERS, headers_frame, is_outside_request, NULL_BODY_STATUSES, outside_route, status_header, status_text_header, with_site_headers, type OutsideSites } from "./outside_fetch.ts";
import { is_allowed_url, type HeaderList } from "../electron/fetch.ts";

// ── Redirects ────────────────────────────────────────────────────────────────

// Redirects are followed here, each checked like the first URL, so none takes the server outside the sites or into its own network.
const most_redirects = 20;
const redirect_statuses = new Set([301, 302, 303, 307, 308]);
// The headers that describe a body, dropped with it when a redirect turns the request into a GET.
const body_headers = new Set(["content-encoding", "content-language", "content-location", "content-type", "content-length"]);
// The headers that carry credentials, which a redirect to another origin does not take along, as Node's fetch does.
const credential_headers = new Set(["authorization", "cookie", "proxy-authorization"]);

interface SiteRequest {
  url: string;
  method: string;
  headers: HeaderList;
  body?: Uint8Array<ArrayBuffer>;
}

interface Refusal {
  code: number;
  refused: string;
}

// The site's answer after any redirects within the sites, or why the server stopped following them.
async function send_within_sites(send: typeof fetch, sites: OutsideSites, first: SiteRequest, signal: AbortSignal): Promise<Response | Refusal> {
  let { url, method, headers, body } = first;
  for (let redirects = 0; ; redirects++) {
    const response = await send(url, { method, headers, ...(body === undefined ? {} : { body }), signal, redirect: "manual" });
    const location = response.headers.get("location");
    if (!redirect_statuses.has(response.status) || location === null) return response;
    await response.body?.cancel().catch(() => {});
    if (redirects === most_redirects) return { code: 502, refused: `${new URL(first.url).host} redirected more than ${most_redirects} times.` };
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      return { code: 502, refused: `${new URL(url).host} redirected to an address that is not one.` };
    }
    if (!is_allowed_url(next.href, { hosts: sites.hosts })) return { code: 403, refused: `${new URL(url).host} redirected to ${next.href}, which is not allowed.` };
    // As fetch does: a 303, or a 301 or 302 after a POST, goes on as a GET without the body; another origin gets no credentials.
    if ((response.status === 303 && method !== "GET" && method !== "HEAD") || ((response.status === 301 || response.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
      headers = headers.filter(([name]) => !body_headers.has(name.toLowerCase()));
    }
    if (next.origin !== new URL(url).origin) headers = headers.filter(([name]) => !credential_headers.has(name.toLowerCase()));
    url = next.href;
  }
}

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
    let response: Response | Refusal;
    try {
      response = await send_within_sites(send, sites, {
        url: outside.url,
        method: outside.method,
        headers: with_site_headers(outside.headers, sites),
        ...(outside.body === undefined ? {} : { body: bytes_of_base64(outside.body) }),
      }, controller.signal);
    } catch (error) {
      return reply.code(502).type("text/plain").send(`Could not reach ${new URL(outside.url).host}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if ("refused" in response) return reply.code(response.code).type("text/plain").send(response.refused);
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
