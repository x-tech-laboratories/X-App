import { DatabaseSync } from "node:sqlite";

import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { define_app, type App } from "../src/app/define.ts";
import { build_server } from "../src/app/server.ts";
import type { AppRoutes } from "../src/app/services.ts";
import { AccountStore } from "../src/server/account_store.ts";
import { EventStream } from "../src/server/events.ts";
import { hash_password } from "../src/server/passwords.ts";
import { sample_app_options } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

// A REST app's routes, as a host table whose calls run them: a GET reads, anything else changes something.
const fleet_api = {
  list_things: { route: "GET /api/things", description: "Lists the things.", params: [] },
  get_thing: { route: "GET /api/things/:id", description: "Shows one thing.", params: [{ name: "id", schema: { type: "string" } }] },
  select_things: { route: "GET /api/select", description: "Picks things by a pattern.", params: [{ name: "pattern", schema: { type: "string" } }] },
  poke_thing: { route: "POST /api/things/:id/poke", description: "Pokes a thing.", params: [{ name: "id", schema: { type: "string" } }, { name: "hard", schema: { type: "boolean" }, optional: true }] },
};

const app = define_app({
  ...sample_app_options,
  sync: false,
  security_headers: true,
  host_tables: { fleet: { hosts: ["server"], network: "any", routes: true, api: fleet_api } },
}) as unknown as App;

const poked: unknown[] = [];
const asked: (string | null)[] = [];

// The app's own rule sees each route it owns; anyone signed in reaches them, a read-only token only to read.
const routes: AppRoutes = {
  needed: (_method, _path, route) => {
    if (!route?.startsWith("/api/things")) return null;
    asked.push(route);
    return "any";
  },
  register: (server) => {
    server.get("/api/things", async () => [{ id: "a" }]);
    server.get<{ Params: { id: string } }>("/api/things/:id", async (request, reply) => (request.params.id === "a" ? { id: "a" } : reply.code(404).send({ error: `No thing named '${request.params.id}'` })));
    server.get<{ Querystring: { pattern?: string } }>("/api/select", async (request) => [request.query.pattern]);
    server.post<{ Params: { id: string }; Body: unknown }>("/api/things/:id/poke", async (request) => {
      poked.push({ id: request.params.id, body: request.body });
      return { poked: request.params.id };
    });
    server.get("/api/address", async (request) => request.ip);
  },
};

let server: FastifyInstance | null = null;
const admin_password = "route tables admin password";
const backup_methods = {
  list_backups: vi.fn(async () => [{ name: "x-sample-1.db", taken_at: "2026-11-29T00:00:00Z", is_automatic: true, size_bytes: 1 }]),
  create_backup: vi.fn(async () => ({ name: "x-sample-2.db", taken_at: "2026-11-29T00:00:00Z", is_automatic: false, size_bytes: 1 })),
  restore_backup: vi.fn(),
  remove_backup: vi.fn(),
  get_backup_schedule: vi.fn(() => ({ automatic: true, to_keep: 14 })),
  set_backup_schedule: vi.fn(),
};

afterEach(async () => {
  await server?.close();
  server = null;
  poked.length = 0;
  asked.length = 0;
});

// The owner's session cookie, and a read-only token as an Authorization header's value.
async function start(): Promise<{ admin: string; viewer: string }> {
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  const accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: "X-Sample", owner_password: { hash: hash_password(admin_password), identity: "admin" } });
  server = await build_server(app, { database: () => database, accounts, web_folder: "/nonexistent", changes: new EventStream(), backup_methods, routes });
  const signed_in = await server.inject({ method: "POST", url: "/api/login", payload: { password: admin_password } });
  const admin = signed_in.cookies.map((each) => `${each.name}=${each.value}`).join("; ");
  return { admin, viewer: `Bearer ${accounts.create_token({ name: "reader", read_only: true }).token}` };
}

// A session's cookie or a token's Authorization header.
function credentials(who: string): Record<string, string> {
  return who.startsWith("Bearer ") ? { authorization: who } : { cookie: who };
}

function call(method: string, payload: unknown, who: string) {
  return server!.inject({ method: "POST", url: `/api/fleet/${method}`, payload: payload as object, headers: credentials(who) });
}

