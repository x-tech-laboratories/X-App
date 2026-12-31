import { createHash } from "node:crypto";
import { Socket as DatagramSocket } from "node:dgram";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { this_device } from "../src/permission_store.ts";
import { define_app, define_feature, type App } from "../src/app/define.ts";
import { build_server, call_args, notify_through, plain_http_warning, read_https_files, run_server, watch_outside_changes, type RunningServer } from "../src/app/server.ts";
import { fetch_own_daemon, self_signed_certificate } from "../src/test_helpers.ts";
import type { HostContext } from "../src/app/services.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { AccountStore } from "../src/server/account_store.ts";
import { EventStream } from "../src/server/events.ts";
import { token_hash } from "../src/server/declared_tokens.ts";
import { hash_password } from "../src/server/passwords.ts";
import { file_sync_storage } from "../src/sync_file_storage.ts";
import { create_sync_peer } from "../src/sync_peer.ts";
import { sample_app, sample_app_options } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

let server: FastifyInstance | null = null;
let running: RunningServer | null = null;
let cookie = "";
let accounts: AccountStore;

const backup_methods = {
  list_backups: vi.fn(async () => []),
  create_backup: vi.fn(),
  restore_backup: vi.fn(),
  remove_backup: vi.fn(),
  get_backup_schedule: vi.fn(() => ({ automatic: true, to_keep: 14 })),
  set_backup_schedule: vi.fn(),
};

// A made-up password for the throwaway admin these tests sign in as.
const test_password = "sample test password";

afterEach(async () => {
  await server?.close();
  await running?.stop();
  server = null;
  running = null;
});

async function start(web_folder = "/nonexistent", app: App = sample_app): Promise<FastifyInstance> {
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: "X-Sample", owner_password: { hash: hash_password(test_password), identity: "admin" } });
  const sync = create_sync_peer({
    app: "x-sample",
    engine: sample_app.sync_engine,
    database: () => database,
    storage: file_sync_storage({ file: join(mkdtempSync(join(tmpdir(), "x-libs-app-peers-")), "sync-peers.json"), back_up_before_replace: vi.fn() }),
    device_name: "X-Sample test server",
    addresses: () => ["https://notes.example.org/api/"],
  });
  server = await build_server(app, { database: () => database, accounts, web_folder, sync, changes: new EventStream(), backup_methods });
  const signed_in = await server.inject({ method: "POST", url: "/api/login", payload: { password: test_password } });
  cookie = signed_in.cookies.map((each) => `${each.name}=${each.value}`).join("; ");
  return server;
}

