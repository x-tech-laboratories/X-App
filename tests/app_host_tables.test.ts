import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { start_daemon, type Daemon } from "../src/app/daemon.ts";
import { build_server } from "../src/app/server.ts";
import type { AppNotice } from "../src/app/protocol.ts";
import type { HostContext, HostServices } from "../src/app/services.ts";
import { call_daemon, follow_daemon_events } from "../src/local_daemon.ts";
import { AccountStore } from "../src/server/account_store.ts";
import { EventStream } from "../src/server/events.ts";
import { hash_password } from "../src/server/passwords.ts";
import { define_app, type App } from "../src/app/define.ts";
import { current_viewer } from "../src/server/viewer_scope.ts";
import { sample_app_options, sample_app_with_tables, sample_table_services } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

const app = sample_app_with_tables;
const admin_password = "sample test password";
const user_password = "another test password";
let server: FastifyInstance | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
});

const no_backups = { list_backups: vi.fn(async () => []), create_backup: vi.fn(), restore_backup: vi.fn(), remove_backup: vi.fn(), get_backup_schedule: vi.fn(() => ({ automatic: true, to_keep: 14 })), set_backup_schedule: vi.fn() };

// A server whose services may not have started yet, with an admin and a plain user signed in by token.
async function start_server(services?: () => HostServices) {
  const started: HostServices = { stop: () => undefined, ...sample_table_services() };
  services ??= () => started;
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  const accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: app.name, declared: new Map([["admin", hash_password(admin_password)]]) });
  accounts.create_user({ name: "user", role: "user", access: null, password: user_password });
  const changes = new EventStream();
  server = await build_server(app, { database: () => database, accounts, web_folder: "/nonexistent", changes, backup_methods: no_backups, services });
  const token_of = async (name: string, password: string) => ((await server!.inject({ method: "POST", url: "/api/login", payload: { name, password, device: "tests" } })).json() as { token: string }).token;
  return { changes, admin: await token_of("admin", admin_password), user: await token_of("user", user_password) };
}

function post(path: string, token: string, payload: unknown = []) {
  return server!.inject({ method: "POST", url: path, payload: payload as object, headers: { authorization: `Bearer ${token}` } });
}

