// The page's requests to the outside sites an app names, such as a video site's API, which a browser's cross-origin
// rules would block: the desktop app sends them from its main process, a browser through its server's signed-in route,
// and a phone with Android's own HTTP. Each host sets the site's own headers last, such as an Origin the site insists
// on, which a page cannot set itself.

// ── Imports ──────────────────────────────────────────────────────────────────

import { fetch_within_policy, is_allowed_url, is_refusal, type HeaderList } from "../electron/fetch.ts";

// ── Sites ────────────────────────────────────────────────────────────────────

export interface OutsideSites {
  // Host names the page may reach, where "*.example.com" stands for every subdomain of example.com; https only.
  hosts: readonly string[];
  // Headers set on every request over whatever the page gave, such as { Origin: "https://www.example.com" }.
  headers?: Readonly<Record<string, string>>;
  // Lets the server's route reach a listed host that leads to a loopback, private or link-local address, on purpose.
  allow_private_addresses?: boolean;
}

// The page's headers with the sites' own set over them.
export function with_site_headers(headers: HeaderList, sites: OutsideSites): HeaderList {
  const pinned = Object.entries(sites.headers ?? {});
  const names = new Set(pinned.map(([name]) => name.toLowerCase()));
  return [...headers.filter(([name]) => !names.has(name.toLowerCase())), ...pinned];
}

// ── Envelope ─────────────────────────────────────────────────────────────────

// A request as a browser posts it to its server, its body in base64.
export interface OutsideRequest {
  url: string;
  method: string;
  headers: HeaderList;
  body?: string;
}

// The server's route under /api, and where a page posts to it.
export const outside_route = "/outside";
export const outside_path = "api/outside";

// The site's own status travels in these, so it is never taken for the server's own. Its headers travel in a frame at
// the start of the body, never as a header of their own: a site's headers run to kilobytes, past what a proxy in front
// of the server (nginx's 4 to 8 KB) takes in the header block.
export const status_header = "x-outside-status";
export const status_text_header = "x-outside-status-text";

// The headers' frame: their JSON's length in 4 bytes, big-endian, then the JSON.
export function headers_frame(headers: HeaderList): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(headers));
  const frame = new Uint8Array(4 + json.length);
  new DataView(frame.buffer).setUint32(0, json.length);
  frame.set(json, 4);
  return frame;
}

