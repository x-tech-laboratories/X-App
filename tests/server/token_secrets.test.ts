// What a token may read of the secrets, over the API and MCP: a real server of a small app, its tokens given grants.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { define_app, define_feature } from "../../src/app/define.ts";
import { build_server } from "../../src/app/server.ts";
import { set_token_grants } from "../../src/permission_store.ts";
import { read_grant, template_grants, type Grant } from "../../src/permissions.ts";
import { hidden_secret } from "../../src/plugins.ts";
import { AccountStore } from "../../src/server/account_store.ts";
import { EventStream } from "../../src/server/events.ts";
import { hash_password } from "../../src/server/passwords.ts";
import type { SqlDatabase } from "../../src/sql.ts";
import { file_sync_storage } from "../../src/sync_file_storage.ts";
import { create_sync_peer } from "../../src/sync_peer.ts";
import { sample_app_options } from "../app/sample_app.ts";

// A secret setting, and hosts whose deploy key is a secret column in the sensitive scope deploy.
const hosts_feature = define_feature({
  id: "hosts",
  migrations: ["CREATE TABLE hosts (id TEXT PRIMARY KEY, name TEXT NOT NULL, deploy_key TEXT)"],
  tables: [{ name: "hosts", key_columns: ["id"], secret_columns: { deploy_key: "deploy" } }],
  methods: {
    list_hosts: (database: SqlDatabase) => database.prepare("SELECT id, name, deploy_key FROM hosts ORDER BY id").all(),
  },
  api: { list_hosts: { description: "Every host, with its deploy key.", params: [] } },
  settings: { "hosts.service_key": { secret: true } },
});

const app = define_app({ ...sample_app_options, features: [hosts_feature], permission_scopes: { secrets: { deploy: { sensitive: true, label: "Deploy keys" } } } });

const password = "token secrets test password";
const service_key = "hosts.service_key";
const backup_methods = { list_backups: vi.fn(async () => []), create_backup: vi.fn(), restore_backup: vi.fn(), remove_backup: vi.fn(), get_backup_schedule: vi.fn(() => ({ automatic: true, to_keep: 14 })), set_backup_schedule: vi.fn() };

let server: FastifyInstance | null = null;
let database: DatabaseSync;
let accounts: AccountStore;

afterEach(async () => {
  await server?.close();
  server = null;
});

async function start(): Promise<void> {
  database = new DatabaseSync(":memory:");
  app.open_store(database);
  accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: "X-Sample", owner_password: { hash: hash_password(password), identity: "admin" } });
  const sync = create_sync_peer({
    app: "x-sample",
    engine: app.sync_engine,
    database: () => database,
    storage: file_sync_storage({ file: join(mkdtempSync(join(tmpdir(), "x-app-token-secrets-")), "sync-peers.json"), back_up_before_replace: vi.fn() }),
    device_name: "X-Sample test server",
    addresses: () => [],
  });
  server = await build_server(app, { database: () => database, accounts, web_folder: "/nonexistent", sync, changes: new EventStream(), backup_methods });
  app.settings_store.methods.set_setting(database, service_key, "the garden key");
  database.prepare("INSERT INTO hosts (id, name, deploy_key) VALUES ('h1', 'Web', 'ssh-ed25519 AAAA')").run();
}

function token_with(grants: readonly Grant[]): string {
  const made = accounts.create_token({ name: "script", read_only: true });
  set_token_grants(database, made.holder, grants);
  return made.token;
}

const grants = (...texts: string[]) => texts.map(read_grant);

function as_token(token: string) {
  return (call: string, args: unknown[] = []) => server!.inject({ method: "POST", url: `/api/call/${call}`, payload: args as never, headers: { authorization: `Bearer ${token}` } });
}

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

describe("a token and the secrets", () => {
  it("reads a secret setting only hidden, even with Data at Manage, and never exports it", async () => {
    await start();
    const token = token_with(grants("data:manage"));
    const call = as_token(token);

    const settings = await call("get_settings");
    expect(settings.statusCode).toBe(200);
    expect(settings.json()[service_key]).toBe(hidden_secret);
    expect(settings.body).not.toContain("garden");
    expect((await call("export_settings", [true])).statusCode).toBe(403);
    expect((await call("export_settings")).body).not.toContain("garden");

    await mcp(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tests", version: "1" } });
    expect(JSON.stringify(await mcp(token, "tools/call", { name: "get_settings", arguments: {} }))).not.toContain("garden");
    expect(JSON.stringify(await mcp(token, "tools/call", { name: "export_settings", arguments: { include_secrets: true } }))).not.toContain("garden");
  });

  it("calls into a table with a secret column only with Secrets at Use in its scope, over the API and MCP", async () => {
    await start();
    const data_only = token_with(grants("data:manage"));
    const with_secrets = token_with(grants("data:view", "secrets.deploy:use"));

    const refused = await as_token(data_only)("list_hosts");
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toContain("secrets.deploy:use");
    expect((await as_token(with_secrets)("list_hosts")).json()).toEqual([{ id: "h1", name: "Web", deploy_key: "ssh-ed25519 AAAA" }]);
    expect((await as_token(token_with(template_grants("full_access")))("list_hosts")).statusCode).toBe(200);

    await mcp(data_only, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tests", version: "1" } });
    const over_mcp = await mcp(data_only, "tools/call", { name: "list_hosts", arguments: {} });
    expect(over_mcp).toMatchObject({ isError: true });
    expect(JSON.stringify(over_mcp)).not.toContain("AAAA");
  });
});