async function mcp(token: string, method: string, params: unknown = {}): Promise<Record<string, unknown>> {
  const reply = await server!.inject({
    method: "POST",
    url: "/api/mcp",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const data = /^data: (.+)$/m.exec(reply.body)?.[1] ?? reply.body;
  return JSON.parse(data) as Record<string, unknown>;
}

async function free_port(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 200 && !(await check()); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
}

// ============================================================================
// Definition
// ============================================================================

describe("host tables in the app's definition", () => {
  it("say which tables each host answers, and which the network reaches", () => {
    expect(app.tables_on("server", true)).toEqual(["files", "status"]);
    expect(app.tables_on("desktop", true)).toEqual(["files", "jobs", "status"]);
    expect(app.tables_on("desktop", false)).toEqual(["files", "jobs", "status", "keys"]);
    expect(app.table_of_call("start_job", "desktop")).toBe("jobs");
    expect(app.table_of_call("start_job", "server")).toBeNull();
    expect(app.table_of_call("get_key", "desktop")).toBeNull();
  });

  it("give each a bridge under the app's prefix", () => {
    expect(app.bridges.host_tables.files!.api_name).toBe("x_sample_files");
    expect(app.bridges.remote_access.api_name).toBe("x_sample_remote");
    expect(app.bridges.host.api_name).toBe("x_sample_host");
  });
});

// ============================================================================
// Server
// ============================================================================

describe("host tables on the server", () => {
  it("answer an admin's calls by list or by name and tell other pages of a write", async () => {
    const { admin, changes } = await start_server();
    const announced = vi.spyOn(changes, "announce_change");

    expect((await post("/api/files/add_file", admin, ["notes.txt"])).statusCode).toBe(204);
    expect((await post("/api/files/add_file", admin, { name: "todo.txt" })).statusCode).toBe(204);
    const listed = await post("/api/files/list_files", admin);
    expect(listed.json()).toEqual(["notes.txt", "todo.txt"]);
    expect(listed.headers["cache-control"]).toBe("no-store");
    expect(announced).toHaveBeenCalledTimes(2);
  });

  it("keep an admin's tables from anyone else, and answer what anyone signed in may read", async () => {
    const { user } = await start_server();

    expect((await post("/api/files/list_files", user)).statusCode).toBe(403);
    expect((await post("/api/status/get_status", user)).json()).toBe("fine");
  });

  it("leave out the tables only a desktop answers and those kept to its own window", async () => {
    const { admin } = await start_server();

    expect((await post("/api/jobs/start_job", admin, ["echo"])).statusCode).toBe(404);
    expect((await post("/api/keys/get_key", admin)).statusCode).toBe(404);
    expect((await post("/api/files/drop_all", admin)).statusCode).toBe(404);
  });

  it("say the server is still starting until its services hand in the tables", async () => {
    const { admin } = await start_server(() => ({ stop: () => undefined }));

    const early = await post("/api/files/list_files", admin);
    expect(early.statusCode).toBe(503);
    expect(early.body).toContain("still starting");
  });

  it("tell each viewer what they may reach", async () => {
    const { admin, user } = await start_server();

    expect((await post("/api/host/get_host_abilities", admin)).json()).toEqual({ admin: true, tables: ["files", "status"] });
    expect((await post("/api/host/get_host_abilities", user)).json()).toEqual({ admin: false, tables: ["status"] });
  });

  it("are described in OpenAPI under their own paths", async () => {
    const { admin } = await start_server();
    const document = (await server!.inject({ method: "GET", url: "/api/openapi.json", headers: { authorization: `Bearer ${admin}` } })).json() as { paths: Record<string, unknown> };

    expect(Object.keys(document.paths)).toEqual(expect.arrayContaining(["/api/call/list_notes", "/api/files/list_files", "/api/status/get_status"]));
    expect(Object.keys(document.paths)).not.toContain("/api/jobs/start_job");
  });

  it("are MCP tools beside the data calls, an admin's refused to anyone else", async () => {
    const { admin, user } = await start_server();

    const tools = ((await mcp(admin, "tools/list")).result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    expect(tools).toEqual(expect.arrayContaining(["list_notes", "list_files", "add_file", "get_status"]));
    expect(tools).not.toContain("start_job");
    await mcp(admin, "tools/call", { name: "add_file", arguments: { name: "a.txt" } });
    const listed = (await mcp(admin, "tools/call", { name: "list_files", arguments: {} })).result as { content: { text: string }[] };
    expect(JSON.parse(listed.content[0]!.text)).toEqual(["a.txt"]);
    const refused = (await mcp(user, "tools/call", { name: "list_files", arguments: {} })) as { result?: { isError?: boolean; content: { text: string }[] } };
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.content[0]!.text).toContain("needs an admin");
  });

  it("take the app's own routes, an open one reached without signing in and answered from its services", async () => {
    const database = new DatabaseSync(":memory:");
    app.open_store(database);
    const accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: app.name, declared: new Map() });
    const services = { stop: () => undefined, own: { receive: (body: string) => `took ${body}` } };
    server = await build_server(app, {
      database: () => database,
      accounts,
      web_folder: "/nonexistent",
      changes: new EventStream(),
      backup_methods: no_backups,
      services: () => services,
      routes: { open_paths: ["/api/hooks/push"], register: (given, services_now) => void given.post("/api/hooks/push", async (request) => (services_now().own as typeof services.own).receive(String(request.body))) },
    });

    const reply = await server.inject({ method: "POST", url: "/api/hooks/push", payload: "ping", headers: { "content-type": "text/plain" } });
    expect(reply.statusCode).toBe(200);
    expect(reply.body).toBe("took ping");
    expect((await server.inject({ method: "POST", url: "/api/call/list_notes", payload: [] })).statusCode).toBe(401);
  });

  it("stream the app's media to an element through a link the server signs", async () => {
    const database = new DatabaseSync(":memory:");
    app.open_store(database);
    const accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: app.name, declared: new Map([["ada", hash_password(admin_password)]]) });
    server = await build_server(app, {
      database: () => database, accounts, web_folder: "/nonexistent", changes: new EventStream(), backup_methods: no_backups, services: () => ({ stop: () => undefined }),
      routes: { media_prefixes: ["/api/stream/"], register: (given) => void given.get("/api/stream/:id", async (request) => `sound for ${request.viewer?.name}`) },
    });
    const token = ((await server.inject({ method: "POST", url: "/api/login", payload: { name: "ada", password: admin_password, device: "tests" } })).json() as { token: string }).token;
    const { link } = (await server.inject({ method: "POST", url: "/api/media_link", headers: { authorization: `Bearer ${token}` }, payload: ["/api/stream/m1"] })).json() as { link: string };
    expect((await server.inject({ url: link })).body).toBe("sound for ada");
    expect((await server.inject({ url: "/api/stream/m1" })).statusCode).toBe(401);
  });

  it("let a phone that keeps no data call from a page of its own", async () => {
    await start_server();

    const preflight = await server!.inject({ method: "OPTIONS", url: "/api/call/list_notes", headers: { origin: "https://localhost", "access-control-request-method": "POST" } });
    expect(preflight.headers["access-control-allow-origin"]).toBe("*");
  });
});