async function mcp(who: string, method: string, params: unknown = {}): Promise<Record<string, unknown>> {
  const reply = await server!.inject({
    method: "POST",
    url: "/api/mcp",
    headers: { ...credentials(who), "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const data = /^data: (.+)$/m.exec(reply.body)?.[1] ?? reply.body;
  return (JSON.parse(data) as { result: Record<string, unknown> }).result;
}

// ============================================================================
// Route tables
// ============================================================================

describe("a host table answered by the app's own routes", () => {
  it("runs each call as its route, in order or by name, a read-only token kept to reading", async () => {
    const { admin, viewer } = await start();

    expect((await call("list_things", [], admin)).json()).toEqual([{ id: "a" }]);
    expect((await call("get_thing", { id: "a" }, admin)).json()).toEqual({ id: "a" });
    expect((await call("select_things", ["web-*"], admin)).json()).toEqual(["web-*"]);
    expect((await call("poke_thing", ["a"], viewer)).statusCode).toBe(403);
    expect((await call("poke_thing", ["a", true], admin)).json()).toEqual({ poked: "a" });

    expect(poked).toEqual([{ id: "a", body: { hard: true } }]);
    expect(asked).toEqual(expect.arrayContaining(["/api/things/:id/poke", "/api/things/:id"]));
    expect(app.is_read_only("select_things")).toBe(true);
    expect(app.is_read_only("poke_thing")).toBe(false);
  });

  it("documents the route table's calls as the routes they run", async () => {
    const { viewer } = await start();

    const document = (await server!.inject({ method: "GET", url: "/api/openapi.json", headers: credentials(viewer) })).json() as { paths: Record<string, Record<string, { operationId: string }>> };

    expect(document.paths["/api/things/{id}/poke"]!.post).toMatchObject({ operationId: "poke_thing" });
    expect(document.paths["/api/things/{id}"]!.get).toMatchObject({ operationId: "get_thing" });
    expect(document.paths["/api/call/get_settings"]).toBeDefined();
  });

  it("passes on a route's refusal in its own words and status", async () => {
    const { admin } = await start();

    const missing = await call("get_thing", ["b"], admin);

    expect(missing.statusCode).toBe(404);
    expect(missing.body).toBe("No thing named 'b'");
  });

  it("offers the route table and the server's backups as MCP tools, each run as the caller", async () => {
    const { admin, viewer } = await start();
    await mcp(viewer, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tests", version: "1" } });

    const { tools } = (await mcp(viewer, "tools/list")) as { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] };
    expect(tools.find((tool) => tool.name === "select_things")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "create_backup")?.annotations?.readOnlyHint).toBe(false);
    expect(tools.some((tool) => tool.name === "restore_backup")).toBe(false);

    const text = (result: Record<string, unknown>) => ((result as { content: { text: string }[] }).content[0]!.text);
    expect(text(await mcp(viewer, "tools/call", { name: "get_thing", arguments: { id: "a" } }))).toBe(JSON.stringify({ id: "a" }));
    expect((await mcp(viewer, "tools/call", { name: "poke_thing", arguments: { id: "a" } })).isError).toBe(true);
    expect(text(await mcp(viewer, "tools/call", { name: "list_backups", arguments: {} }))).toContain("x-sample-1.db");
    expect((await mcp(viewer, "tools/call", { name: "create_backup", arguments: {} })).isError).toBe(true);
    expect(text(await mcp(admin, "tools/call", { name: "create_backup", arguments: {} }))).toContain("x-sample-2.db");
    expect(text(await mcp(admin, "tools/call", { name: "get_backup_schedule", arguments: {} }))).toBe(JSON.stringify({ automatic: true, to_keep: 14 }));
  });
});

// ============================================================================
// Hardening
// ============================================================================

describe("the base server's hardening", () => {
  it("refuses a path spelled two ways and a body that is not JSON, trusts a proxy on this machine for the visitor's address, and sends an app's security headers", async () => {
    const { admin, viewer } = await start();

    expect((await server!.inject({ method: "GET", url: "/api/th%69ngs", headers: credentials(viewer) })).statusCode).toBe(400);
    expect((await server!.inject({ method: "GET", url: "/api/address", headers: { ...credentials(viewer), "x-forwarded-for": "203.0.113.7" }, remoteAddress: "127.0.0.1" })).body).toBe("203.0.113.7");
    const answer = await server!.inject({ method: "GET", url: "/api/things", headers: credentials(viewer) });
    expect(answer.headers["content-security-policy"]).toContain("script-src 'self' data:");
    expect(answer.headers["x-frame-options"]).toBe("DENY");
    const bad = await server!.inject({ method: "POST", url: "/api/things/a/poke", headers: { cookie: admin, "content-type": "application/json" }, payload: "{hard" });
    expect(bad.statusCode).toBe(400);
    expect(poked).toEqual([]);
  });
});

describe("an app whose older backups end otherwise", () => {
  it("names its backups with the end it gives", () => {
    const named = define_app({ ...sample_app_options, backup_prefix: "x-nix", backup_suffix: ".sqlite" });

    expect(named.backup_naming.name_for(new Date("2026-11-29T08:00:00Z"), true)).toMatch(/^x-nix-.*\.sqlite$/);
  });
});
