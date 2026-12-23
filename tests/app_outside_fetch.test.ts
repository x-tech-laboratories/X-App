// The page's requests to an app's outside sites: through the server's route for a browser, and with Android's HTTP on a phone.

import { createServer as createHttpsServer } from "node:https";
import { createServer as createTcpServer, type AddressInfo } from "node:net";

import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { phone_outside_fetch, web_outside_fetch, with_site_headers, type NativeHttp, type OutsideSites } from "../src/app/outside_fetch.ts";
import { register_outside_route } from "../src/app/outside_route.ts";
import type { GuardOptions } from "../src/server/address_guard.ts";
import { make_web_ui_certificate } from "../src/web_ui_certificate.ts";

const sites = { hosts: ["*.example.org"], headers: { Origin: "https://www.example.org" } };

describe("with_site_headers", () => {
  it("sets the sites' own headers over the page's, whatever their case", () => {
    expect(with_site_headers([["origin", "file://"], ["accept", "*/*"]], sites)).toEqual([["accept", "*/*"], ["Origin", "https://www.example.org"]]);
  });
});

// ── Server ───────────────────────────────────────────────────────────────────

describe("the server's outside route", () => {
  let server: FastifyInstance | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  // The route under /api on a listening server, and a browser's fetch posting to it.
  // Every listed name resolves to a public address unless a case says otherwise, so no test asks the network.
  async function serve(send: typeof fetch | undefined, failed?: (error: unknown) => void, guard: GuardOptions = { resolve: async () => ["93.184.216.34"] }, served: OutsideSites = sites): Promise<ReturnType<typeof web_outside_fetch>> {
    server = Fastify();
    if (failed) {
      server.setErrorHandler((error, _request, reply) => {
        failed(error);
        return reply.code(500).send();
      });
    }
    await server.register(async (api) => register_outside_route(api, served, send, guard), { prefix: "/api" });
    const address = await server.listen({ port: 0, host: "127.0.0.1" });
    return web_outside_fetch((path, init) => fetch(`${address}/${String(path)}`, init));
  }

  it("sends a browser's request on with the sites' headers and its binary body, and gives back the site's status, headers and body", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const outside_fetch = await serve(async (url, init) => {
      sent.push({ url: String(url), init: init! });
      return new Response(new Uint8Array([0, 1, 255]), { status: 206, statusText: "Partial Content", headers: { "content-type": "video/mp4", "x-site": "ü" } });
    });

    const response = await outside_fetch("https://media.example.org/videoplayback?n=1", { method: "POST", body: new Uint8Array([9, 0, 200]) });

    expect(response.status).toBe(206);
    expect(response.statusText).toBe("Partial Content");
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0, 1, 255]));
    expect(sent[0]!.url).toBe("https://media.example.org/videoplayback?n=1");
    expect(new Headers(sent[0]!.init.headers).get("origin")).toBe("https://www.example.org");
    expect(new Uint8Array(sent[0]!.init.body as Uint8Array)).toEqual(new Uint8Array([9, 0, 200]));
  });

  it("carries a site's headers of any size in the body, so no proxy's header limit refuses them", async () => {
    const big = "x".repeat(40_000);
    const outside_fetch = await serve(async () => new Response("<html>", { headers: { "content-type": "text/html", "content-security-policy": big } }));

    const response = await outside_fetch("https://www.example.org/");

    expect(response.headers.get("content-security-policy")).toBe(big);
    expect(await response.text()).toBe("<html>");
  });

  it("keeps a site's answer without a body bodiless", async () => {
    const outside_fetch = await serve(async () => new Response(null, { status: 204 }));

    const response = await outside_fetch("https://www.example.org/ping");

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it("refuses a site outside the app's, and says when the site cannot be reached", async () => {
    const outside_fetch = await serve(async () => {
      throw new Error("connection refused");
    });

    await expect(outside_fetch("https://elsewhere.net/")).rejects.toThrow("Fetching https://elsewhere.net/ is not allowed.");
    await expect(outside_fetch("https://www.example.org/")).rejects.toThrow("Could not reach www.example.org: connection refused");
  });

  it("keeps the site's request going while the browser waits for it", async () => {
    const outside_fetch = await serve(async (_url, init) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return new Response(init!.signal!.aborted ? "aborted" : "answered");
    });

    expect(await (await outside_fetch("https://www.example.org/slow")).text()).toBe("answered");
  });

  it("follows a site's redirect within the sites itself, and gives back where it led", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const outside_fetch = await serve(async (url, init) => {
      sent.push({ url: String(url), init: init! });
      if (sent.length === 1) return new Response(null, { status: 302, headers: { location: "//cdn.example.org/video?n=2" } });
      return new Response("video", { headers: { "content-type": "video/mp4" } });
    });

    const credentials = { authorization: "Bearer page", cookie: "session=page", "proxy-authorization": "Basic page" };
    const response = await outside_fetch("https://www.example.org/watch", { headers: { ...credentials, accept: "video/*" } });

    expect(await response.text()).toBe("video");
    expect(sent.map(({ url }) => url)).toEqual(["https://www.example.org/watch", "https://cdn.example.org/video?n=2"]);
    expect(sent.every(({ init }) => init.redirect === "manual")).toBe(true);
    // The credentials go to the first site only, not on to another origin it redirects to.
    const [first, second] = sent.map(({ init }) => new Headers(init.headers));
    for (const name of Object.keys(credentials)) expect([first!.has(name), second!.has(name)]).toEqual([true, false]);
    expect(second!.get("accept")).toBe("video/*");
  });

  it("refuses a redirect to a host outside the sites or to plain http, and never sends to it", async () => {
    for (const location of ["https://169.254.169.254/latest/meta-data/", "http://www.example.org/", "https://localhost:8443/api/", "https://example.org.evil.net/"]) {
      const sent: string[] = [];
      const outside_fetch = await serve(async (url) => {
        sent.push(String(url));
        return new Response(null, { status: 307, headers: { location } });
      });

      await expect(outside_fetch("https://www.example.org/go")).rejects.toThrow(`www.example.org redirected to ${new URL(location).href}, which is not allowed.`);
      expect(sent).toEqual(["https://www.example.org/go"]);
      await server!.close();
    }
  });

  it("turns a POST into a GET without its body on a 303, as fetch does, and keeps it on a 307", async () => {
    const sent: RequestInit[] = [];
    const outside_fetch = await serve(async (url, init) => {
      sent.push(init!);
      if (String(url).endsWith("/see")) return new Response(null, { status: 303, headers: { location: "/seen" } });
      if (String(url).endsWith("/keep")) return new Response(null, { status: 307, headers: { location: "/kept" } });
      return new Response("done");
    });

    await outside_fetch("https://www.example.org/see", { method: "POST", headers: { "content-type": "text/plain" }, body: "hi" });
    expect(sent[1]!.method).toBe("GET");
    expect(sent[1]!.body).toBeUndefined();
    expect(new Headers(sent[1]!.headers).has("content-type")).toBe(false);

    await outside_fetch("https://www.example.org/keep", { method: "POST", body: "hi" });
    expect(sent[3]!.method).toBe("POST");
    expect(new TextDecoder().decode(sent[3]!.body as Uint8Array)).toBe("hi");
  });

  it("stops a site that keeps redirecting", async () => {
    const send = vi.fn(async () => new Response(null, { status: 302, headers: { location: "/again" } }));
    const outside_fetch = await serve(send);

    await expect(outside_fetch("https://www.example.org/again")).rejects.toThrow("www.example.org redirected more than 20 times.");
    expect(send).toHaveBeenCalledTimes(21);
  });

  it("refuses a listed name that leads to a loopback, private, link-local or metadata address, and never sends to it", async () => {
    // A name whose answers mix a public address with a private one, and IPv4 inside IPv6, are refused too.
    for (const [addresses, leads_to] of [[["127.0.0.1"], "127.0.0.1"], [["10.0.0.7"], "10.0.0.7"], [["169.254.169.254"], "169.254.169.254"], [["::1"], "::1"], [["::ffff:127.0.0.1"], "::ffff:127.0.0.1"], [["93.184.216.34", "::1"], "::1"]] as const) {
      const send = vi.fn(async () => new Response("inside"));
      const outside_fetch = await serve(send, undefined, { resolve: async () => [...addresses] });

      await expect(outside_fetch("https://www.example.org/")).rejects.toThrow(`www.example.org is not a public address (it leads to ${leads_to})`);
      expect(send).not.toHaveBeenCalled();
      await server!.close();
    }
  });

  it("refuses a listed address that is not public, and a name with a trailing dot, without sending", async () => {
    const send = vi.fn(async () => new Response("inside"));
    const outside_fetch = await serve(send, undefined, undefined, { hosts: ["10.0.0.7", "[::1]", "*.example.org"] });

    await expect(outside_fetch("https://10.0.0.7/")).rejects.toThrow(/^10\.0\.0\.7 is not a public address/);
    await expect(outside_fetch("https://[::1]/")).rejects.toThrow(/^::1 is not a public address/);
    await expect(outside_fetch("https://www.example.org./")).rejects.toThrow("Fetching https://www.example.org./ is not allowed.");
    expect(send).not.toHaveBeenCalled();
  });

  it("lets a private address through when the app allows it on purpose", async () => {
    const send = vi.fn(async () => new Response("inside"));
    const outside_fetch = await serve(send, undefined, { resolve: async () => ["10.0.0.7"] }, { ...sites, allow_private_addresses: true });

    expect(await (await outside_fetch("https://nas.example.org/")).text()).toBe("inside");
  });

  it("checks the address of each redirect too", async () => {
    const send = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://inside.example.org/" } }));
    const outside_fetch = await serve(send, undefined, { resolve: async (host) => [host === "inside.example.org" ? "192.168.1.1" : "93.184.216.34"] });

    await expect(outside_fetch("https://www.example.org/")).rejects.toThrow(/^inside\.example\.org is not a public address/);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("reaches a real site through its own guarded fetch, streaming the answer back", async () => {
    const made = await make_web_ui_certificate("www.example.org", { dns: ["www.example.org"], ip: [] });
    const site = createHttpsServer({ key: made.key, cert: made.cert }, (_request, response) => response.writeHead(200, { "content-type": "text/plain" }).end("from the site"));
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
    const port = (site.address() as AddressInfo).port;
    const outside_fetch = await serve(undefined, undefined, { resolve: async () => ["127.0.0.1"], allow_address: (address) => address === "127.0.0.1", ca: [made.cert] });

    const response = await outside_fetch(`https://www.example.org:${port}/`);

    expect([response.status, response.headers.get("content-type"), await response.text()]).toEqual([200, "text/plain", "from the site"]);
    site.closeAllConnections();
    site.close();
  });

  it("checks the address again as it connects, so a name that changes its answer is still refused", async () => {
    const reached = vi.fn();
    const inside = createTcpServer(reached);
    await new Promise<void>((resolve) => inside.listen(0, "127.0.0.1", resolve));
    const port = (inside.address() as AddressInfo).port;
    let asked = 0;
    // Public when the route asks, loopback when the connection does.
    const outside_fetch = await serve(undefined, undefined, { resolve: async () => [asked++ === 0 ? "93.184.216.34" : "127.0.0.1"] });

    await expect(outside_fetch(`https://www.example.org:${port}/`)).rejects.toThrow(/^www\.example\.org is not a public address \(it leads to 127\.0\.0\.1\)/);
    expect(reached).not.toHaveBeenCalled();
    inside.close();
  });

  it("keeps the site's request going while the browser waits for it", async () => {
    const outside_fetch = await serve(async (_url, init) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return new Response(init!.signal!.aborted ? "aborted" : "answered");
    });

    expect(await (await outside_fetch("https://www.example.org/slow")).text()).toBe("answered");
  });

  it("ends the answer quietly when the browser leaves mid-answer", async () => {
    const failed = vi.fn();
    let reached = false;
    let site_signal: AbortSignal | undefined;
    const outside_fetch = await serve(async (_url, init) => {
      const signal = init!.signal!;
      site_signal = signal;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(64 * 1024));
          signal.addEventListener("abort", () => controller.error(new Error("aborted")));
        },
      });
      reached = true;
      return new Response(body, { status: 200 });
    }, failed);
    const leaving = new AbortController();

    const response = await outside_fetch("https://media.example.org/videoplayback", { signal: leaving.signal });
    await response.body!.getReader().read();
    leaving.abort();
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(reached).toBe(true);
    expect(site_signal!.aborted).toBe(true);
    expect(failed).not.toHaveBeenCalled();
  });

  it("refuses a request without its parts", async () => {
    server = Fastify();
    await server.register(async (api) => register_outside_route(api, sites, vi.fn()), { prefix: "/api" });

    const response = await server.inject({ method: "POST", url: "/api/outside", payload: { url: "https://www.example.org/" } });

    expect(response.statusCode).toBe(400);
  });
});

