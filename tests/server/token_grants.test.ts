import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { define_app, define_feature } from "../../src/app/define.ts";
import { build_server } from "../../src/app/server.ts";
import { call_grants } from "../../src/app/call_grants.ts";
import { forget_holder, is_listed, publish_permissions, read_published, read_token_refusals, set_holder_template, set_token_grants } from "../../src/permission_store.ts";
import { read_grant, template_grants, type Grant } from "../../src/permissions.ts";
import { AccountStore } from "../../src/server/account_store.ts";
import { read_declared_tokens, token_hash } from "../../src/server/declared_tokens.ts";
import { EventStream } from "../../src/server/events.ts";
import { hash_password } from "../../src/server/passwords.ts";
import type { SqlDatabase } from "../../src/sql.ts";
import { file_sync_storage } from "../../src/sync_file_storage.ts";
import { create_sync_peer } from "../../src/sync_peer.ts";
import { notes_feature, sample_app_options } from "../app/sample_app.ts";

// A diary kept apart from the notes, in a sensitive scope a grant must name.
const diary_feature = define_feature({
  id: "diary",
  migrations: ["CREATE TABLE diary (id TEXT PRIMARY KEY, text TEXT NOT NULL)"],
  tables: [{ name: "diary", key_columns: ["id"], access: { scope: "diary" } }],
  methods: {
    list_entries: (database: SqlDatabase) => database.prepare("SELECT id, text FROM diary ORDER BY id").all(),
    add_entry: (database: SqlDatabase, text: string) => void database.prepare("INSERT INTO diary (id, text) VALUES (?, ?)").run(`entry-${text}`, text),
    get_entry_count: (database: SqlDatabase) => (database.prepare("SELECT count(*) AS count FROM diary").get() as { count: number }).count,
  },
  api: {
    list_entries: { description: "Every entry.", params: [] },
    add_entry: { description: "Adds an entry.", params: [{ name: "text", schema: { type: "string" } }] },
    // How many there are tells nothing kept apart, so the ordinary part is enough.
    get_entry_count: { description: "How many entries there are.", params: [], grant: "data:view" },
  },
});

// Chats whose kind picks a row's scope: a direct message is in the sensitive scope messages.
const chats_feature = define_feature({
  id: "chats",
  migrations: ["CREATE TABLE chats (id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL)"],
  tables: [{ name: "chats", key_columns: ["id"], row_scope: { column: "kind", scopes: { dm: "messages" } } }],
  methods: {
    list_chats: (database: SqlDatabase) => database.prepare("SELECT id, kind, text FROM chats ORDER BY id").all(),
    add_chat: (database: SqlDatabase, kind: string, text: string) => void database.prepare("INSERT INTO chats (id, kind, text) VALUES (?, ?, ?)").run(`chat-${text}`, kind, text),
  },
  api: {
    list_chats: { description: "Every chat.", params: [] },
    add_chat: { description: "Adds a chat.", params: [{ name: "kind", schema: { type: "string" } }, { name: "text", schema: { type: "string" } }] },
  },
});

const app = define_app({
  ...sample_app_options,
  features: [notes_feature, diary_feature, chats_feature],
  permission_scopes: { data: { diary: { sensitive: true, label: "Diary" }, messages: { sensitive: true, label: "Messages" } } },
  token_scopes: { add: { label: "Add notes", calls: ["add_note"] } },
});

const password = "token grants test password";
const backup_methods = { list_backups: vi.fn(async () => []), create_backup: vi.fn(), restore_backup: vi.fn(), remove_backup: vi.fn(), get_backup_schedule: vi.fn(() => ({ automatic: true, to_keep: 14 })), set_backup_schedule: vi.fn() };

let server: FastifyInstance | null = null;
let database: DatabaseSync;
let accounts: AccountStore;
let accounts_database: DatabaseSync;
let cookie = "";

afterEach(async () => {
  await server?.close();
  server = null;
});

