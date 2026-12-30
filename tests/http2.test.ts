// The app server over its own https: many tabs' event streams on one HTTP/2 connection, HTTP/1.1 clients and WebSockets
// beside them, answers broken off midway, and a server that closes while streams are open. All over real TLS on this machine alone.

import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { connect, type ClientHttp2Session, type ClientHttp2Stream, type IncomingHttpHeaders, type OutgoingHttpHeaders } from "node:http2";
import { Agent, get } from "node:https";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import tls from "node:tls";

import fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { start_agent, type RunningAgent } from "../src/agent/client.ts";
import { shell_app } from "../src/agent/protocol.ts";
import { shell_runner } from "../src/agent/tasks.ts";
import { build_server, finish_http2_server, https_options } from "../src/app/server.ts";
import { AccountStore } from "../src/server/account_store.ts";
import { AgentHub } from "../src/server/agents/hub.ts";
import { register_agent_route } from "../src/server/agents/route.ts";
import { EventStream } from "../src/server/events.ts";
import { register_mcp_route, route_tools } from "../src/server/mcp.ts";
import { hash_password } from "../src/server/passwords.ts";
import { make_web_ui_certificate, type WebUiCertificate } from "../src/web_ui_certificate.ts";
import { sample_app } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

// More than the six connections a browser opens to one server over HTTP/1.1.
const open_tabs = 8;
// A download long enough to go out in many pieces, and what is sent of one before it is broken off.
const whole_download_in_bytes = 3 * 1024 * 1024;
const sent_before_breaking_in_bytes = 5000;
const test_password = "sample test password";
const agent_token = `xt_${randomBytes(16).toString("hex")}`;

const authorities = tls.getCACertificates("default");
let certificate: WebUiCertificate;
let server: FastifyInstance | null = null;
let changes: EventStream;
let hub: AgentHub<string>;
let address = "";
let authorization = "";
let session: ClientHttp2Session | null = null;
let agent: RunningAgent<string> | null = null;

const backup_methods = {
  list_backups: vi.fn(async () => []),
  create_backup: vi.fn(),
  restore_backup: vi.fn(),
  remove_backup: vi.fn(),
  get_backup_schedule: vi.fn(() => ({ automatic: true, to_keep: 14 })),
  set_backup_schedule: vi.fn(),
};

beforeAll(async () => {
  certificate = await make_web_ui_certificate("X-Sample test", { dns: ["localhost"], ip: ["127.0.0.1", "::1"] });
  // Node's own fetch and WebSocket trust the test's certificate too.
  tls.setDefaultCACertificates([...authorities, certificate.cert]);
});

afterAll(() => tls.setDefaultCACertificates(authorities));

afterEach(async () => {
  await agent?.stop();
  session?.destroy();
  await server?.close();
  agent = null;
  session = null;
  server = null;
});

// A download that comes whole, one whose stream fails midway, and one its own route breaks off.
function register_downloads(app: FastifyInstance): void {
  app.get("/api/whole", async (_request, reply) => reply.send(Readable.from(Array.from({ length: 48 }, () => Buffer.alloc(whole_download_in_bytes / 48)))));
  app.get("/api/fails", async (_request, reply) => reply.send(Readable.from((async function* () {
    yield Buffer.alloc(sent_before_breaking_in_bytes);
    await new Promise((resolve) => setTimeout(resolve, 50));
    throw new Error("The disk went away.");
  })())));
  app.get("/api/broken-off", (_request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { "content-type": "application/octet-stream" });
    reply.raw.write(Buffer.alloc(sent_before_breaking_in_bytes));
    setTimeout(() => reply.raw.destroy(), 50);
  });
}

