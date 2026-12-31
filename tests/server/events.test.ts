import { connect } from "node:http2";

import fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { register_open_cors } from "../../src/server/cors.ts";
import { EventStream } from "../../src/server/events.ts";

let app: FastifyInstance;

afterEach(async () => {
  await app?.close();
  vi.useRealTimers();
});

async function open_stream(url: string): Promise<{ read: () => Promise<string>; close: () => void }> {
  const controller = new AbortController();
  const response = await fetch(url, { signal: controller.signal });
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  return {
    read: async () => decoder.decode((await reader.read()).value),
    close: () => controller.abort(),
  };
}

async function wait_for(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !check(); tries++) await new Promise((wake) => setTimeout(wake, 10));
  expect(check()).toBe(true);
}

// Serves a stream behind a check that waits to be released, as a slow sign-in does, and tells when each step is reached.
async function listen_behind_check(options: FastifyServerOptions = {}) {
  const arrived = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const left = Promise.withResolvers<void>();
  const handled = Promise.withResolvers<void>();
  app = fastify({ forceCloseConnections: true, ...options });
  app.addHook("onRequest", async (request) => {
    request.raw.once("close", () => left.resolve());
    arrived.resolve();
    await released.promise;
  });
  app.addHook("preHandler", async () => handled.resolve());
  const stream = new EventStream({ heartbeat_ms: 60_000 });
  stream.register(app);
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  // The stream's handler runs right after the last hook, so one turn of the event loop later it has run.
  const let_through = async () => {
    released.resolve();
    await handled.promise;
    await new Promise((wake) => setImmediate(wake));
  };
  return { stream, address, arrived: arrived.promise, left: left.promise, let_through };
}

// Opens the stream and returns how to hear its greeting and how to leave.
const clients = {
  "HTTP/1.1": (address: string) => {
    const controller = new AbortController();
    const greeting = fetch(`${address}/events`, { signal: controller.signal }).then(async (response) => {
      await response.body!.getReader().read();
    });
    greeting.catch(() => {});
    return { greeting, leave: () => controller.abort() };
  },
  "HTTP/2": (address: string) => {
    const session = connect(address);
    const request = session.request({ ":path": "/events" });
    const greeting = new Promise<void>((heard) => request.once("data", () => heard()));
    onTestFinished(() => session.destroy());
    // Only the stream is left, as when one tab closes and the connection stays for the others.
    return { greeting, leave: () => request.close() };
  },
};