async function start(): Promise<void> {
  database = new DatabaseSync(":memory:");
  app.open_store(database);
  accounts_database = new DatabaseSync(":memory:");
  accounts = new AccountStore({ database: accounts_database, app_name: "X-Sample", owner_password: { hash: hash_password(password), identity: "admin" }, token_scopes: { add: { label: "Add notes", calls: ["add_note"] } } });
  const sync = create_sync_peer({
    app: "x-sample",
    engine: app.sync_engine,
    database: () => database,
    storage: file_sync_storage({ file: join(mkdtempSync(join(tmpdir(), "x-app-token-grants-")), "sync-peers.json"), back_up_before_replace: vi.fn() }),
    device_name: "X-Sample test server",
    addresses: () => [],
  });
  server = await build_server(app, { database: () => database, accounts, web_folder: "/nonexistent", sync, changes: new EventStream(), backup_methods });
  const signed_in = await server.inject({ method: "POST", url: "/api/login", payload: { password } });
  cookie = signed_in.cookies.map((each) => `${each.name}=${each.value}`).join("; ");
}

// A token made on the page with the grants given, by template or by their written form.
function token_with(grants: readonly Grant[]): string {
  const made = accounts.create_token({ name: "script", read_only: true });
  set_token_grants(database, made.holder, grants);
  return made.token;
}

const grants = (...texts: string[]) => texts.map(read_grant);

// A token as the migration left one made before grants: its holder marked old-.
function old_token(fields: { name: string; read_only: boolean; scope?: string }): string {
  const made = accounts.create_token(fields);
  accounts_database.prepare("UPDATE account_tokens SET holder = ? WHERE id = ?").run(`old-${made.id}`, made.id);
  return made.token;
}

function as_token(token: string) {
  return (call: string, args: unknown[] = []) => server!.inject({ method: "POST", url: `/api/call/${call}`, payload: args as never, headers: { authorization: `Bearer ${token}` } });
}