// ============================================================================
// Roles and viewers
// ============================================================================

describe("host tables with roles of the app's own", () => {
  // An app whose users read, operate or manage, with a table anyone reads and only an operator changes.
  const monitored = define_app({
    ...sample_app_options,
    id: "x-watch",
    roles: ["viewer", "operator", "admin"],
    sync: false,
    host_tables: {
      checks: {
        hosts: ["server"],
        network: "any",
        needs: (method) => (method.startsWith("list_") ? null : "operator"),
        api: { list_checks: { description: "Lists the checks.", params: [] }, run_check: { description: "Runs a check.", params: [] } },
      },
    },
  });

  async function start_watch(asked: string[]) {
    const database = new DatabaseSync(":memory:");
    monitored.open_store(database);
    const accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: monitored.name, roles: monitored.roles, declared: new Map([["ada", hash_password(admin_password)]]) });
    accounts.create_user({ name: "vera", role: "viewer", access: null, password: user_password });
    accounts.create_user({ name: "otto", role: "operator", access: null, password: user_password });
    const services: HostServices = {
      stop: () => undefined,
      tables: { checks: { methods: { list_checks: () => ["disk"], run_check: async () => void asked.push(current_viewer()?.name ?? "nobody") } } },
    };
    server = await build_server(monitored as unknown as App, {
      database: () => database, accounts, web_folder: "/nonexistent", changes: new EventStream(), backup_methods: no_backups, services: () => services,
      routes: {
        open_prefixes: ["/api/push/"],
        guarded_paths: ["/metrics"],
        needed: (method, path) => (method === "POST" && path.startsWith("/api/checks-by-rest/") ? { role: "operator" } : null),
        register: (given) => {
          given.post("/api/checks-by-rest/disk", async () => "ran");
          given.get("/api/push/:id", async () => "pushed");
          given.get("/metrics", async () => "up 1");
        },
      },
    });
    const token_of = async (name: string, password = user_password) => ((await server!.inject({ method: "POST", url: "/api/login", payload: { name, password, device: "tests" } })).json() as { token: string }).token;
    return { viewer: await token_of("vera"), operator: await token_of("otto"), admin: await token_of("ada", admin_password) };
  }

  it("refuse a call to someone without the role it needs, on the route and through MCP", async () => {
    const asked: string[] = [];
    const { viewer, operator } = await start_watch(asked);

    expect((await post("/api/checks/list_checks", viewer)).json()).toEqual(["disk"]);
    const refused = await post("/api/checks/run_check", viewer);
    expect(refused.statusCode).toBe(403);
    expect(refused.body).toContain("needs the operator role");
    expect((await post("/api/checks/run_check", operator)).statusCode).toBe(204);
    const by_mcp = (await mcp(viewer, "tools/call", { name: "run_check", arguments: {} })) as { result?: { isError?: boolean; content: { text: string }[] } };
    expect(by_mcp.result?.content[0]!.text).toContain("needs the operator role");
    expect(asked).toEqual(["otto"]);
  });

  it("open the routes under an open prefix and guard the paths outside the API it names", async () => {
    const { viewer } = await start_watch([]);

    expect((await server!.inject({ method: "GET", url: "/api/push/nightly" })).body).toBe("pushed");
    expect((await server!.inject({ method: "GET", url: "/metrics" })).statusCode).toBe(401);
    expect((await server!.inject({ method: "GET", url: "/metrics", headers: { authorization: `Bearer ${viewer}` } })).body).toBe("up 1");
  });

  it("ask what the app's own routes need of the one asking", async () => {
    const { viewer, operator } = await start_watch([]);

    expect((await post("/api/checks-by-rest/disk", viewer)).statusCode).toBe(403);
    expect((await post("/api/checks-by-rest/disk", operator)).body).toBe("ran");
  });
});