// The sample app's server over https on a free port, with the agents' WebSocket and some routes of its own.
async function start(): Promise<void> {
  const database = new DatabaseSync(":memory:");
  sample_app.open_store(database);
  const accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: "X-Sample", owner_password: { hash: hash_password(test_password), identity: "admin" } });
  changes = new EventStream();
  hub = new AgentHub({ app: shell_app("x-test"), tokens: { host_for: (token) => (token === agent_token ? "orbit" : null), seen: () => {} } });
  server = await build_server(sample_app, {
    database: () => database, accounts, web_folder: "/nonexistent", changes, backup_methods,
    https: { cert: Buffer.from(certificate.cert), key: Buffer.from(certificate.key) },
    routes: {
      open_paths: ["/api/agent"],
      register: async (app) => {
        app.get("/api/never", () => new Promise(() => {}));
        register_downloads(app);
        app.get("/api/keeps-alive", async (_request, reply) => reply.header("Keep-Alive", "timeout=5").send("answered"));
        app.get("/api/keeps-alive-raw", (_request, reply) => {
          reply.hijack();
          reply.raw.writeHead(200, { "keep-alive": "timeout=5", "content-type": "text/plain" });
          reply.raw.end("answered");
        });
        app.get("/api/headers", async (request) => request.headers);
        const tools = route_tools(app, { show_headers: { description: "The headers sent.", params: [], route: "GET /api/headers" } });
        await register_mcp_route(app, { name: "headers", version: "1.0.0", listing: "all", path: "/api/header_tools", ...tools });
        await register_agent_route(app, hub);
      },
    },
  });
  address = await server.listen({ host: "127.0.0.1", port: 0 });
  authorization = `Bearer ${accounts.create_token({ name: "tests", read_only: false }).token}`;
}

async function open_session(): Promise<ClientHttp2Session> {
  const opened = connect(address, { ca: certificate.cert });
  opened.on("error", () => {});
  session = opened;
  await new Promise<void>((resolve, reject) => {
    opened.once("connect", () => resolve());
    opened.once("error", reject);
  });
  return opened;
}

// Sends one request over HTTP/2, and gives its answer's headers once they came.
async function send(over: ClientHttp2Session, headers: OutgoingHttpHeaders, body?: string): Promise<{ stream: ClientHttp2Stream; headers: IncomingHttpHeaders & { ":status"?: number } }> {
  const stream = over.request({ authorization, ...headers }, { endStream: body === undefined });
  stream.setEncoding("utf8");
  stream.on("error", () => {});
  if (body !== undefined) stream.end(body);
  const answered = await new Promise<IncomingHttpHeaders>((resolve, reject) => {
    stream.once("response", resolve);
    stream.once("close", () => reject(new Error(`${String(headers[":path"])} closed unanswered`)));
  });
  return { stream, headers: answered };
}

// An answer's whole body.
async function text_of(stream: ClientHttp2Stream): Promise<string> {
  let text = "";
  for await (const chunk of stream) text += chunk as string;
  return text;
}

function post(over: ClientHttp2Session, path: string, body: unknown, headers: OutgoingHttpHeaders = {}) {
  return send(over, { ":method": "POST", ":path": path, "content-type": "application/json", ...headers }, JSON.stringify(body));
}

// One event stream for each tab, all on the session.
function open_streams(over: ClientHttp2Session) {
  return Promise.all(Array.from({ length: open_tabs }, () => send(over, { ":path": "/api/events" })));
}

// GETs over HTTP/1.1, and gives the answer once its headers came.
function get_over_http1(path: string): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    get(`${address}${path}`, { ca: certificate.cert, headers: { authorization } }, (reply) => {
      reply.on("error", () => {});
      resolve(reply);
    }).on("error", reject);
  });
}

// ============================================================================
// HTTP/2
// ============================================================================