// One MCP request as the token's client, giving back its result.
async function mcp(token: string, method: string, params: unknown = {}): Promise<Record<string, unknown>> {
  const reply = await server!.inject({
    method: "POST",
    url: "/api/mcp",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const data = /^data: (.+)$/m.exec(reply.body)?.[1] ?? reply.body;
  return (JSON.parse(data) as { result: Record<string, unknown> }).result;
}

describe("a token's grants", () => {
  it("let a View only token read and refuse it a write, in plain words, recorded", async () => {
    await start();
    const call = as_token(token_with(template_grants("view_only")));

    expect((await call("list_notes")).statusCode).toBe(200);
    const refused = await call("add_note", ["Not mine to add"]);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe("This token may not do add_note: it needs data:use. Change what the token may do on the account page.");
    expect((await call("list_notes")).json()).toEqual([]);
    expect(read_token_refusals(database)[0]).toMatchObject({ asked: "add_note", reason: refused.json().error });
  });

  it("keep a sensitive scope to a grant naming it, or Full access", async () => {
    await start();
    const standard = as_token(token_with(template_grants("standard")));
    const named = as_token(token_with(grants("data:use", "data.diary:view")));
    const full = as_token(token_with(template_grants("full_access")));

    expect((await standard("add_note", ["Shopping"])).statusCode).toBe(200);
    expect((await standard("list_entries")).statusCode).toBe(403);
    expect((await named("list_entries")).statusCode).toBe(200);
    expect((await named("add_entry", ["today"])).statusCode).toBe(403);
    expect((await full("add_entry", ["today"])).statusCode).toBe(204);
    // The synced settings are the sensitive scope settings.
    expect((await standard("set_setting", ["currency", "EUR"])).statusCode).toBe(403);
    expect((await full("set_setting", ["currency", "EUR"])).statusCode).toBe(204);
  });

  it("follow a call's own grant in its spec, and stop an app naming a scope no one declared", async () => {
    await start();
    const call = as_token(token_with(template_grants("view_only")));

    expect((await call("list_entries")).statusCode).toBe(403);
    expect((await call("get_entry_count")).statusCode).toBe(200);
    const wrong = define_feature({ ...diary_feature, api: { ...diary_feature.api, get_entry_count: { description: "How many.", params: [], grant: "data.nothing:view" } } });
    expect(() => define_app({ ...sample_app_options, features: [wrong], permission_scopes: { data: { diary: { sensitive: true } } } })).toThrow("X-Sample's call get_entry_count needs data.nothing:view, a scope no permission_scopes declares.");
  });

  it("end at a grant's until", async () => {
    await start();
    const ended = as_token(token_with([{ domain: "data", level: "view", until: new Date(Date.now() - 1000).toISOString() }]));
    const lasting = as_token(token_with([{ domain: "data", level: "view", until: new Date(Date.now() + 60_000).toISOString() }]));

    expect((await ended("list_notes")).statusCode).toBe(403);
    expect((await lasting("list_notes")).statusCode).toBe(200);
  });

  it("check the device's own calls as Devices and the backups as Data", async () => {
    await start();
    const viewer = token_with(template_grants("view_only"));
    const worker = token_with(template_grants("execute_only"));
    const post = (token: string, url: string) => server!.inject({ method: "POST", url, payload: [], headers: { authorization: `Bearer ${token}` } });

    expect((await post(viewer, "/api/sync/get_sync_status")).statusCode).toBe(200);
    expect((await post(viewer, "/api/sync/sync_now")).statusCode).toBe(403);
    expect((await post(worker, "/api/sync/get_sync_status")).statusCode).toBe(403);
    expect((await post(viewer, "/api/backups/list_backups")).statusCode).toBe(200);
    expect((await post(viewer, "/api/backups/create_backup")).statusCode).toBe(403);
    expect(backup_methods.create_backup).not.toHaveBeenCalled();
  });

  it("keep the page's own calls from every token, Full access included", async () => {
    await start();
    const token = token_with(template_grants("full_access"));
    const post = (url: string, payload: unknown[]) => server!.inject({ method: "POST", url, payload: payload as never, headers: { authorization: `Bearer ${token}` } });

    expect((await post("/api/call/clear_notes", [])).statusCode).toBe(403);
    expect((await post("/api/call/set_device_template", ["phone", "full_access"])).statusCode).toBe(403);
    expect((await post("/api/sync/ask_device", ["SOMEDEVICE", "ping"])).statusCode).toBe(403);
    expect((await post("/api/backups/restore_backup", ["old.db"])).statusCode).toBe(403);
    expect(backup_methods.restore_backup).not.toHaveBeenCalled();
  });

  it("check MCP's tools the same way", async () => {
    await start();
    const token = token_with(template_grants("view_only"));
    await mcp(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tests", version: "1" } });

    expect(await mcp(token, "tools/call", { name: "list_notes", arguments: {} })).not.toHaveProperty("isError");
    expect(await mcp(token, "tools/call", { name: "add_note", arguments: { title: "From MCP" } })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("needs data:use") }] });
    expect(await mcp(token, "tools/call", { name: "list_entries", arguments: {} })).toMatchObject({ isError: true });
    expect(await mcp(token, "tools/call", { name: "create_backup", arguments: {} })).toMatchObject({ isError: true });
    expect((await as_token(token)("list_notes")).json()).toEqual([]);
  });
});