describe.each([
  ["HTTP/1.1", {}],
  ["HTTP/2", { http2: true } as FastifyServerOptions],
] as const)("event stream over %s behind a slow check", (protocol, options) => {
  it("keeps nothing for a client that left during the check", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const server = await listen_behind_check(options);
    const client = clients[protocol](server.address);
    await server.arrived;

    client.leave();
    await server.left;
    await server.let_through();

    expect(server.stream.client_count).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("serves a client that stayed, and drops it when it leaves later", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const server = await listen_behind_check(options);
    const client = clients[protocol](server.address);
    await server.arrived;

    await server.let_through();
    await client.greeting;
    expect(server.stream.client_count).toBe(1);
    expect(vi.getTimerCount()).toBe(1);

    client.leave();
    await server.left;
    await new Promise((wake) => setImmediate(wake));
    expect(server.stream.client_count).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("event stream", () => {
  it("greets each client with its id, announces changes to the others and ends with the app", async () => {
    app = fastify({ forceCloseConnections: true });
    const stream = new EventStream({ heartbeat_ms: 60_000 });
    stream.register(app, "/api/events");
    app.post("/api/change", async (request, reply) => {
      stream.announce_change(stream.client_id_of(request));
      return reply.code(204).send();
    });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });

    const first = await open_stream(`${address}/api/events`);
    const second = await open_stream(`${address}/api/events`);
    const first_hello = await first.read();
    const second_hello = await second.read();
    expect(first_hello).toContain("retry: 3000\n\n");
    const first_id = /event: hello\ndata: (.+)\n/.exec(first_hello)![1];
    expect(second_hello).toContain("event: hello");
    expect(stream.client_count).toBe(2);

    await fetch(`${address}/api/change`, { method: "POST", headers: { "x-client-id": first_id } });
    expect(await second.read()).toBe("event: changed\ndata: \n\n");

    stream.send("line one\nline two", { event: "note", except_client_id: "nobody" });
    expect(await first.read()).toBe("event: note\ndata: line one\ndata: line two\n\n");
    expect(await second.read()).toBe("event: note\ndata: line one\ndata: line two\n\n");

    first.close();
    await wait_for(() => stream.client_count === 1);
    await app.close();
    expect(stream.client_count).toBe(0);
    second.close();
  });

  it("names the tab that made a change to its shared stream alone, and tells every other stream as ever", async () => {
    app = fastify({ forceCloseConnections: true });
    const stream = new EventStream({ heartbeat_ms: 60_000, change_data: () => "notes" });
    stream.register(app);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const shared = await open_stream(`${address}/events`);
    const other = await open_stream(`${address}/events`);
    const shared_id = /event: hello\ndata: (.+)\n/.exec(await shared.read())![1];
    await other.read();

    stream.announce_change(`${shared_id}.7\nevent: forged`);
    expect(await shared.read()).toBe(`event: except_tab\ndata: ${JSON.stringify({ tab: "7\nevent: forged", event: "changed", data: "notes" })}\n\n`);
    expect(await other.read()).toBe("event: changed\ndata: notes\n\n");

    stream.announce_change("unknown.7");
    expect(await shared.read()).toBe("event: changed\ndata: notes\n\n");
    expect(await other.read()).toBe("event: changed\ndata: notes\n\n");
    shared.close();
    other.close();
  });

  it("says whether an open stream is of the asker's session, without opening another", async () => {
    app = fastify({ forceCloseConnections: true });
    const stream = new EventStream({ heartbeat_ms: 60_000 });
    stream.register(app);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const controller = new AbortController();
    const opened = await fetch(`${address}/events`, { headers: { cookie: "session=one" }, signal: controller.signal });
    const id = /event: hello\ndata: (.+)\n/.exec(new TextDecoder().decode((await opened.body!.getReader().read()).value))![1];
    const ask = async (stream_id: string, headers: Record<string, string>) => (await fetch(`${address}/events?same_session_as=${stream_id}`, { headers })).status;

    expect(await ask(id!, { cookie: "session=one" })).toBe(204);
    expect(await ask(id!, { cookie: "session=two" })).toBe(409);
    expect(await ask(id!, { cookie: "session=one", authorization: "Bearer two" })).toBe(409);
    expect(await ask("unknown", { cookie: "session=one" })).toBe(409);
    expect(stream.client_count).toBe(1);
    controller.abort();
  });

  it("sends nameless events to chosen clients and no greeting when asked", async () => {
    app = fastify({ forceCloseConnections: true });
    const stream = new EventStream({ hello_event: null, retry_ms: 5000, heartbeat_ms: 60_000 });
    stream.register(app, "/api/stream");
    const address = await app.listen({ port: 0, host: "127.0.0.1" });

    const viewer = await open_stream(`${address}/api/stream?who=viewer`);
    const admin = await open_stream(`${address}/api/stream?who=admin`);
    expect(await viewer.read()).toBe("retry: 5000\n\n");
    expect(await admin.read()).toBe("retry: 5000\n\n");
    await wait_for(() => stream.client_count === 2);

    stream.send(JSON.stringify({ kind: "run" }), { to: ({ request }) => request.url.endsWith("admin") });
    expect(await admin.read()).toBe('data: {"kind":"run"}\n\n');
    stream.send("for all");
    expect(await viewer.read()).toBe("data: for all\n\n");
    expect(await admin.read()).toBe("data: for all\n\n");
    viewer.close();
    admin.close();
  });

  it("carries what the change data says with each change", async () => {
    app = fastify({ forceCloseConnections: true });
    const stream = new EventStream({ hello_event: null, heartbeat_ms: 60_000, change_data: () => JSON.stringify({ tables: ["notes"] }) });
    stream.register(app);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const client = await open_stream(`${address}/events`);
    await client.read();
    await wait_for(() => stream.client_count === 1);

    stream.announce_change();
    expect(await client.read()).toBe('event: changed\ndata: {"tables":["notes"]}\n\n');
    client.close();
  });

  it("sends a heartbeat comment", async () => {
    app = fastify({ forceCloseConnections: true });
    const stream = new EventStream({ heartbeat_ms: 20, hello_event: null });
    stream.register(app);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const client = await open_stream(`${address}/events`);
    await client.read();
    expect(await client.read()).toBe(": still here\n\n");
    client.close();
  });

  it("keeps the headers set before the stream opened, such as the open CORS origin", async () => {
    app = fastify({ forceCloseConnections: true });
    await register_open_cors(app);
    app.addHook("onRequest", async (_request, reply) => {
      reply.header("x-app", "kept");
    });
    const stream = new EventStream({ heartbeat_ms: 60_000, hello_event: null });
    stream.register(app, "/api/events");
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const controller = new AbortController();
    const response = await fetch(`${address}/api/events`, { headers: { origin: "http://phone.local" }, signal: controller.signal });
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("x-app")).toBe("kept");
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-store");
    controller.abort();
  });
});