describe("the server over its own https", () => {
  it("answers a call while more event streams are open than HTTP/1.1 allows connections, all on one connection", async () => {
    await start();
    const tabs = await open_session();

    const streams = await open_streams(tabs);
    const answer = await post(tabs, "/api/call/add_note", ["Groceries"]);

    expect(tabs.alpnProtocol).toBe("h2");
    expect(streams.map(({ headers }) => [headers[":status"], headers["content-type"]])).toEqual(Array(open_tabs).fill([200, "text/event-stream"]));
    expect(answer.headers[":status"]).toBe(200);
    expect(JSON.parse(await text_of(answer.stream))).toMatch(/^note-/);
    expect(changes.client_count).toBe(open_tabs);
  });

  it("tells every open tab of a change, and forgets a tab that closes", async () => {
    await start();
    const tabs = await open_session();
    const streams = await open_streams(tabs);
    const heard = Array(open_tabs).fill("") as string[];
    streams.forEach(({ stream }, index) => stream.on("data", (chunk: string) => (heard[index] += chunk)));

    changes.announce_change();
    await vi.waitFor(() => expect(heard.every((text) => text.includes("event: changed"))).toBe(true));
    streams[0]!.stream.close();

    await vi.waitFor(() => expect(changes.client_count).toBe(open_tabs - 1));
  });

  it("signs in with a cookie kept to secure connections", async () => {
    await start();
    const { headers } = await post(await open_session(), "/api/login", { password: test_password });

    expect(headers[":status"]).toBeLessThan(300);
    expect(headers["set-cookie"]?.join()).toContain("Secure");
  });

  it("answers MCP, whose requests carry HTTP/2's own headers", async () => {
    await start();
    const { stream, headers } = await post(await open_session(), "/api/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" });

    expect(headers[":status"]).toBe(200);
    expect(await text_of(stream)).toContain("list_notes");
  });

  it("runs a route as a tool with the headers HTTP/1.1 names, the host among them", async () => {
    await start();
    const { stream } = await post(await open_session(), "/api/header_tools", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "show_headers", arguments: {} } }, { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" });
    const answer = await text_of(stream);
    const { result } = JSON.parse(/^data: (.+)$/m.exec(answer)?.[1] ?? answer) as { result: { content: { text: string }[] } };
    const sent = JSON.parse(result.content[0]!.text) as Record<string, string>;

    expect(sent.host).toBe(new URL(address).host);
    expect(Object.keys(sent).filter((name) => name.startsWith(":"))).toEqual([]);
  });

  it("answers a route that sets a header HTTP/2 forbids, without that header", async () => {
    await start();
    const over = await open_session();

    for (const path of ["/api/keeps-alive", "/api/keeps-alive-raw"]) {
      const { stream, headers } = await send(over, { ":path": path });
      expect(await text_of(stream)).toBe("answered");
      expect(headers["keep-alive"]).toBeUndefined();
    }
  });

  it("takes as many headers as HTTP/1.1, and offers room for a long upload", async () => {
    await start();
    const over = await open_session();
    const { stream, headers } = await send(over, { ":path": "/api/headers", ...Object.fromEntries(Array.from({ length: 150 }, (_, index) => [`x-sample-${index}`, "1"])) });

    expect(headers[":status"]).toBe(200);
    expect(JSON.parse(await text_of(stream))).toMatchObject({ "x-sample-149": "1" });
    expect(over.remoteSettings.initialWindowSize).toBe(4 * 1024 * 1024);
    expect(over.state.remoteWindowSize).toBeGreaterThan(7 * 1024 * 1024);
  });
});

// ============================================================================
// Broken-off answers
// ============================================================================

describe("an answer broken off midway", () => {
  it.each(["/api/fails", "/api/broken-off"])("is seen as failed at %s, by Node's fetch and by an HTTP/2 client", async (path) => {
    await start();
    const { stream, headers } = await send(await open_session(), { ":path": path });
    const fetched = await fetch(`${address}${path}`, { headers: { authorization } });

    expect([headers[":status"], fetched.status]).toEqual([200, 200]);
    await expect(text_of(stream)).rejects.toThrow("NGHTTP2_INTERNAL_ERROR");
    await expect(fetched.arrayBuffer()).rejects.toThrow();
  });

  it("is told apart from a download that comes whole", async () => {
    await start();
    const { stream } = await send(await open_session(), { ":path": "/api/whole" });
    const fetched = await fetch(`${address}/api/whole`, { headers: { authorization } });

    expect((await text_of(stream)).length).toBe(whole_download_in_bytes);
    expect((await fetched.arrayBuffer()).byteLength).toBe(whole_download_in_bytes);
    expect(stream.rstCode).toBe(0);
  });

  it("leaves a stream the client cancels as cancelled", async () => {
    await start();
    const over = await open_session();
    const { stream } = await send(over, { ":path": "/api/broken-off" });
    stream.close(8);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(stream.rstCode).toBe(8);
    expect((await send(over, { ":path": "/api/whole" })).headers[":status"]).toBe(200);
  });
});

// ============================================================================
// HTTP/1.1
// ============================================================================