describe("tokens made before grants", () => {
  it("are adopted once with what they could do before", async () => {
    await start();
    const full = as_token(old_token({ name: "laptop", read_only: false }));
    const reader = as_token(old_token({ name: "reader", read_only: true }));
    const adder = as_token(old_token({ name: "adder", read_only: true, scope: "add" }));

    expect((await full("add_entry", ["mine"])).statusCode).toBe(204);
    expect((await full("set_setting", ["currency", "EUR"])).statusCode).toBe(204);
    // A read-only token read every part, settings and the sensitive ones included, and changed nothing.
    expect((await reader("list_entries")).statusCode).toBe(200);
    expect((await reader("get_settings")).statusCode).toBe(200);
    expect((await reader("add_note", ["no"])).statusCode).toBe(403);
    // A token kept to a scope also makes its calls.
    expect((await adder("add_note", ["yes"])).statusCode).toBe(200);
    expect((await adder("list_entries")).statusCode).toBe(200);
    expect((await adder("set_setting", ["currency", "GBP"])).statusCode).toBe(403);
  });

  it("are adopted as the server starts, so their access lists at once", async () => {
    database = new DatabaseSync(":memory:");
    app.open_store(database);
    accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: "X-Sample", owner_password: { hash: hash_password(password), identity: "admin" } });
    const old = accounts.create_token({ name: "old", read_only: false });
    expect(is_listed(database, old.holder)).toBe(false);

    server = await build_server(app, { database: () => database, accounts, web_folder: "/nonexistent", changes: new EventStream(), backup_methods });

    expect(is_listed(database, old.holder)).toBe(true);
  });
});

// Made-up secrets for the config's tokens, given only as their digests.
const report_bearer = "report-token-0123456789";
const scraper_bearer = "scraper-token-0123456789";

describe("a token whose grants are gone, as after a restore", () => {
  it("comes back View only unless it was stored as a full token, and a token from before grants as it was adopted", async () => {
    await start();
    const make = async (payload: Record<string, unknown>) => (await server!.inject({ method: "POST", url: "/api/account/tokens", headers: { cookie }, payload })).json() as { token: string; holder: string };
    const standard = await make({ name: "standard", template: "standard" });
    const full = await make({ name: "full", template: "full_access" });
    const reader = old_token({ name: "reader", read_only: true });
    await as_token(reader)("list_notes");
    for (const holder of [standard.holder, full.holder, ...accounts.tokens().filter((token) => token.name === "reader").map((token) => token.holder)]) forget_holder(database, holder);
    const sync_status = (token: string) => server!.inject({ method: "POST", url: "/api/sync/get_sync_status", payload: [], headers: { authorization: `Bearer ${token}` } });

    expect((await as_token(standard.token)("list_notes")).statusCode).toBe(200);
    expect((await as_token(standard.token)("add_note", ["no"])).statusCode).toBe(403);
    expect((await as_token(standard.token)("list_entries")).statusCode).toBe(403);
    expect((await sync_status(standard.token)).statusCode).toBe(403);
    expect((await as_token(full.token)("add_entry", ["mine"])).statusCode).toBe(204);
    expect((await as_token(reader)("list_entries")).statusCode).toBe(200);
    expect((await sync_status(reader)).statusCode).toBe(200);
  });

  it("is never raised for a token asked for in the old form after grants", async () => {
    await start();
    const made = (await server!.inject({ method: "POST", url: "/api/account/tokens", headers: { cookie }, payload: { name: "reader", read_only: true } })).json() as { token: string; holder: string };
    expect((await as_token(made.token)("list_entries")).statusCode).toBe(200);
    forget_holder(database, made.holder);

    expect((await as_token(made.token)("list_entries")).statusCode).toBe(403);
    expect((await as_token(made.token)("list_notes")).statusCode).toBe(200);
  });
});

describe("a table whose rows' scope comes from a column", () => {
  it("needs a grant for every scope the column can give, at the call's level", async () => {
    await start();
    const viewer = as_token(token_with(template_grants("view_only")));
    const named = as_token(token_with(grants("data:view", "data.messages:view")));
    const standard = as_token(token_with(template_grants("standard")));
    const writer = as_token(token_with(grants("data:use", "data.messages:use")));

    expect((await viewer("list_chats")).statusCode).toBe(403);
    expect((await named("list_chats")).statusCode).toBe(200);
    expect((await named("add_chat", ["dm", "hi"])).statusCode).toBe(403);
    expect((await standard("add_chat", ["dm", "hi"])).statusCode).toBe(403);
    expect((await writer("add_chat", ["dm", "hi"])).statusCode).toBe(204);
  });

  it("needs Manage on Data when the scopes cannot be known", () => {
    const history_only = define_feature({ id: "versions", migrations: [], tables: [{ name: "versions", key_columns: ["id"], access_of_item: { table: "elsewhere", item_column: "item", snapshot_column: "snapshot" } }], methods: { list_versions: () => [] }, api: { list_versions: { description: "Versions.", params: [] } } });
    const needs = call_grants({ app: "X-Test", features: [history_only], scopes: {}, is_read_only: () => true });

    expect(needs("list_versions")).toEqual([{ domain: "data", level: "manage" }]);
  });
});