// A port nothing listens on, since the server's config takes no port 0.
async function free_port(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// A call from the signed-in page.
function call(method: string, payload: unknown) {
  return server!.inject({ method: "POST", url: `/api/call/${method}`, payload: payload as object, headers: { cookie } });
}

// Sends one MCP request as a signed-in client speaking the 2025 protocol would, and gives back its result.
async function mcp(method: string, params: unknown = {}): Promise<Record<string, unknown>> {
  const reply = await server!.inject({
    method: "POST",
    url: "/api/mcp",
    headers: { cookie, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const data = /^data: (.+)$/m.exec(reply.body)?.[1] ?? reply.body;
  return (JSON.parse(data) as { result: Record<string, unknown> }).result;
}

// ============================================================================
// Server
// ============================================================================

describe("app server", () => {
  it("serves the built page beside the API", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-web-"));
    writeFileSync(join(folder, "index.html"), "<title>X-Sample</title>");
    await start(folder);

    expect((await server!.inject({ method: "GET", url: "/" })).body).toContain("X-Sample");
    expect((await server!.inject({ method: "GET", url: "/api/missing", headers: { cookie } })).statusCode).toBe(404);
  });

  it("answers the page's calls with JSON arguments, a bare string answer as JSON too", async () => {
    await start();

    const added = await call("add_note", ["Groceries"]);

    expect(added.headers["content-type"]).toContain("application/json");
    expect((await call("list_notes", [])).json()).toEqual([{ id: added.json(), title: "Groceries" }]);
    expect((await call("set_setting", ["currency", "JMD"])).statusCode).toBe(204);
  });

  it("takes a call's arguments by name as a JSON object, and refuses anything else", async () => {
    await start();

    expect((await call("set_setting", { value: "JMD", key: "currency" })).statusCode).toBe(204);

    expect((await call("get_settings", [])).json()).toMatchObject({ currency: "JMD" });
    expect((await call("rename_note", { id: "note-1" })).statusCode).toBe(400);
    expect((await call("drop_everything", [])).statusCode).toBeGreaterThanOrEqual(400);
    expect(() => call_args(sample_app, "list_notes", "5")).toThrow("JSON list or object");
  });

  it("lets the owner reach the server's backups and its own pairing, and a read-only token only read them", async () => {
    await start();
    const reader = { authorization: `Bearer ${accounts.create_token({ name: "reader", read_only: true }).token}` };

    const listed = await server!.inject({ method: "POST", url: "/api/backups/list_backups", payload: [], headers: { cookie } });
    const refused = await server!.inject({ method: "POST", url: "/api/backups/create_backup", payload: [], headers: reader });
    const pairing = await server!.inject({ method: "POST", url: "/api/sync/create_pairing_code", payload: [], headers: { cookie } });

    expect(listed.json()).toEqual([]);
    expect(refused.statusCode).toBe(403);
    expect(JSON.parse(pairing.body)).toHaveProperty("code");
    expect((await server!.inject({ method: "POST", url: "/api/call/list_notes", payload: [], headers: reader })).statusCode).toBe(200);
    expect((await server!.inject({ method: "POST", url: "/api/backups/list_backups", payload: { not: "a list" }, headers: { cookie } })).statusCode).toBe(400);
    expect((await server!.inject({ method: "POST", url: "/api/backups/drop_everything", payload: [], headers: { cookie } })).statusCode).toBe(404);
  });

  it("links a device that signs in to it with the owner's password, and takes it out of the group when it signs out", async () => {
    await start();
    // Every call to the server's address reaches this server, as the network would.
    const through_server: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body;
      const answer = await server!.inject({
        method: (init?.method ?? "GET") as "POST",
        url: url.pathname,
        headers: init?.headers as Record<string, string>,
        ...(body instanceof Uint8Array ? { payload: Buffer.from(body) } : body !== undefined ? { payload: String(body) } : {}),
      });
      return new Response(answer.statusCode === 204 ? null : new Uint8Array(answer.rawPayload), { status: answer.statusCode });
    };
    const laptop_database = new DatabaseSync(":memory:");
    sample_app.open_store(laptop_database);
    const laptop = create_sync_peer({
      app: "x-sample",
      engine: sample_app.sync_engine,
      database: () => laptop_database,
      storage: file_sync_storage({ file: join(mkdtempSync(join(tmpdir(), "x-libs-app-laptop-")), "sync-peers.json"), back_up_before_replace: vi.fn() }),
      device_name: "X-Sample on laptop",
      fetch: through_server,
    });

    await expect(laptop.sign_in_to_server("notes.example.org", { name: "admin", password: "a wrong password" })).rejects.toThrow("Wrong password.");
    const status = await laptop.sign_in_to_server("notes.example.org", { name: "admin", password: test_password });

    expect(status.server).toMatchObject({ address: "https://notes.example.org", user: "admin" });
    expect(status.peers.map((peer) => [peer.name, peer.state])).toEqual([["X-Sample test server", "idle"]]);
    const listed = (await server!.inject({ method: "POST", url: "/api/sync/get_sync_status", payload: [], headers: { cookie } })).json() as { peers: { name: string }[] };
    expect(listed.peers.map((peer) => peer.name)).toEqual(["X-Sample on laptop"]);

    const signed_out = await laptop.sign_out_of_server();
    expect(signed_out.server).toBeNull();
    const after = (await server!.inject({ method: "POST", url: "/api/sync/get_sync_status", payload: [], headers: { cookie } })).json() as { peers: unknown[] };
    expect(after.peers).toEqual([]);
  });

  it("signs a device in from the browser: the page approves the code the device shows, and the device links itself", async () => {
    await start();
    const through_server: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body;
      const answer = await server!.inject({
        method: (init?.method ?? "GET") as "POST",
        url: url.pathname,
        headers: init?.headers as Record<string, string>,
        ...(body instanceof Uint8Array ? { payload: Buffer.from(body) } : body !== undefined ? { payload: String(body) } : {}),
      });
      return new Response(answer.statusCode === 204 ? null : new Uint8Array(answer.rawPayload), { status: answer.statusCode });
    };
    const phone_database = new DatabaseSync(":memory:");
    sample_app.open_store(phone_database);
    const phone = create_sync_peer({
      app: "x-sample",
      engine: sample_app.sync_engine,
      database: () => phone_database,
      storage: file_sync_storage({ file: join(mkdtempSync(join(tmpdir(), "x-libs-app-phone-")), "sync-peers.json"), back_up_before_replace: vi.fn() }),
      device_name: "X-Sample on phone",
      fetch: through_server,
      sign_in_poll_ms: 5,
    });

    const started = await phone.start_server_sign_in("notes.example.org");
    expect(started.link).toBe(`https://notes.example.org/#/link-device?code=${started.code}`);
    expect(phone.get_status().server_sign_in?.code).toBe(started.code);

    const { token } = accounts.create_token({ name: "script", read_only: false });
    const by_token = await server!.inject({ method: "POST", url: "/api/login/device/approve", payload: { code: started.code }, headers: { authorization: `Bearer ${token}` } });
    expect(by_token.statusCode).toBe(403);
    const pending = await server!.inject({ method: "GET", url: `/api/login/device/pending?code=${started.code.toLowerCase().replace("-", " ")}`, headers: { cookie } });
    expect(pending.json()).toMatchObject({ device: "X-Sample on phone", code: started.code });
    const approved = await server!.inject({ method: "POST", url: "/api/login/device/approve", payload: { code: started.code }, headers: { cookie } });
    expect(approved.json()).toEqual({ device: "X-Sample on phone" });

    await vi.waitFor(() => expect(phone.get_status().server).toMatchObject({ address: "https://notes.example.org", user: "" }));
    expect(phone.get_status().server_sign_in).toBeNull();
    expect(phone.get_status().peers.map((peer) => peer.name)).toEqual(["X-Sample test server"]);
    expect(accounts.tokens().map((each) => each.name)).toContain("X-Sample on phone");
    expect((await server!.inject({ method: "POST", url: "/api/login/device/approve", payload: { code: started.code }, headers: { cookie } })).statusCode).toBe(404);
    expect((await server!.inject({ method: "POST", url: "/api/login/device/poll", payload: { poll: "made-up" } })).statusCode).toBe(404);
    expect((await server!.inject({ method: "POST", url: "/api/login/device/start", payload: {} })).statusCode).toBe(400);
    expect((await server!.inject({ method: "GET", url: "/api/login/device/pending?code=K7QM-4XPD" })).statusCode).toBe(401);
  });

  it("turns away a page that has not signed in, but not another device's sealed sync", async () => {
    await start();

    expect((await server!.inject({ method: "POST", url: "/api/call/list_notes", payload: [] })).statusCode).toBe(401);
    expect((await server!.inject({ method: "POST", url: "/api/sync/get_sync_status", payload: [] })).statusCode).toBe(401);
    const sealed = await server!.inject({ method: "POST", url: "/api/sync/peer", headers: { "content-type": "application/octet-stream" }, payload: Buffer.from("not sealed") });
    expect(sealed.statusCode).not.toBe(401);
  });

  it("refuses a token the calls, setting writes and backup calls only the user at the page may make", async () => {
    await start();
    const { token } = accounts.create_token({ name: "script", read_only: false });
    const as_token = (url: string, payload: unknown) => server!.inject({ method: "POST", url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });

    expect((await as_token("/api/call/clear_notes", [])).statusCode).toBe(403);
    expect((await as_token("/api/call/set_setting", ["notes.locked", true])).statusCode).toBe(403);
    expect((await as_token("/api/backups/restore_backup", ["sample-old.db"])).statusCode).toBe(403);
    expect(backup_methods.restore_backup).not.toHaveBeenCalled();
    expect((await as_token("/api/call/set_setting", ["currency", "EUR"])).statusCode).toBe(204);
    expect((await as_token("/api/backups/list_backups", [])).statusCode).toBe(200);
    // Asking another device and reading its answer are the page's alone, as the permission writes are.
    expect((await as_token("/api/sync/ask_device", ["SOMEDEVICE", "ping"])).statusCode).toBe(403);
    expect((await as_token("/api/sync/get_request", ["r1"])).statusCode).toBe(403);
    expect((await as_token("/api/sync/get_sync_status", [])).statusCode).toBe(200);
    expect((await server!.inject({ method: "POST", url: "/api/sync/get_request", payload: ["r1"], headers: { cookie } })).statusCode).not.toBe(403);
    expect((await as_token("/api/call/get_note_caller", [])).json()).toBe("program");

    expect((await server!.inject({ method: "POST", url: "/api/call/clear_notes", payload: [], headers: { cookie } })).statusCode).toBe(204);
    expect((await call("get_note_caller", [])).json()).toBe("page");
  });

  it("offers MCP no page-only call and refuses a user-only setting through it", async () => {
    await start();
    await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tests", version: "1" } });
    const { tools } = (await mcp("tools/list")) as { tools: { name: string }[] };

    expect(tools.map((tool) => tool.name)).not.toContain("clear_notes");
    expect(JSON.stringify(await mcp("tools/call", { name: "set_setting", arguments: { key: "notes.locked", value: true } }))).toContain(sample_app.page_only.refusal);
    expect(await mcp("tools/call", { name: "get_note_caller", arguments: {} })).toMatchObject({ content: [{ text: expect.stringContaining("program") }] });
  });

  it("names the session cookie after the app", async () => {
    await start();
    const signed_in = await server!.inject({ method: "POST", url: "/api/login", payload: { password: test_password } });
    expect(signed_in.cookies.map((each) => each.name)).toContain("x_sample_session");
  });

  it("describes every call in an OpenAPI document and serves them as MCP tools", async () => {
    await start();
    const document = (await server!.inject({ method: "GET", url: "/api/openapi.json", headers: { cookie } })).json() as { info: { title: string; version: string }; paths: Record<string, unknown> };
    expect(document.info).toMatchObject({ title: "X-Sample", version: "1.2.3" });
    expect(Object.keys(document.paths)).toContain("/api/call/add_note");

    await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tests", version: "1" } });
    const { tools } = (await mcp("tools/list")) as { tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] };
    expect(tools.find((tool) => tool.name === "list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "add_note")?.annotations?.readOnlyHint).toBe(false);

    await mcp("tools/call", { name: "add_note", arguments: { title: "From MCP" } });
    expect((await call("list_notes", [])).json()).toEqual([expect.objectContaining({ title: "From MCP" })]);
  });

  it("lists the calls behind search_tools unless the app lists them all", async () => {
    const { mcp_listing: _all, ...searched } = sample_app_options;
    await start("/nonexistent", define_app(searched) as unknown as App);
    await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tests", version: "1" } });
    const { tools } = (await mcp("tools/list")) as { tools: { name: string }[] };
    expect(tools.map((tool) => tool.name)).toEqual(["search_tools", "run_read_tool", "run_tool"]);

    const found = (await mcp("tools/call", { name: "search_tools", arguments: { query: "backups" } })) as { content: { text: string }[] };
    expect(JSON.parse(found.content[0]!.text).tools.map((tool: { name: string }) => tool.name)).toContain("list_backups");
    await mcp("tools/call", { name: "run_tool", arguments: { name: "add_note", arguments: { title: "Found" } } });
    expect((await call("list_notes", [])).json()).toEqual([expect.objectContaining({ title: "Found" })]);
  });
});

// ============================================================================
// Running
// ============================================================================

describe("run_server", { timeout: 30_000 }, () => {
  it("starts from the config the environment names, with accounts from the file beside it", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-run-"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), sync_address: "https://notes.example.org/api/" }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const port = await free_port();
    const stop_announcing = vi.fn();
    const announce = vi.fn(() => ({ stop: stop_announcing }));

    running = await run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(port), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file },
      announce,
    });
    const signed_in = await running.server.inject({ method: "POST", url: "/api/login", payload: { password: test_password } });

    expect(running.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(signed_in.statusCode).toBeLessThan(300);
    // It announces where its sign-in is on the local network, and stops announcing when it stops.
    expect(announce).toHaveBeenCalledWith(expect.objectContaining({ app: "x-sample", address: "https://notes.example.org", port }));
    await running.stop();
    expect(stop_announcing).toHaveBeenCalled();
  });

  it("serves https with the certificate and key the config names, and says nothing of plain http", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-https-"));
    const { certificate_file, key_file } = self_signed_certificate();
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), https_cert_file: certificate_file, https_key_file: key_file }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    running = await run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "0.0.0.0"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file },
    });
    const signed_in = await fetch_own_daemon(`${running.address.replace("0.0.0.0", "127.0.0.1")}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: test_password }) });

    expect(running.address).toMatch(/^https:\/\//);
    expect(signed_in.status).toBeLessThan(300);
    expect(warn.mock.calls.flat().join(" ")).not.toContain("plain http");
  });

  it("warns at start when other devices reach its page over plain http", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-plain-"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups") }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    running = await run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "0.0.0.0"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file },
    });

    expect(running.address).toMatch(/^http:\/\//);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("plain http on 0.0.0.0"));
  });

  it("moves accounts an older version kept in the data's own file into accounts.db, once, after a backup", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-move-"));
    mkdirSync(join(folder, "data"));
    const old = new DatabaseSync(join(folder, "data", "sample.db"));
    sample_app.open_store(old);
    const old_accounts = new AccountStore({ database: old, app_name: "X-Sample" });
    const { token } = old_accounts.create_token({ name: "laptop", read_only: false });
    old.close();
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups") }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);

    running = await run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file },
    });
    const listed = await running.server.inject({ method: "POST", url: "/api/call/list_notes", payload: [], headers: { authorization: `Bearer ${token}` } });

    expect(listed.statusCode).toBe(200);
    expect(readdirSync(join(folder, "backups")).length).toBeGreaterThan(0);
  });

  it("runs the app's services with the config's plugins folder, its declarations and named events, and stops them first", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-services-"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), plugins_folder: join(folder, "plugins"), extra: "kept" }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    let context: HostContext | null = null;
    let ids: { given?: string | undefined; stored: string } = { stored: "" };
    const stopped = vi.fn();

    running = await run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file, X_SAMPLE_DECLARED_FILE: "" },
      services: (given) => {
        context = given;
        ids = { given: given.device_id?.(), stored: this_device(given.database()) };
        given.side_database("index");
        return { stop: () => void stopped(given.database().prepare("SELECT 1 AS open").get()) };
      },
    });
    await running.stop();
    running = null;

    expect(context).toMatchObject({ kind: "server", plugins_folder: join(folder, "plugins"), declared_file: "", config: { extra: "kept" } });
    expect(context!.device_name).toMatch(/^X-Sample server on /);
    // This device's sync id, as the permission lists name it.
    expect(ids.given).toBe(ids.stored);
    expect(ids.given).not.toBe("");
    expect(stopped).toHaveBeenCalledWith({ open: 1 });
    expect(existsSync(join(folder, "data", "sample-index.db"))).toBe(true);
  });
});

describe("the services' ask_device on the server", { timeout: 30_000 }, () => {
  it("hands it to the services alone: a token, the API and MCP cannot reach it and write no request", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-ask-"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups") }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    let context: HostContext | null = null;
    running = await run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file, X_SAMPLE_DECLARED_FILE: "" },
      services: (given) => {
        context = given;
        return { stop: () => undefined };
      },
    });
    const accounts_file = new DatabaseSync(join(folder, "data", "accounts.db"));
    const store = new AccountStore({ database: accounts_file, app_name: "X-Sample" });
    const { token } = store.create_token({ name: "script", read_only: false });
    const headers = { authorization: `Bearer ${token}` };
    const requests = () => (context!.database().prepare("SELECT count(*) AS n FROM command_requests").get() as { n: number }).n;

    // The services have it, and it runs the sync peer's own checks.
    expect(context!.ask_device).toEqual(expect.any(Function));
    await expect(context!.ask_device!("NOTADEVICE", "ping")).rejects.toThrow("is not one of this device's devices");
    // A token is refused the page's call, and no path of its own serves the services' one.
    expect((await running.server.inject({ method: "POST", url: "/api/sync/ask_device", payload: ["NOTADEVICE", "ping"], headers })).statusCode).toBe(403);
    // The page's streams are the page's alone too.
    expect(context!.open_stream).toEqual(expect.any(Function));
    for (const [method, payload] of [["open_stream", ["NOTADEVICE", "echo"]], ["send_to_stream", ["ID", []]], ["receive_from_stream", ["ID"]], ["close_stream", ["ID"]], ["cancel_stream", ["ID"]]] as const) {
      expect((await running.server.inject({ method: "POST", url: `/api/sync/${method}`, payload: [...payload], headers })).statusCode).toBe(403);
    }
    for (const url of ["/api/call/open_stream", "/api/call/ask_device", "/api/host/ask_device", "/api/services/ask_device"]) {
      expect((await running.server.inject({ method: "POST", url, payload: ["NOTADEVICE", "ping"], headers })).statusCode).toBeGreaterThanOrEqual(400);
    }
    const document = (await running.server.inject({ method: "GET", url: "/api/openapi.json", headers })).json() as { paths: Record<string, unknown> };
    expect(Object.keys(document.paths).filter((path) => path.includes("ask_device") || path.includes("stream"))).toEqual([]);
    const mcp_headers = { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
    const mcp_call = async (method: string, params: unknown) => {
      const reply = await running!.server.inject({ method: "POST", url: "/api/mcp", headers: mcp_headers, payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      return JSON.parse(/^data: (.+)$/m.exec(reply.body)?.[1] ?? reply.body) as { result?: Record<string, unknown>; error?: unknown };
    };
    await mcp_call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tests", version: "1" } });
    const listed = await mcp_call("tools/list", {});
    expect((listed.result!.tools as { name: string }[]).map((tool) => tool.name).filter((name) => name === "ask_device" || name.includes("stream"))).toEqual([]);
    const called = await mcp_call("tools/call", { name: "ask_device", arguments: { device: "NOTADEVICE", command: "ping" } });
    expect(called.error ?? called.result?.isError).toBeTruthy();
    expect(requests()).toBe(0);
    accounts_file.close();
  });
});

describe("a config whose announce_on_network is neither true nor false", () => {
  it.each(["false", "off", 0, "", null])("stops the server starting when it is %j, naming the key and the value", async (value) => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-mistyped-"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), announce_on_network: value }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);

    const started = run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file },
    });

    await expect(started).rejects.toThrow(`announce_on_network in the config must be true or false, not ${JSON.stringify(value)}.`);
    expect(existsSync(join(folder, "data"))).toBe(false);
  });
});

describe("a server's announce_on_network", { timeout: 30_000 }, () => {
  // The server's last words on the network go to the recording too, so it stops before the real sockets are back.
  afterEach(async () => {
    await running?.stop();
    running = null;
    vi.restoreAllMocks();
  });

  // Starts a server with a sync address and the real announcements, recording each UDP port bound and each datagram, none of which leaves.
  async function start_recorded(announce_on_network?: boolean) {
    const sent: string[] = [];
    const bound_ports: unknown[] = [];
    const bind = DatagramSocket.prototype.bind as (this: DatagramSocket, ...args: unknown[]) => DatagramSocket;
    vi.spyOn(DatagramSocket.prototype, "bind").mockImplementation(function (this: DatagramSocket, ...args: unknown[]) {
      const [first] = args;
      bound_ports.push(typeof first === "object" && first !== null ? (first as { port?: number }).port : first);
      return bind.apply(this, args);
    });
    vi.spyOn(DatagramSocket.prototype, "send").mockImplementation((...args: unknown[]) => {
      sent.push(Buffer.from(args[0] as Uint8Array).toString("latin1"));
      const done = args.at(-1);
      if (typeof done === "function") queueMicrotask(() => done(null, 0));
    });
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-quiet-"));
    const config = join(folder, "config.json");
    const sync_port = await free_port();
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), sync_address: "https://notes.example.org/api/", sync_port, announce_on_network }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);

    running = await run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file },
    });
    return { sent, bound_ports, sync_port };
  }

  // Long enough for each announcement and search to begin, as they all have in the tests with the setting on.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));
  // Service names as an mDNS packet holds them, each part after its length.
  const sign_in_service = "x-app-server\x04_tcp";
  const device_service = "_x-sample\x04_udp";
  // A router is searched for on each address other devices could reach, so not where there is only loopback.
  const has_network = Object.values(networkInterfaces()).flat().some((each) => each && !each.internal && !/^(169\.254\.|fe80)/.test(each.address));

  // What the server tells its page of itself, signed in as the owner.
  async function read_status(): Promise<{ quiet?: boolean }> {
    const signed_in = await running!.server.inject({ method: "POST", url: "/api/login", payload: { password: test_password } });
    const headers = { cookie: signed_in.cookies.map((each) => `${each.name}=${each.value}`).join("; ") };
    return (await running!.server.inject({ method: "POST", url: "/api/sync/get_sync_status", payload: [], headers })).json();
  }

  it.each([true, undefined])("announces its sign-in, looks for devices and searches for a router when it is %s", async (setting) => {
    const { sent, bound_ports } = await start_recorded(setting);
    // With only loopback no router search comes, which only the settle time can show.
    if (!has_network) await settle();

    await vi.waitFor(() => {
      expect(sent.some((datagram) => datagram.includes(sign_in_service))).toBe(true);
      expect(sent.some((datagram) => datagram.includes(device_service))).toBe(true);
      expect(sent.some((datagram) => datagram.startsWith("M-SEARCH"))).toBe(has_network);
      expect(bound_ports).toContain(5353);
      expect(bound_ports.includes(1900)).toBe(has_network);
    }, { timeout: 15_000, interval: 50 });
    expect((await read_status()).quiet).toBeUndefined();
  });

  it("announces no sign-in when it is false", async () => {
    const { sent } = await start_recorded(false);
    await settle();

    expect(sent.filter((datagram) => datagram.includes(sign_in_service))).toEqual([]);
  });

  it("neither looks for devices nor answers them over mDNS when it is false", async () => {
    const { sent, bound_ports } = await start_recorded(false);
    await settle();

    expect(sent.filter((datagram) => datagram.includes(device_service))).toEqual([]);
    expect(bound_ports).not.toContain(5353);
  });

  it("searches for no router when it is false", async () => {
    const { sent, bound_ports } = await start_recorded(false);
    await settle();

    expect(sent.filter((datagram) => datagram.startsWith("M-SEARCH"))).toEqual([]);
    expect(bound_ports).not.toContain(1900);
  });

  it("sends no datagram at all when it is false, and still takes connections on its sync port and tells its page it is quiet", async () => {
    const { sent, bound_ports, sync_port } = await start_recorded(false);
    await settle();
    const connected = await new Promise<boolean>((resolve) => {
      const socket = connect(sync_port, "127.0.0.1", () => (socket.destroy(), resolve(true)));
      socket.once("error", () => resolve(false));
    });

    expect(sent).toEqual([]);
    expect(bound_ports.filter((port) => port !== sync_port)).toEqual([]);
    expect(connected).toBe(true);
    expect((await read_status()).quiet).toBe(true);
  });
});

describe("run_server's sign-in from its config", { timeout: 30_000 }, () => {
  it("signs the owner in with a bare hash, and believes a trusted proxy's header only when it names the owner the config names", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-signin-"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), admin_name: "Root", proxy_user_header: "X-Remote-User" }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const with_prefs = define_app({
      ...sample_app_options,
      account_prefs: { keys: { layout: (value) => (typeof value === "string" ? value : null) } },
    });

    running = await run_server(with_prefs, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file, X_SAMPLE_DECLARED_FILE: "" },
    });
    const app_server = running.server;

    const as_owner = await app_server.inject({ method: "POST", url: "/api/login", payload: { password: test_password } });
    const session = as_owner.cookies.map((each) => `${each.name}=${each.value}`).join("; ");
    const proxied = await app_server.inject({ method: "GET", url: "/api/me", headers: { "x-remote-user": "Root" } });
    const someone_else = await app_server.inject({ method: "GET", url: "/api/me", headers: { "x-remote-user": "vera" } });
    const from_elsewhere = await app_server.inject({ method: "GET", url: "/api/me", headers: { "x-remote-user": "root" }, remoteAddress: "192.168.1.20" });

    const kept = await app_server.inject({ method: "PUT", url: "/api/account/prefs/layout", headers: { cookie: session }, payload: { value: "wide" } });
    const read_back = await app_server.inject({ method: "GET", url: "/api/account/prefs/layout", headers: { cookie: session } });
    const unknown_key = await app_server.inject({ method: "GET", url: "/api/account/prefs/other", headers: { cookie: session } });

    expect(as_owner.statusCode).toBe(204);
    expect(kept.statusCode).toBe(200);
    expect(read_back.json()).toMatchObject({ key: "layout", value: "wide" });
    expect(unknown_key.statusCode).toBe(404);
    const dashboards = await app_server.inject({ method: "PUT", url: "/api/account/prefs/dashboards", headers: { cookie: session }, payload: { value: { overview: [{ id: "main", name: "Main", cards: [], places: [] }], "": [] } } });
    expect(dashboards.json().value).toEqual({ overview: [{ id: "main", name: "Main", cards: [], places: [] }] });
    expect(proxied.statusCode).toBe(200);
    expect(proxied.json()).toMatchObject({ via: "proxy" });
    expect(someone_else.statusCode).toBe(401);
    expect(from_elsewhere.statusCode).toBe(401);
    expect((await app_server.inject({ method: "GET", url: "/api/users", headers: { cookie: session } })).statusCode).toBe(404);
  });
});

describe("run_server for an app with synced files", { timeout: 30_000 }, () => {
  it("keeps them beside the data, hands them to its services and serves them by name to those signed in", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-files-"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups") }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const bytes = new TextEncoder().encode("a cover");
    const name = createHash("sha256").update(bytes).digest("hex");
    const with_files = define_app({ ...sample_app_options, synced_files: { folder: "covers", referenced: () => [name] } });
    let context: HostContext | null = null;

    running = await run_server(with_files, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file, X_SAMPLE_DECLARED_FILE: "" },
      services: async (given) => {
        context = given;
        await given.files!.write(name, bytes);
        return { stop: () => undefined };
      },
    });
    const app_server = running.server;
    const signed_in = await app_server.inject({ method: "POST", url: "/api/login", payload: { password: test_password } });
    const session = signed_in.cookies.map((each) => `${each.name}=${each.value}`).join("; ");

    const served = await app_server.inject({ method: "GET", url: `/api/files/${name}`, headers: { cookie: session } });
    const missing = await app_server.inject({ method: "GET", url: `/api/files/${"0".repeat(64)}`, headers: { cookie: session } });
    const not_a_name = await app_server.inject({ method: "GET", url: "/api/files/cover.jpg", headers: { cookie: session } });
    const anonymous = await app_server.inject({ method: "GET", url: `/api/files/${name}` });

    expect(context!.files).not.toBeNull();
    expect(existsSync(join(folder, "data", "covers"))).toBe(true);
    expect(served.statusCode).toBe(200);
    expect(served.rawPayload.toString()).toBe("a cover");
    expect(served.headers["cache-control"]).toContain("immutable");
    expect(missing.statusCode).toBe(404);
    expect(not_a_name.statusCode).toBe(404);
    expect(anonymous.statusCode).toBe(401);
  });
});

describe("token scopes an app declares", () => {
  it("are offered at the Accounts page, and keep a token to reading and its scope's calls", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-scopes-"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), plugins_folder: join(folder, "plugins"), session_seconds: 600 }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const scoped = define_app({ ...sample_app_options, token_scopes: { add_notes: { label: "Add notes", calls: ["add_note"] } } }) as unknown as App;

    running = await run_server(scoped, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file },
    });
    const signed_in = await running.server.inject({ method: "POST", url: "/api/login", payload: { password: test_password } });
    const cookies = Object.fromEntries(signed_in.cookies.map((each) => [each.name, each.value]));
    expect((await running.server.inject({ url: "/api/account/token_scopes", cookies })).json()).toEqual([{ id: "add_notes", label: "Add notes", hint: "", calls: ["add_note"] }]);
    const made = (await running.server.inject({ method: "POST", url: "/api/account/tokens", cookies, payload: { name: "adder", scope: "add_notes" } })).json() as { token: string };
    const as_adder = { authorization: `Bearer ${made.token}` };

    expect((await running.server.inject({ method: "POST", url: "/api/call/add_note", payload: ["Milk"], headers: as_adder })).statusCode).toBe(200);
    expect((await running.server.inject({ method: "POST", url: "/api/call/list_notes", payload: [], headers: as_adder })).statusCode).toBe(200);
    expect((await running.server.inject({ method: "POST", url: "/api/call/clear_notes", payload: [], headers: as_adder })).statusCode).toBe(403);
  });

  it("may name only calls the app has", () => {
    expect(() => define_app({ ...sample_app_options, token_scopes: { tidy: { label: "Tidy", calls: ["clear_notes", "burn_notes"] } } })).toThrow("X-Sample's token scope tidy names burn_notes, which the app has no call for.");
  });
});

describe("run_server for an app whose server is the only copy", () => {
  it("keeps no sync peer, serves the config's theme openly, reads its tokens and hands its services the config file", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-portal-"));
    const config = join(folder, "config.json");
    const scraper = "scraper-token-0123456789abcdef";
    writeFileSync(config, JSON.stringify({
      database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), plugins_folder: join(folder, "plugins"), session_seconds: 600, theme: { scheme: "dark", colors: { accent: "#7c3aed" } },
      tokens: [{ name: "prometheus", token_hash: token_hash(scraper), scope: "read" }, { name: "cron", token_hash: token_hash("push-token-0123456789abcdef"), scope: "push" }],
    }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    let context: HostContext | null = null;
    const watched = define_app({
      ...sample_app_options,
      sync: false,
      declared_tokens: { key: "tokens", scopes: { read: { signs_in: true, read_only: true }, push: { signs_in: false, read_only: true } } },
    }) as unknown as App;

    running = await run_server(watched, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file, X_SAMPLE_DECLARED_FILE: "" },
      services: (given) => ((context = given), { stop: () => undefined }),
    });
    const as_scraper = { authorization: `Bearer ${scraper}` };
    const admin = ((await running.server.inject({ method: "POST", url: "/api/login", payload: { password: test_password, device: "tests" } })).json() as { token: string }).token;

    expect((await running.server.inject({ method: "POST", url: "/api/call/list_notes", payload: [], headers: as_scraper })).statusCode).toBe(200);
    expect((await running.server.inject({ method: "POST", url: "/api/sync/get_sync_status", payload: [], headers: { authorization: `Bearer ${admin}` } })).statusCode).toBe(404);
    expect(existsSync(join(folder, "data", "sync-peers.json"))).toBe(false);
    expect((await running.server.inject({ method: "GET", url: "/api/theme" })).json()).toEqual({ scheme: "dark", colors: { accent: "#7c3aed" } });
    expect((await running.server.inject({ method: "GET", url: "/api/plugins/index.json", headers: { authorization: `Bearer ${admin}` } })).json()).toEqual({ entries: [], problems: [] });
    expect(context!.config_file).toBe(config);
    expect(context!.declared_tokens().map((token) => [token.name, token.signs_in])).toEqual([["prometheus", true], ["cron", false]]);

    context!.reread_declared_tokens({ tokens: [] });
    expect((await running.server.inject({ method: "POST", url: "/api/call/list_notes", payload: [], headers: as_scraper })).statusCode).toBe(401);
    expect(context!.declared_tokens()).toEqual([]);

    // A skipped entry and a token in plain text are said, never silently dropped, and the advice names no command.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    context!.reread_declared_tokens({ tokens: [{ name: "nameless scope" }, { name: "plain", scope: "push", token: "p".repeat(40) }] });
    expect(error.mock.calls.flat().join("\n")).toContain('token "nameless scope" has scope ""');
    const warned = warn.mock.calls.flat().join("\n");
    expect(warned).toContain('token "plain" is written in plaintext');
    expect(warned).not.toContain("token new");
    expect(context!.declared_tokens().map((token) => token.name)).toEqual(["plain"]);
  });
});

describe("a server's sign-in rules from its config", { timeout: 30_000 }, () => {
  it.each([
    ["second_factor_required", { second_factor_required: true }],
    ["an older config's second_factor_from", { second_factor_from: "admin" }],
  ])("makes the owner set up a second factor first with %s, and keeps tokens to the longest the config allows", async (_name, rule) => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-sign-in-"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), ...rule, token_days: 30 }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);

    running = await run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file, X_SAMPLE_DECLARED_FILE: "" },
    });
    const signed_in = await running.server.inject({ method: "POST", url: "/api/login", payload: { password: test_password } });
    const session = signed_in.cookies.map((each) => `${each.name}=${each.value}`).join("; ");
    const me = (await running.server.inject({ method: "GET", url: "/api/me", headers: { cookie: session } })).json() as { second_factor_needed: boolean; longest_token_days: number | null };

    expect(me).toMatchObject({ second_factor_needed: true, longest_token_days: 30 });
  });
});

describe("a server's own notices, changes and plugins", { timeout: 30_000 }, () => {
  it("tells the services of each change, serves the plugins' page sides and reads the config's notice channels", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-notices-"));
    mkdirSync(join(folder, "plugins"));
    const config = join(folder, "config.json");
    writeFileSync(config, JSON.stringify({ database: join(folder, "data", "sample.db"), backups_folder: join(folder, "backups"), plugins_folder: join(folder, "plugins"), notify_channels: [] }));
    const password_file = join(folder, "password.hash");
    writeFileSync(password_file, `admin:${hash_password(test_password)}\n`);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const changes: unknown[] = [];
    let context: HostContext | null = null;

    running = await run_server(sample_app, {
      web_folder: pathToFileURL(join(folder, "web")),
      argv: ["--port", String(await free_port()), "--host", "127.0.0.1"],
      env: { X_SAMPLE_CONFIG: config, X_SAMPLE_PASSWORD_HASH_FILE: password_file, X_SAMPLE_DECLARED_FILE: "" },
      services: (given) => ((context = given), { stop: () => undefined, after_change: (change) => void changes.push(change) }),
    });
    const signed_in = await running.server.inject({ method: "POST", url: "/api/login", payload: { password: test_password } });
    const cookie = String(signed_in.headers["set-cookie"]).split(";")[0]!;
    await running.server.inject({ method: "POST", url: "/api/call/add_note", payload: ["Groceries"], headers: { cookie } });
    await running.server.inject({ method: "POST", url: "/api/call/add_note", payload: ["Errands"], headers: { cookie } });
    const plugins = await running.server.inject({ method: "GET", url: "/api/plugins/index.json", headers: { cookie } });

    // The first change since opening cannot say what it touched.
    expect(changes).toEqual([null, { tables: expect.arrayContaining(["notes"]) }]);
    expect(plugins.statusCode).toBe(200);
    expect(plugins.json()).toMatchObject({ entries: [] });

    // With no channels, a notice and its withdrawal only reach the pages.
    context!.notify({ kind: "done", title: "Done", body: "", key: "job-1", url: "" });
    context!.withdraw("job-1");
  });

  it("passes a notice through every channel, a critical one as a warning, a failing channel only logged", async () => {
    const sent: unknown[] = [];
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const working = async (notification: unknown) => void sent.push(notification);
    const failing = async () => {
      throw new Error("offline");
    };

    notify_through([working, failing], { kind: "pair", title: "Pairing", body: "A phone asks to pair.", key: "pair-1", url: "", urgency: "critical" });
    notify_through([working], { kind: "ping", title: "Ping", body: "", key: "ping-1", url: "" });
    await vi.waitFor(() => expect(warned).toHaveBeenCalledWith("notify: offline"));

    expect(sent).toEqual([
      { title: "Pairing", body: "A phone asks to pair.", level: "warning" },
      { title: "Ping", body: "", level: "info" },
    ]);
  });
});

// ============================================================================
// Tools and outside writes
// ============================================================================

describe("app server tools", () => {
  it("serves the app's own tools over MCP in place of its page's calls", async () => {
    const tools = define_feature({
      id: "tools",
      migrations: [],
      tables: [],
      methods: { count_notes: (database: SqlDatabase) => (database.prepare("SELECT COUNT(*) AS count FROM notes").get() as { count: number }).count },
      api: { count_notes: { description: "How many notes there are.", params: [] } },
    });
    await start("/nonexistent", define_app({ ...sample_app_options, tools }) as unknown as App);
    await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tests", version: "1" } });
    const { tools: listed } = (await mcp("tools/list")) as { tools: { name: string }[] };

    expect(listed.map((each) => each.name)).toEqual(["count_notes", "list_added_plugins", "list_backups", "create_backup", "get_backup_schedule"]);
    expect(await mcp("tools/call", { name: "count_notes", arguments: {} })).toMatchObject({ content: [{ text: "0" }] });
    expect((await call("list_notes", [])).statusCode).toBe(200);
  });
});

describe("watch_outside_changes", () => {
  it("tells of another connection's commit but not of its own, and moves to a restored connection", async () => {
    vi.useFakeTimers();
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-outside-"));
    const file = join(folder, "sample.db");
    let own = new DatabaseSync(file);
    own.exec("CREATE TABLE notes (id TEXT)");
    const other = new DatabaseSync(file);
    const on_change = vi.fn();
    const stop = watch_outside_changes(() => own, on_change, 100);

    own.exec("INSERT INTO notes VALUES ('mine')");
    await vi.advanceTimersByTimeAsync(100);
    expect(on_change).not.toHaveBeenCalled();
    other.exec("INSERT INTO notes VALUES ('theirs')");
    await vi.advanceTimersByTimeAsync(100);
    expect(on_change).toHaveBeenCalledOnce();

    own.close();
    await vi.advanceTimersByTimeAsync(100);
    own = new DatabaseSync(file);
    await vi.advanceTimersByTimeAsync(200);
    expect(on_change).toHaveBeenCalledOnce();

    stop();
    own.close();
    other.close();
    vi.useRealTimers();
  });
});

describe("https for a server", () => {
  it("says nothing on this machine or with https, and names both ways out otherwise", () => {
    expect(plain_http_warning("127.0.0.1", false, "X_SAMPLE")).toBeNull();
    expect(plain_http_warning("localhost", false, "X_SAMPLE")).toBeNull();
    expect(plain_http_warning("0.0.0.0", true, "X_SAMPLE")).toBeNull();
    const warning = plain_http_warning("192.168.1.5", false, "X_SAMPLE")!;
    expect(warning).toContain("plain http on 192.168.1.5");
    expect(warning).toContain("https_cert_file and https_key_file");
    expect(warning).toContain("reverse proxy on this machine");
  });

  it("takes the files from the environment over the config, and refuses a certificate without its key", () => {
    const { certificate_file, key_file } = self_signed_certificate();
    expect(read_https_files({}, "X_SAMPLE", {})).toBeNull();
    expect(read_https_files({ https_cert_file: "/missing.pem", https_key_file: "/missing.key" }, "X_SAMPLE", { X_SAMPLE_HTTPS_CERT_FILE: certificate_file, X_SAMPLE_HTTPS_KEY_FILE: key_file })?.cert.toString()).toContain("BEGIN CERTIFICATE");
    expect(() => read_https_files({ https_cert_file: certificate_file }, "X_SAMPLE", {})).toThrow(/both a certificate and its key/);
  });
});