// ── Phone ────────────────────────────────────────────────────────────────────

describe("phone_outside_fetch", () => {
  it("sends a binary body as a base64 file with the sites' headers, and reads a base64 answer into bytes", async () => {
    const request = vi.fn<NativeHttp["request"]>(async () => ({ status: 200, headers: { "Content-Type": "application/x-protobuf", "Content-Length": "3" }, data: btoa(String.fromCharCode(0, 1, 255)) }));
    const outside_fetch = phone_outside_fetch({ request }, sites);

    const response = await outside_fetch("https://media.example.org/videoplayback", { method: "POST", body: new Uint8Array([9, 0, 200]), headers: { "content-type": "application/x-protobuf" } });

    expect(request).toHaveBeenCalledWith({
      url: "https://media.example.org/videoplayback",
      method: "POST",
      headers: { "content-type": "application/x-protobuf", Origin: "https://www.example.org" },
      data: btoa(String.fromCharCode(9, 0, 200)),
      dataType: "file",
      responseType: "arraybuffer",
      disableRedirects: true,
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0, 1, 255]));
    expect(response.headers.get("content-type")).toBe("application/x-protobuf");
    expect(response.headers.has("content-length")).toBe(false);
  });

  // Capacitor writes a JSON body as the text it is given, so base64 there would reach the site as the body itself.
  it("sends a JSON body as its text, not as a base64 file", async () => {
    const request = vi.fn<NativeHttp["request"]>(async () => ({ status: 200, headers: {}, data: "" }));
    const outside_fetch = phone_outside_fetch({ request }, sites);

    await outside_fetch("https://www.example.org/youtubei/v1/browse", { method: "POST", body: JSON.stringify({ browseId: "é" }), headers: { "Content-Type": "application/json" } });

    const sent = request.mock.calls[0]![0];
    expect(sent.data).toBe('{"browseId":"é"}');
    expect(sent.dataType).toBeUndefined();
  });

  // Capacitor writes no body that has no Content-Type.
  it("gives a body without a Content-Type one, so it is sent", async () => {
    const request = vi.fn<NativeHttp["request"]>(async () => ({ status: 200, headers: {}, data: "" }));
    const outside_fetch = phone_outside_fetch({ request }, sites);

    await outside_fetch("https://media.example.org/videoplayback", { method: "POST", body: new Uint8Array([1, 2]) });

    const sent = request.mock.calls[0]![0];
    expect(sent.headers["content-type"]).toBe("application/octet-stream");
    expect(sent).toMatchObject({ data: btoa(String.fromCharCode(1, 2)), dataType: "file" });
  });

  it("gives back an answer Capacitor parsed as JSON as its text", async () => {
    const outside_fetch = phone_outside_fetch({ request: async () => ({ status: 200, headers: { "content-type": "application/json" }, data: { ok: true } }) }, sites);

    const response = await outside_fetch("https://www.example.org/youtubei/v1/browse");

    expect(await response.json()).toEqual({ ok: true });
  });

  it("asks Android not to follow redirects, follows one within the sites itself, and refuses one outside them", async () => {
    const request = vi.fn<NativeHttp["request"]>(async ({ url }) =>
      url === "https://www.example.org/go" ? { status: 302, headers: { Location: "https://cdn.example.org/v" }, data: "" }
      : url === "https://www.example.org/out" ? { status: 307, headers: { Location: "https://192.168.1.1/" }, data: "" }
      : { status: 200, headers: {} as Record<string, string>, data: btoa("there") });
    const outside_fetch = phone_outside_fetch({ request }, sites);

    expect(await (await outside_fetch("https://www.example.org/go")).text()).toBe("there");
    expect(request.mock.calls.map(([options]) => [options.url, options.disableRedirects])).toEqual([["https://www.example.org/go", true], ["https://cdn.example.org/v", true]]);
    await expect(outside_fetch("https://www.example.org/out")).rejects.toThrow("www.example.org redirected to https://192.168.1.1/, which is not allowed.");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("refuses a site outside the app's", async () => {
    const request = vi.fn<NativeHttp["request"]>();

    await expect(phone_outside_fetch({ request }, sites)("https://elsewhere.net/")).rejects.toThrow("not allowed");
    expect(request).not.toHaveBeenCalled();
  });
});