describe("tokens from the config", () => {
  it("take the grants their entry gives, and the old form what its scope let it do", async () => {
    database = new DatabaseSync(":memory:");
    app.open_store(database);
    const declared = read_declared_tokens([
      { name: "report", grants: ["data:view"], token_hash: token_hash(report_bearer) },
      { name: "scraper", scope: "read", token_hash: token_hash(scraper_bearer) },
    ], { scopes: { read: { signs_in: true, read_only: true } } });
    accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: "X-Sample", declared_tokens: declared });
    server = await build_server(app, { database: () => database, accounts, web_folder: "/nonexistent", changes: new EventStream(), backup_methods });
    const report = as_token(report_bearer);
    const scraper = as_token(scraper_bearer);

    expect((await report("list_notes")).statusCode).toBe(200);
    expect((await report("list_entries")).statusCode).toBe(403);
    expect((await report("add_note", ["no"])).statusCode).toBe(403);
    expect((await scraper("list_entries")).statusCode).toBe(200);
    expect((await scraper("add_note", ["no"])).statusCode).toBe(403);
  });
});

describe("the account page's tokens", () => {
  it("make a View only token unless chosen, change it, and forget its grants when it is revoked", async () => {
    await start();
    const as_owner = { cookie };
    const made = (await server!.inject({ method: "POST", url: "/api/account/tokens", headers: as_owner, payload: { name: "reporting" } })).json() as { token: string; id: number; holder: string };
    const listed = (await server!.inject({ url: "/api/account/tokens", headers: as_owner })).json() as { id: number; access: { template: string } }[];

    expect(listed.find((token) => token.id === made.id)?.access.template).toBe("view_only");
    expect((await as_token(made.token)("add_note", ["no"])).statusCode).toBe(403);
    const changed = await server!.inject({ method: "PUT", url: `/api/account/tokens/${made.id}/access`, headers: as_owner, payload: { template: "standard" } });
    expect(changed.json()).toMatchObject({ template: "standard" });
    expect((await as_token(made.token)("add_note", ["yes"])).statusCode).toBe(200);
    expect((await server!.inject({ method: "PUT", url: `/api/account/tokens/${made.id}/access`, headers: as_owner, payload: { grant: "data.nothing:view" } })).statusCode).toBe(400);
    // A token cannot change what it, or any token, may do.
    expect((await server!.inject({ method: "PUT", url: `/api/account/tokens/${made.id}/access`, headers: { authorization: `Bearer ${made.token}` }, payload: { template: "full_access" } })).statusCode).toBe(403);

    await server!.inject({ method: "DELETE", url: `/api/account/tokens/${made.id}`, headers: as_owner });
    expect(is_listed(database, made.holder)).toBe(false);
  });

  it("takes a template or grants when made, and keeps a token's grants out of the published list", async () => {
    await start();
    app.sync_engine.claim_for_device(database, "server");
    const made = (await server!.inject({ method: "POST", url: "/api/account/tokens", headers: { cookie }, payload: { name: "custom", grants: ["data:view", "data.diary:view"] } })).json() as { token: string };
    set_holder_template(database, "phone", "standard");
    publish_permissions(database);

    expect((await as_token(made.token)("list_entries")).statusCode).toBe(200);
    expect(read_published(database).find((row) => row.device === "server")?.holders.map((holder) => holder.holder)).toEqual(["phone"]);
  });
});