// The headers' frame read off the start of a body, and the rest of the body streaming on behind it.
export async function read_headers_frame(body: ReadableStream<Uint8Array>): Promise<{ headers: HeaderList; rest: ReadableStream<Uint8Array> }> {
  const reader = body.getReader();
  let held = new Uint8Array(0);
  const take = async (length: number): Promise<void> => {
    while (held.length < length) {
      const { done, value } = await reader.read();
      if (done) throw new TypeError("The server's answer ended before the site's headers.");
      const next = new Uint8Array(held.length + value.length);
      next.set(held);
      next.set(value, held.length);
      held = next;
    }
  };
  await take(4);
  const length = new DataView(held.buffer, held.byteOffset, 4).getUint32(0);
  await take(4 + length);
  const headers = JSON.parse(new TextDecoder().decode(held.subarray(4, 4 + length))) as HeaderList;
  const left = held.subarray(4 + length);
  const rest = new ReadableStream<Uint8Array>({
    start(controller) {
      if (left.length > 0) controller.enqueue(left);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return { headers, rest };
}

export const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

// The body arrives unpacked, so the headers describing the packed body go.
export const DROPPED_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

export function is_outside_request(value: unknown): value is OutsideRequest {
  const request = value as Partial<OutsideRequest> | null;
  return (
    typeof request?.url === "string" &&
    typeof request.method === "string" &&
    Array.isArray(request.headers) &&
    request.headers.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((part) => typeof part === "string")) &&
    (request.body === undefined || typeof request.body === "string")
  );
}

export function bytes_of_base64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function base64_of_bytes(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

// ── Page ─────────────────────────────────────────────────────────────────────

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

// The parts of a request a host sends on, its body read into bytes.
async function read_request(input: string | URL | Request, init: RequestInit | undefined): Promise<{ request: Request; headers: HeaderList; body: Uint8Array<ArrayBuffer> | undefined }> {
  const request = new Request(input, init);
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : new Uint8Array(await request.arrayBuffer());
  return { request, headers: [...new Headers(request.headers).entries()], body };
}

// A browser's fetch of the sites, through its server's route with its own sign-in; the answer's body streams.
export function web_outside_fetch(post: typeof fetch = (input, init) => fetch(input, init)): Fetch {
  return async (input, init) => {
    const { request, headers, body } = await read_request(input, init);
    const envelope: OutsideRequest = { url: request.url, method: request.method, headers, ...(body ? { body: base64_of_bytes(body) } : {}) };
    const response = await post(outside_path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(envelope),
      signal: init?.signal ?? request.signal,
    });
    const status = response.headers.get(status_header);
    if (status === null) throw new TypeError((await response.text()) || `The server refused the request (${response.status}).`);
    const site_status = Number(status);
    if (!response.body) throw new TypeError("The server's answer had no body to carry the site's headers.");
    const { headers: site_headers, rest } = await read_headers_frame(response.body);
    if (NULL_BODY_STATUSES.has(site_status)) await rest.cancel();
    return new Response(NULL_BODY_STATUSES.has(site_status) ? null : rest, {
      status: site_status,
      statusText: decodeURIComponent(response.headers.get(status_text_header) ?? ""),
      headers: site_headers,
    });
  };
}

// Android's HTTP as Capacitor offers it: a binary body goes as base64 marked as a file, and an answer read as an
// arraybuffer comes back in base64, or parsed when the site answered JSON.
export interface NativeHttp {
  request(options: {
    url: string;
    method: string;
    headers: Record<string, string>;
    data?: string;
    dataType?: "file";
    responseType: "arraybuffer";
    // Leaves a redirect unfollowed, answering with it.
    disableRedirects?: boolean;
  }): Promise<{ status: number; headers: Record<string, string>; data: unknown }>;
}

// Capacitor writes a JSON body as the text given and drops one with no Content-Type, so JSON goes as text, the rest as a file.
function native_body(body: Uint8Array<ArrayBuffer>, headers: HeaderList): { headers: HeaderList; data: string; dataType?: "file" } {
  const type = headers.find(([name]) => name.toLowerCase() === "content-type")?.[1];
  if (type?.toLowerCase().includes("application/json")) return { headers, data: new TextDecoder().decode(body) };
  return { headers: type ? headers : [...headers, ["content-type", "application/octet-stream"]], data: base64_of_bytes(body), dataType: "file" };
}

// One request with Android's HTTP, its redirects left for fetch_within_policy to check and follow.
function native_send(http: NativeHttp): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    const page_headers = init.headers as HeaderList;
    const body = init.body as Uint8Array<ArrayBuffer> | undefined;
    const { headers, ...sent } = body ? native_body(body, page_headers) : { headers: page_headers };
    const answer = await http.request({ url, method: init.method ?? "GET", headers: Object.fromEntries(headers), ...sent, responseType: "arraybuffer", disableRedirects: true });
    const bytes =
      NULL_BODY_STATUSES.has(answer.status) || init.method === "HEAD"
        ? null
        : typeof answer.data === "string"
          ? bytes_of_base64(answer.data)
          : new TextEncoder().encode(JSON.stringify(answer.data ?? null));
    const answer_headers = Object.entries(answer.headers).filter(([name]) => !DROPPED_HEADERS.has(name.toLowerCase()));
    return new Response(bytes, { status: answer.status, headers: answer_headers });
  }) as typeof fetch;
}

// A phone's fetch of the sites with Android's own HTTP, which no cross-origin rule stops; the answer comes whole.
export function phone_outside_fetch(http: NativeHttp, sites: OutsideSites): Fetch {
  return async (input, init) => {
    const { request, headers, body } = await read_request(input, init);
    const url = request.url;
    if (!is_allowed_url(url, { hosts: sites.hosts })) throw new TypeError(`Fetching ${url} is not allowed.`);
    const answer = await fetch_within_policy(native_send(http), { hosts: sites.hosts }, { url, method: request.method, headers: with_site_headers(headers, sites), ...(body ? { body } : {}) });
    if (is_refusal(answer)) throw new TypeError(answer.refused);
    return answer;
  };
}