describe("HTTP/1.1 beside HTTP/2", () => {
  it("answers a client that speaks only HTTP/1.1, with no time limit on a long upload", async () => {
    await start();
    const reply = await get_over_http1("/api/openapi.json");
    reply.resume();

    expect(reply.statusCode).toBe(200);
    expect(reply.httpVersion).toBe("1.1");
    expect(server!.server.requestTimeout).toBe(0);
    expect(server!.server.keepAliveTimeout).toBe(72_000);
  });

  it("lets an agent's WebSocket connect, and says goodbye to it when it closes", async () => {
    await start();
    const folder = mkdtempSync(join(tmpdir(), "x-libs-http2-agent-"));
    writeFileSync(join(folder, "token"), agent_token);
    const lines: string[] = [];

    agent = start_agent({
      app: shell_app("x-test"), runner: shell_runner("x-test-run"), url: `${address.replace("https:", "wss:")}/api/agent`, token_file: join(folder, "token"),
      state_directory: join(folder, "agent"), host: "orbit", agent_version: "test", log: (line: string) => void lines.push(line),
    });
    await vi.waitFor(() => expect(hub.is_connected("orbit")).toBe(true), { timeout: 3000 });
    await server!.close();
    await vi.waitFor(() => expect(lines.join("\n")).toContain("Disconnected"));

    // 1006 is a connection cut without a goodbye.
    expect(lines.join("\n")).not.toContain("(1006");
  });
});

// ============================================================================
// A client gone at once
// ============================================================================

describe("a client gone before its session starts", () => {
  it("does not bring the server down", async () => {
    server = fastify({ forceCloseConnections: true, ...https_options({ cert: Buffer.from(certificate.cert), key: Buffer.from(certificate.key) }) } as object);
    finish_http2_server(server);
    const refuse = vi.fn(() => { throw new Error("The session has been destroyed"); });
    const gone = Object.assign(new EventEmitter(), { destroyed: true, setTimeout: () => {}, close: () => {}, setLocalWindowSize: refuse });

    server.server.emit("session", gone);

    expect(() => gone.emit("connect")).not.toThrow();
    expect(refuse).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Closing
// ============================================================================

describe("closing the server", () => {
  it("ends with event streams and a call still open, over HTTP/2 and HTTP/1.1", async () => {
    await start();
    const tabs = await open_session();
    await open_streams(tabs);
    const unanswered = send(tabs, { ":path": "/api/never" }).catch((error: Error) => error.message);
    const over_http1 = await get_over_http1("/api/events");
    const cut = new Promise((resolve) => over_http1.once("close", resolve));
    over_http1.resume();
    expect(changes.client_count).toBe(open_tabs + 1);

    await server!.close();
    await cut;

    await vi.waitFor(() => expect(tabs.destroyed).toBe(true));
    expect(await unanswered).toContain("closed unanswered");
    expect(changes.client_count).toBe(0);
  });

  it("does the same at every address of localhost, and forgets each connection that closes", async () => {
    const both = fastify({ forceCloseConnections: true, ...https_options({ cert: Buffer.from(certificate.cert), key: Buffer.from(certificate.key) }) } as object);
    server = both;
    const connections = finish_http2_server(both);
    both.get("/hello", async () => "hello");
    both.get("/never", () => new Promise(() => {}));
    await both.listen({ host: "localhost", port: 0 });
    const origins = (both.addresses() as AddressInfo[]).map((each) => `https://${each.family === "IPv6" ? `[${each.address}]` : each.address}:${each.port}`);
    const agents = origins.map(() => new Agent({ keepAlive: true, ca: certificate.cert }));

    const hellos = await Promise.all(origins.map((origin, index) => new Promise<IncomingMessage>((resolve, reject) => {
      get(`${origin}/hello`, { agent: agents[index] }, (reply) => resolve(reply.resume())).on("error", reject);
    })));
    expect(hellos.map((reply) => reply.headers["keep-alive"])).toEqual(origins.map(() => "timeout=72"));
    expect(connections.size).toBe(origins.length);
    for (const each of agents) each.destroy();
    await vi.waitFor(() => expect(connections.size).toBe(0));

    const sessions = origins.map((origin) => connect(origin, { ca: certificate.cert }).on("error", () => {}));
    for (const each of sessions) each.request({ ":path": "/never" }).on("error", () => {});
    await vi.waitFor(() => expect(connections.size).toBe(origins.length));
    await both.close();
    await vi.waitFor(() => expect(sessions.every((each) => each.destroyed)).toBe(true));
    expect(connections.size).toBe(0);
  });
});