// ============================================================================
// Daemon
// ============================================================================

describe("host tables, notices and remote access on the daemon", { timeout: 30_000 }, () => {
  let folder: string;
  let socket_path: string;
  let daemon: Daemon | null;
  let context: HostContext | null;
  const shown: AppNotice[] = [];
  const withdrawn: string[] = [];
  const changes: unknown[] = [];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "x-libs-host-tables-"));
    socket_path = join(folder, "daemon.sock");
    context = null;
    shown.length = 0;
    withdrawn.length = 0;
    changes.length = 0;
  });

  afterEach(async () => {
    await daemon?.shut_down();
    rmSync(folder, { recursive: true, force: true });
  });

  async function start(): Promise<void> {
    daemon = await start_daemon(app, {
      database_path: join(folder, "sample.db"),
      socket_path,
      on_stopped: () => undefined,
      default_peer_port: 0,
      web_folder: "/nonexistent",
      show_notice: (notice) => void shown.push(notice),
      withdraw_notice: (key) => void withdrawn.push(key),
      services: (given) => {
        context = given;
        return { stop: () => undefined, after_change: (change) => void changes.push(change), ...sample_table_services() };
      },
    });
  }

  it("answers every host table to this computer's own window, those kept to it and what only it may start included", async () => {
    await start();

    expect(await call_daemon(socket_path, "/api/keys/get_key")).toBe("key-1");
    expect(await call_daemon(socket_path, "/api/jobs/start_job", ["make"])).toBe("started make");
    expect(await call_daemon(socket_path, "/api/host/get_host_abilities")).toEqual({ admin: true, tables: ["files", "jobs", "status", "keys"] });
  });

  it("shows a notice where this computer's switch is on and sends it to every window", async () => {
    await start();
    const seen: string[] = [];
    const stop = follow_daemon_events(socket_path, "/api/events", (event, data) => event === "notice" && seen.push(data));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const notice = { kind: "done", title: "Job done", body: "It worked.", key: "job-1", url: "x-sample://jobs/1" };

    context!.notify(notice);
    await until(() => seen.length > 0);
    expect(shown).toEqual([notice]);
    expect(JSON.parse(seen[0]!)).toEqual(notice);

    await call_daemon(socket_path, "/api/daemon/set_desktop_setting", ["notify_done", false]);
    context!.notify({ ...notice, key: "job-2" });
    await until(() => seen.length > 1);
    expect(shown).toHaveLength(1);
    stop();
  });

  it("takes a notice back here and in every window, and tells the services of each change", async () => {
    await start();
    const seen: string[] = [];
    const stop = follow_daemon_events(socket_path, "/api/events", (event, data) => event === "notice_withdrawn" && seen.push(data));
    await new Promise((resolve) => setTimeout(resolve, 300));

    context!.withdraw("job-1");
    context!.wrote();
    await until(() => seen.length > 0);
    expect(withdrawn).toEqual(["job-1"]);
    expect(JSON.parse(seen[0]!)).toBe("job-1");
    expect(changes).toHaveLength(1);
    stop();
  });

  it("takes back by default a notice it never showed without starting anything", async () => {
    daemon = await start_daemon(app, { database_path: join(folder, "sample.db"), socket_path, on_stopped: () => undefined, default_peer_port: 0, web_folder: "/nonexistent", services: (given) => ((context = given), { stop: () => undefined, ...sample_table_services() }) });

    expect(() => context!.withdraw("never-shown")).not.toThrow();
  });

  it("offers this computer's AI clients the host tables through its own MCP endpoint, what only this computer may start refused", async () => {
    await start();
    await call_daemon(socket_path, "/api/local_mcp/set_local_mcp_settings", [{ enabled: true, port: 0 }]);
    await until(async () => ((await call_daemon(socket_path, "/api/local_mcp/get_local_mcp_status")) as { url: string }).url !== "");
    const { url, token } = (await call_daemon(socket_path, "/api/local_mcp/get_local_mcp_status")) as { url: string; token?: string };
    const tool = async (name: string, args: Record<string, unknown>) => {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      const text = await response.text();
      return (JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? text) as { result: { isError?: boolean; content: { text: string }[] } }).result;
    };

    expect((await tool("start_job", { program: "echo" })).content[0]!.text).toContain("started echo");
    expect((await tool("start_job", { program: "make" })).isError).toBe(true);
    await tool("add_file", { name: "b.txt" });
    expect(JSON.parse((await tool("list_files", {})).content[0]!.text)).toEqual(["b.txt"]);
  });

  it("records and announces what the services wrote themselves", async () => {
    await start();
    const seen: string[] = [];
    const stop = follow_daemon_events(socket_path, "/api/events", (event) => void seen.push(event));
    await until(() => seen.includes("hello"));
    context!.database().prepare("INSERT INTO notes (id, title) VALUES ('n9', 'Written by a job')").run();

    context!.wrote();
    await until(() => seen.includes("changed"));
    expect(seen).toContain("changed");
    stop();
  });

  it("lets other devices sign in as an admin it keeps and reach its calls and tables, but not what only this computer may do", async () => {
    await start();
    const port = await free_port();
    const remote = (path: string, args: unknown[]) => call_daemon(socket_path, `/api/remote/${path}`, args) as Promise<{ listening: string; problem: string; admins: string[] }>;

    expect((await remote("set_remote_access", [{ enabled: true, host: "127.0.0.1", port, certificate_file: "", key_file: "" }])).problem).toBe("Add an admin first, so a device has someone to sign in as.");
    const status = await remote("set_remote_admin", ["Root", admin_password]);
    expect(status).toMatchObject({ admins: ["root"], listening: `http://127.0.0.1:${port}`, problem: "" });
    expect(statSync(join(folder, "remote-admins")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(folder, "remote-admins"), "utf8")).not.toContain(admin_password);

    const base = status.listening;
    const login = await fetch(`${base}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "root", password: admin_password, device: "phone" }) });
    const { token } = (await login.json()) as { token: string };
    const call = (path: string, args: unknown[] = []) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(args) });

    expect((await call("/api/call/add_note", ["From the phone"])).status).toBe(200);
    expect(await (await call("/api/jobs/start_job", ["echo"])).json()).toBe("started echo");
    const refused = await call("/api/jobs/start_job", ["make"]);
    expect(refused.status).toBe(500);
    expect(await refused.text()).toContain("started only from this computer");
    expect((await call("/api/keys/get_key")).status).toBe(404);
    expect((await call("/api/remote/get_remote_access")).status).toBe(404);
    expect(await (await call("/api/host/get_host_abilities")).json()).toEqual({ admin: true, tables: ["files", "jobs", "status"] });
    expect(existsSync(join(folder, "accounts.db"))).toBe(true);

    const off = await remote("set_remote_access", [{ enabled: false, host: "127.0.0.1", port, certificate_file: "", key_file: "" }]);
    expect(off.listening).toBe("");
    await expect(fetch(`${base}/api/host/get_host_abilities`)).rejects.toThrow();
  });

  it("listens again after a restart, as it was left", async () => {
    await start();
    const port = await free_port();
    await call_daemon(socket_path, "/api/remote/set_remote_admin", ["root", admin_password]);
    await call_daemon(socket_path, "/api/remote/set_remote_access", [{ enabled: true, host: "127.0.0.1", port, certificate_file: "", key_file: "" }]);
    await daemon!.shut_down();

    await start();
    expect(((await call_daemon(socket_path, "/api/remote/get_remote_access")) as { listening: string }).listening).toBe(`http://127.0.0.1:${port}`);
  });

  it("moves the accounts an older version kept in the data's own file into a file of their own, after a backup", async () => {
    const older = new DatabaseSync(join(folder, "sample.db"));
    new AccountStore({ database: older, app_name: app.name, declared: new Map() }).create_user({ name: "phone", role: "admin", access: null, password: user_password });
    older.close();

    await start();
    const moved = new AccountStore({ database: new DatabaseSync(join(folder, "accounts.db")), app_name: app.name, declared: new Map() });
    expect(moved.user("phone")).not.toBeNull();
    expect(existsSync(join(folder, "backups"))).toBe(true);
  });
});
