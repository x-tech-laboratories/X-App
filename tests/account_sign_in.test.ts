import { DatabaseSync } from "node:sqlite";

import Fastify, { type FastifyInstance, type LightMyRequestResponse } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { page_only_calls, type MethodSpec } from "../src/api_spec.ts";
import { register_accounts, calls_under, device_label, is_user_or_device, type AccountSignInOptions } from "../src/server/account_sign_in.ts";
import { AccountStore, digest, keep_one_owner, type AccountStoreOptions } from "../src/server/account_store.ts";
import { hash_password, PasswordHashSlots, verify_password_async, type PasswordHasher } from "../src/server/passwords.ts";
import { create_media_links } from "../src/server/media_links.ts";
import { code_at } from "../src/server/totp.ts";
import { send_raw } from "./server/raw_request.ts";

const password = "a long enough password";
let app: FastifyInstance;

afterEach(() => app?.close());

async function serve(options: Partial<AccountSignInOptions> = {}, store_options: Partial<AccountStoreOptions> = {}): Promise<AccountStore> {
  const accounts = new AccountStore({
    database: new DatabaseSync(":memory:"),
    app_name: "X-Test",
    owner_password: { hash: hash_password(password), identity: "root" },
    ...store_options,
  });
  app = Fastify();
  await register_accounts(app, {
    accounts, cookie_name: "x_test_session",
    ...options,
  });
  app.get("/api/things", async (request) => ({ seen_by: request.viewer?.declared?.name ?? request.viewer?.via }));
  app.get("/api/who", async (request) => ({ via: request.viewer?.via, token_kind: request.viewer?.token_kind ?? null, is_user_or_device: is_user_or_device(request.viewer) }));
  app.post("/api/things", async () => ({ ok: true }));
  app.get("/", async () => "page");
  app.get("/metrics", async () => "metrics");
  return accounts;
}

async function sign_in(body: Record<string, unknown>): Promise<LightMyRequestResponse> {
  return app.inject({ method: "POST", url: "/api/login", payload: body });
}

function cookie_of(response: LightMyRequestResponse) {
  return response.cookies.find((cookie) => cookie.name === "x_test_session")!;
}

describe("read-only tokens", () => {
  it("only read, except on a path that keeps them to reading itself", async () => {
    const accounts = await serve({ read_only_paths: ["/api/mcp"] });
    app.post("/api/mcp", async () => ({ ok: true }));
    const { token } = accounts.create_token({ name: "script", read_only: true });
    const headers = { authorization: `Bearer ${token}` };

    expect((await app.inject({ url: "/api/things", headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/things", headers })).json()).toEqual({ error: "This token can only read." });
    expect((await app.inject({ method: "POST", url: "/api/mcp", headers })).statusCode).toBe(200);
  });
});

describe("signing in", () => {
  it("opens a session that ends with the browser unless kept", async () => {
    await serve();

    const response = await sign_in({ password });
    const cookie = cookie_of(response);

    expect(response.statusCode).toBe(204);
    expect(cookie.maxAge).toBeUndefined();
    const things = await app.inject({ url: "/api/things", cookies: { x_test_session: cookie.value } });
    expect(things.json()).toEqual({ seen_by: "session" });
  });

  it("keeps a ticked session in a lasting cookie, bounded when asked", async () => {
    await serve({ remembered_seconds: 3600 });

    const cookie = cookie_of(await sign_in({ password, remember: true }));

    expect(cookie.maxAge).toBe(3600);
  });

  it("asks for no name, and refuses a wrong password and API calls without a session, but leaves the page open", async () => {
    await serve();

    expect((await sign_in({ password: "wrong" })).json()).toEqual({ error: "Wrong password." });
    expect((await sign_in({ name: "anyone at all", password })).statusCode).toBe(204);
    expect((await app.inject({ url: "/api/things" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/" })).body).toBe("page");
  });

  it("makes an address wait after five wrong tries", async () => {
    await serve();

    for (let attempt = 0; attempt < 5; attempt++) await sign_in({ password: "wrong" });
    const locked = await sign_in({ password });

    expect(locked.statusCode).toBe(429);
    expect(locked.json()).toEqual({ error: "Too many tries; wait a few minutes." });
  });

  it("asks for the second factor once the password is right", async () => {
    const accounts = await serve();
    const { secret } = accounts.start_totp();
    accounts.confirm_totp(code_at(secret, Date.now() / 1000));

    const without = await sign_in({ password });
    const with_code = await sign_in({ password, code: code_at(secret, Date.now() / 1000 + 30) });

    expect(without.json()).toEqual({ error: "Enter the code from your authenticator app.", code_needed: true });
    expect(with_code.statusCode).toBe(204);
  });

  it("hands a device a token that acts as the owner until it signs out", async () => {
    await serve();

    const { token } = (await sign_in({ password, device: "Phone" })).json();
    const headers = { authorization: `Bearer ${token}` };

    expect((await app.inject({ method: "POST", url: "/api/things", headers })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: "PUT", url: "/api/account/password", headers, payload: {} })).statusCode).toBe(403);
    await app.inject({ method: "POST", url: "/api/logout", headers });
    expect((await app.inject({ url: "/api/things", headers })).statusCode).toBe(401);
  });
});

describe("guarded paths", () => {
  it("guards a path outside the API only when it is named", async () => {
    await serve({ guarded_paths: ["/metrics"] });
    const { token } = (await sign_in({ password, device: "Scraper" })).json();

    expect((await app.inject({ url: "/metrics" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/metrics", headers: { authorization: `Bearer ${token}` } })).body).toBe("metrics");
    expect((await app.inject({ url: "/" })).body).toBe("page");
  });
});

describe("sessions", () => {
  it("lets anyone signed in do everything, since there is one owner", async () => {
    await serve({ needed: () => "any" });
    const { value } = cookie_of(await sign_in({ password }));
    const cookies = { x_test_session: value };

    expect((await app.inject({ url: "/api/things", cookies })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/things", cookies })).json()).toEqual({ ok: true });
    expect((await app.inject({ url: "/api/users", cookies })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/me", cookies })).json()).toEqual({
      via: "session", read_only: false, totp_enabled: false, source: "declared", has_password: true, scope: null, second_factor_needed: false, longest_token_days: null,
    });
  });

  it("lists the owner's sessions and signs out the others", async () => {
    await serve();
    const first = cookie_of(await sign_in({ password })).value;
    const second = cookie_of(await sign_in({ password, remember: true })).value;

    const listed = (await app.inject({ url: "/api/account/sessions", cookies: { x_test_session: first } })).json();
    await app.inject({ method: "DELETE", url: "/api/account/sessions", cookies: { x_test_session: first } });

    expect(listed.map((session: { remember: boolean; current: boolean }) => [session.remember, session.current]).sort()).toEqual([[false, true], [true, false]]);
    expect((await app.inject({ url: "/api/things", cookies: { x_test_session: second } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/things", cookies: { x_test_session: first } })).statusCode).toBe(200);
  });

  it("changes a password kept in the database, signing the other sessions out, and refuses one from the accounts file", async () => {
    const database = new DatabaseSync(":memory:");
    await serve({}, { database, owner_password: null });
    database.prepare("INSERT INTO account_users (name, role, password_hash, created_epoch) VALUES ('owner', 'owner', ?, 0)").run(hash_password(password));
    const kept = cookie_of(await sign_in({ password })).value;
    const other = cookie_of(await sign_in({ password })).value;

    const changed = await app.inject({ method: "PUT", url: "/api/account/password", cookies: { x_test_session: kept }, payload: { current: password, next: "another long password" } });

    expect(changed.statusCode).toBe(200);
    expect((await app.inject({ url: "/api/things", cookies: { x_test_session: other } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/things", cookies: { x_test_session: kept } })).statusCode).toBe(200);
    expect((await sign_in({ password: "another long password" })).statusCode).toBe(204);
    expect((await app.inject({ url: "/api/me", cookies: { x_test_session: kept } })).json()).toMatchObject({ source: "page", has_password: true });
  });

  it("answers the store's refusals in its own words", async () => {
    await serve();
    const root = cookie_of(await sign_in({ password })).value;

    const response = await app.inject({ method: "PUT", url: "/api/account/password", cookies: { x_test_session: root }, payload: { current: password, next: "another long password" } });

    expect(response.statusCode).toBe(403);
    expect(response.json().error).toContain("accounts file");
  });
});

describe("the store", () => {
  const store = () => new AccountStore({
    database: new DatabaseSync(":memory:"), app_name: "X-Test", owner_password: { hash: hash_password(password), identity: "root" },
  });

  it("takes each code once, and each recovery code once", () => {
    const accounts = store();
    const { secret } = accounts.start_totp();
    const now = Date.now() / 1000;
    const recovery = accounts.confirm_totp(code_at(secret, now));

    expect(accounts.authenticate(password, undefined)).toEqual({ owner: null, needs_code: true });
    expect(accounts.authenticate(password, code_at(secret, now)).owner).toBeNull();
    expect(accounts.authenticate(password, code_at(secret, now + 30)).owner).not.toBeNull();
    expect(accounts.authenticate(password, recovery[0]).owner).not.toBeNull();
    expect(accounts.authenticate(password, recovery[0]).owner).toBeNull();
    expect(accounts.authenticate("wrong", undefined)).toEqual({ owner: null, needs_code: false });
  });

  it("leaves the password to the accounts file when it gives one", () => {
    const accounts = store();

    expect(() => accounts.change_password(password, "another long password")).toThrow("accounts file");
    expect(accounts.owner()).toEqual({ totp_enabled: false, has_password: true, source: "declared" });
    expect(accounts.identity).toBe("root");
  });

  it("signs nobody in by password with none set, and no one through single sign-on without a name", () => {
    const accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: "X-Test" });

    expect(accounts.authenticate(password, undefined).owner).toBeNull();
    expect(accounts.owner()).toEqual({ totp_enabled: false, has_password: false, source: "page" });
    expect(accounts.identity).toBeNull();
  });

  it("keeps only a token's digest, and revokes a token", () => {
    const accounts = store();
    const { token, id } = accounts.create_token({ name: "script", read_only: true });

    expect(accounts.check_token(token)).toMatchObject({ name: "script", read_only: true });
    expect(JSON.stringify(accounts.tokens())).not.toContain(token);
    accounts.delete_token(id);
    expect(accounts.check_token(token)).toBeNull();
    expect(() => accounts.delete_token(id)).toThrow("No such token.");
  });

  it("ends sessions past their lifetime", () => {
    const accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: "X-Test", owner_password: { hash: hash_password(password), identity: "root" } });

    const { secret } = accounts.open_session({ remember: false, label: "test", lifetime_in_seconds: -1 });

    expect(accounts.session(secret)).toBeNull();
  });

});

describe("one owner", () => {
  // An accounts database as an older version kept it, with users, sessions, tokens and preferences of several people.
  function older_database(): DatabaseSync {
    const database = new DatabaseSync(":memory:");
    new AccountStore({ database, app_name: "X-Test" });
    database.exec(`
      INSERT INTO account_users (name, role, password_hash, created_epoch) VALUES
        ('vera', 'viewer', 'scrypt$aa$bb', 1), ('otto', 'admin', 'scrypt$cc$dd', 2), ('ada', 'admin', 'scrypt$ee$ff', 3);
      INSERT INTO account_sessions (hash, name, remember, label, created_epoch, last_seen_epoch) VALUES
        ('s-vera', 'vera', 0, 'x', 0, 0), ('s-otto', 'otto', 0, 'x', 0, 0), ('s-ada', 'ada', 0, 'x', 0, 0), ('s-root', 'root', 0, 'x', 0, 0);
      INSERT INTO account_tokens (name, hash, owner, read_only, created_epoch, kind) VALUES
        ('t-vera', 'h-vera', 'vera', 0, 0, 'device'), ('t-otto', 'h-otto', 'otto', 0, 0, 'device'), ('t-root', 'h-root', 'root', 0, 0, 'device');
      INSERT INTO account_prefs (name, key, value, changed_epoch) VALUES ('otto', 'dashboards', '"otto"', 0), ('ada', 'dashboards', '"ada"', 0), ('root', 'dashboards', '"root"', 0);
    `);
    return database;
  }

  function names(database: DatabaseSync): Record<string, string[]> {
    const column = (sql: string) => (database.prepare(sql).all() as { name: string }[]).map((row) => row.name);
    return {
      users: column("SELECT name FROM account_users ORDER BY name"),
      sessions: column("SELECT hash AS name FROM account_sessions WHERE name = 'owner' ORDER BY hash"),
      tokens: column("SELECT name FROM account_tokens WHERE owner = 'owner' ORDER BY name"),
      prefs: column("SELECT value AS name FROM account_prefs WHERE name = 'owner'"),
      others: column("SELECT name FROM account_sessions WHERE name != 'owner' UNION SELECT owner FROM account_tokens WHERE owner != 'owner' UNION SELECT name FROM account_prefs WHERE name != 'owner'"),
    };
  }

  it("keeps the accounts file's account as the owner's and removes everyone else, once", () => {
    const database = older_database();

    expect(keep_one_owner(database, "root")).toBe("root");
    expect(names(database)).toEqual({ users: [], sessions: ["s-root"], tokens: ["t-root"], prefs: ['"root"'], others: [] });
    expect(keep_one_owner(database, "root")).toBeNull();
    expect(names(database)).toEqual({ users: [], sessions: ["s-root"], tokens: ["t-root"], prefs: ['"root"'], others: [] });
  });

  it("keeps the oldest admin when the accounts file names no account there is", () => {
    const database = older_database();

    expect(keep_one_owner(database, "nobody")).toBe("otto");
    expect(names(database)).toEqual({ users: ["owner"], sessions: ["s-otto"], tokens: ["t-otto"], prefs: ['"otto"'], others: [] });
    expect(database.prepare("SELECT password_hash FROM account_users").get()).toEqual({ password_hash: "scrypt$cc$dd" });
  });

  it("keeps the oldest account when there is no admin", () => {
    const database = older_database();
    database.exec("UPDATE account_users SET role = 'viewer'");

    expect(keep_one_owner(database, null)).toBe("vera");
    expect(names(database)).toEqual({ users: ["owner"], sessions: ["s-vera"], tokens: ["t-vera"], prefs: [], others: [] });
  });

  it("runs as the store starts, so the kept account's sessions and tokens sign in as the owner", () => {
    const database = older_database();
    database.prepare("INSERT INTO account_tokens (name, hash, owner, read_only, created_epoch, kind) VALUES ('made before', ?, 'root', 0, 0, 'device')").run(digest("xt_made_before"));
    database.prepare("INSERT INTO account_tokens (name, hash, owner, read_only, created_epoch, kind) VALUES ('removed', ?, 'vera', 0, 0, 'device')").run(digest("xt_removed"));

    const accounts = new AccountStore({ database, app_name: "X-Test", owner_password: { hash: hash_password(password), identity: "root" } });

    expect(accounts.check_token("xt_made_before")?.name).toBe("made before");
    expect(accounts.check_token("xt_removed")).toBeNull();
    expect(accounts.tokens().map((each) => each.name)).toEqual(["t-root", "made before"]);
    expect(accounts.pref("dashboards")?.value).toBe('"root"');
  });
});

describe("device labels", () => {
  it("names the browser and system", () => {
    expect(device_label("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0")).toBe("Firefox on Linux");
    expect(device_label("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36")).toBe("Chrome on Android");
    expect(device_label(undefined)).toBe("Unknown browser");
  });
});

describe("declared tokens", () => {
  it("sign in as the owner's programs, kept to reading when read-only, cannot be revoked, and one that signs nothing in is left to the app", async () => {
    const { read_declared_tokens, token_hash } = await import("../src/server/declared_tokens.ts");
    const accounts = await serve();
    accounts.set_declared_tokens(read_declared_tokens([
      { name: "scraper", scope: "read", token_hash: token_hash("scraper-secret-1234"), limited_to: ["web"] },
      { name: "ci", scope: "control", token_hash: token_hash("control-secret-1234") },
      { name: "pusher", scope: "push", token_hash: token_hash("push-secret-123456") },
    ], { scopes: { read: { signs_in: true, read_only: true, limitable: true }, control: { signs_in: true, read_only: false }, push: { signs_in: false, read_only: false } } }));
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

    expect((await app.inject({ url: "/api/things", headers: bearer("scraper-secret-1234") })).json()).toEqual({ seen_by: "scraper" });
    expect((await app.inject({ method: "POST", url: "/api/things", headers: bearer("scraper-secret-1234") })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/things", headers: bearer("control-secret-1234") })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/things", headers: bearer("push-secret-123456") })).statusCode).toBe(401);
    expect(accounts.check_declared_token("push-secret-123456")?.name).toBe("pusher");
    expect(accounts.check_declared_token("scraper-secret-1234")?.limited_to).toEqual(["web"]);

    const me = await app.inject({ url: "/api/me", headers: bearer("control-secret-1234") });
    expect(me.json()).toEqual({ via: "token", read_only: false, totp_enabled: false, source: "config", has_password: false });
    const logout = await app.inject({ method: "POST", url: "/api/logout", headers: bearer("control-secret-1234") });
    expect(logout.statusCode).toBe(403);
    expect((await app.inject({ url: "/api/account/tokens", headers: bearer("control-secret-1234") })).statusCode).toBe(403);
  });
});

describe("open prefixes", () => {
  it("let a route that checks its own credentials through without signing in", async () => {
    await serve({ open_prefixes: ["/api/push/"] });
    app.post("/api/push/:id", async () => ({ pushed: true }));
    expect((await app.inject({ method: "POST", url: "/api/push/nightly" })).json()).toEqual({ pushed: true });
    expect((await app.inject({ url: "/api/things" })).statusCode).toBe(401);
  });
});

describe("required second factor", () => {
  it("lets the owner only read and set it up until they have one", async () => {
    await serve({ second_factor_required: true });
    const cookie = cookie_of(await sign_in({ password }));
    const headers = { cookie: `x_test_session=${cookie.value}` };

    expect((await app.inject({ url: "/api/things", headers })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/me", headers })).json()).toMatchObject({ second_factor_needed: true });
    expect((await app.inject({ method: "POST", url: "/api/things", headers })).json()).toEqual({ error: "Set up a second factor on your account page before making changes." });
    expect((await app.inject({ method: "POST", url: "/api/account/tokens", headers, payload: { name: "script", read_only: false } })).statusCode).toBe(403);
    expect((await sign_in({ password, device: "phone" })).statusCode).toBe(403);

    const started = await app.inject({ method: "POST", url: "/api/account/totp/start", headers });
    const secret = started.json<{ secret: string }>().secret;
    const confirmed = await app.inject({ method: "POST", url: "/api/account/totp/confirm", headers, payload: { code: code_at(secret, Date.now() / 1000) } });
    expect(confirmed.statusCode).toBe(200);

    expect((await app.inject({ method: "POST", url: "/api/things", headers })).statusCode).toBe(200);
  });

  it("leaves the owner and tokens alone unless required", async () => {
    const accounts = await serve();
    const cookie = cookie_of(await sign_in({ password }));
    const { token } = accounts.create_token({ name: "script", read_only: false });

    expect((await app.inject({ method: "POST", url: "/api/things", headers: { cookie: `x_test_session=${cookie.value}` } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/things", headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(200);
  });
});

describe("token lifetimes", () => {
  it("makes tokens that last the days asked, at most the longest, and stop working once they end", () => {
    const database = new DatabaseSync(":memory:");
    const accounts = new AccountStore({ database, app_name: "X-Test", owner_password: { hash: hash_password(password), identity: "root" }, longest_token_days: 30 });

    const defaulted = accounts.create_token({ name: "default", read_only: true });
    const short = accounts.create_token({ name: "short", read_only: true, days: 2 });
    const now = Math.floor(Date.now() / 1000);

    expect(defaulted.expires_epoch).toBeGreaterThanOrEqual(now + 30 * 86400 - 1);
    expect(short.expires_epoch).toBeLessThanOrEqual(now + 2 * 86400 + 1);
    expect(() => accounts.create_token({ name: "long", read_only: true, days: 31 })).toThrow("at most 30 days");
    expect(() => accounts.create_token({ name: "odd", read_only: true, days: "soon" })).toThrow("whole number of days");
    expect(accounts.tokens().map((token) => token.expires_epoch)).toEqual([defaulted.expires_epoch, short.expires_epoch]);

    expect(accounts.check_token(short.token)).not.toBeNull();
    database.prepare("UPDATE account_tokens SET expires_epoch = ? WHERE id = ?").run(now - 1, short.id);
    expect(accounts.check_token(short.token)).toBeNull();
  });

  it("makes tokens that never end when no longest is set", async () => {
    const accounts = await serve();
    const cookie = cookie_of(await sign_in({ password }));

    const made = await app.inject({ method: "POST", url: "/api/account/tokens", headers: { cookie: `x_test_session=${cookie.value}` }, payload: { name: "script", read_only: true, days: 7 } });
    const forever = accounts.create_token({ name: "forever", read_only: true });

    expect(made.json<{ expires_epoch: number }>().expires_epoch).toBeGreaterThan(Date.now() / 1000);
    expect(forever.expires_epoch).toBeNull();
  });
});

describe("page-only calls", () => {
  const api: Record<string, MethodSpec> = {
    approve: { description: "Approves a proposal.", params: [{ name: "id", schema: { type: "string" } }], page_only: true },
    set_setting: { description: "Sets a setting.", params: [{ name: "key", schema: { type: "string" } }, { name: "value", schema: {} }] },
  };
  const page_only = page_only_calls(api, { rule: (method, args) => method === "set_setting" && args[0] === "policy", refusal: "Only at the page." });

  it("are refused to every token, a device's too, and made from a signed-in session", async () => {
    const accounts = await serve({ call_of: calls_under("/api/call"), page_only });
    app.post("/api/call/:method", async (request) => ({ ran: (request.params as { method: string }).method }));
    const device = (await sign_in({ password, device: "Laptop" })).json<{ token: string }>().token;
    const program = accounts.create_token({ name: "script", read_only: false }).token;
    const cookie = cookie_of(await sign_in({ password }));
    const call = (method: string, payload: unknown, headers: Record<string, string>) => app.inject({ method: "POST", url: `/api/call/${method}`, headers, payload: payload as object });

    for (const token of [device, program]) {
      const headers = { authorization: `Bearer ${token}` };
      const approved = await call("approve", ["p1"], headers);
      expect(approved.statusCode).toBe(403);
      expect(approved.json()).toEqual({ error: "Only at the page." });
      expect((await call("set_setting", ["policy", "auto"], headers)).statusCode).toBe(403);
      expect((await call("set_setting", { key: "policy", value: "auto" }, headers)).statusCode).toBe(403);
      expect((await call("set_setting", ["theme", "dark"], headers)).json()).toEqual({ ran: "set_setting" });
    }
    const session = { cookie: `x_test_session=${cookie.value}` };
    expect((await call("approve", ["p1"], session)).json()).toEqual({ ran: "approve" });
    expect((await call("set_setting", ["policy", "auto"], session)).json()).toEqual({ ran: "set_setting" });
  });

  it("are left alone without page_only", async () => {
    const accounts = await serve({ call_of: calls_under("/api/call") });
    app.post("/api/call/:method", async () => ({ ok: true }));
    const headers = { authorization: `Bearer ${accounts.create_token({ name: "script", read_only: false }).token}` };

    expect((await app.inject({ method: "POST", url: "/api/call/approve", headers, payload: ["p1"] })).statusCode).toBe(200);
  });
});

describe("token kinds", () => {
  it("tells a device's token from a program's, and the page from both", async () => {
    const accounts = await serve();
    const device = (await sign_in({ password, device: "Laptop" })).json<{ token: string }>().token;
    const program = accounts.create_token({ name: "script", read_only: false }).token;
    const cookie = cookie_of(await sign_in({ password }));
    const who = async (headers: Record<string, string>) => (await app.inject({ url: "/api/who", headers })).json();

    expect(await who({ authorization: `Bearer ${device}` })).toEqual({ via: "token", token_kind: "device", is_user_or_device: true });
    expect(await who({ authorization: `Bearer ${program}` })).toEqual({ via: "token", token_kind: "program", is_user_or_device: false });
    expect(await who({ cookie: `x_test_session=${cookie.value}` })).toEqual({ via: "session", token_kind: null, is_user_or_device: true });
    expect(accounts.tokens().map((token) => [token.name, token.kind])).toEqual([["Laptop", "device"], ["script", "program"]]);
    expect(is_user_or_device(null)).toBe(false);
  });

  it("never lets the token form make a device's token, and keeps a device's token full", async () => {
    const accounts = await serve();
    const cookie = cookie_of(await sign_in({ password }));
    const made = await app.inject({ method: "POST", url: "/api/account/tokens", headers: { cookie: `x_test_session=${cookie.value}` }, payload: { name: "sneaky", read_only: false, kind: "device" } });

    expect(made.statusCode).toBe(201);
    expect(accounts.tokens()[0]!.kind).toBe("program");
    expect(() => accounts.create_token({ name: "half", read_only: true, kind: "device" })).toThrow("A device's token is a full token.");
  });

  it("counts every full token made before kinds were kept as a device, and every narrower one as a program", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE schema_versions (owner TEXT PRIMARY KEY, version INTEGER NOT NULL);
      INSERT INTO schema_versions VALUES ('accounts', 3);
      CREATE TABLE account_users (name TEXT PRIMARY KEY, role TEXT NOT NULL, access TEXT, password_hash TEXT, totp_secret TEXT, totp_pending TEXT, totp_last_step INTEGER, recovery_codes TEXT, created_epoch INTEGER NOT NULL);
      CREATE TABLE account_sessions (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, remember INTEGER NOT NULL, label TEXT NOT NULL, created_epoch INTEGER NOT NULL, last_seen_epoch INTEGER NOT NULL, expires_epoch INTEGER);
      CREATE TABLE account_tokens (id INTEGER PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, owner TEXT NOT NULL, read_only INTEGER NOT NULL, created_epoch INTEGER NOT NULL, last_used_epoch INTEGER, scope TEXT, expires_epoch INTEGER);
      INSERT INTO account_tokens (name, hash, owner, read_only, created_epoch, scope) VALUES ('phone', 'a', 'root', 0, 0, NULL), ('reader', 'b', 'root', 1, 0, NULL), ('adder', 'c', 'root', 1, 0, 'add_items');
    `);
    const accounts = new AccountStore({ database, app_name: "X-Test", owner_password: { hash: hash_password(password), identity: "root" } });

    expect(accounts.tokens().map((token) => [token.name, token.kind])).toEqual([["phone", "device"], ["reader", "program"], ["adder", "program"]]);
  });
});

describe("spelling of the path", () => {
  // The owner's session cookie, as a header for a request sent byte for byte.
  async function owner_cookie(): Promise<Record<string, string>> {
    return { cookie: `x_test_session=${cookie_of(await sign_in({ password })).value}` };
  }

  it("refuses a signed-out call to an API route spelled with escapes", async () => {
    await serve();

    expect(await send_raw(app, "GET", "/%61pi/things")).toMatchObject({ status: 400 });
    expect(await send_raw(app, "POST", "/%61pi/things")).toMatchObject({ status: 400 });
    expect(await send_raw(app, "GET", "/api/things#")).toMatchObject({ status: 400 });
    expect(await send_raw(app, "GET", "http://localhost/api/things")).toMatchObject({ status: 400 });
    expect(await send_raw(app, "GET", "/api/things")).toMatchObject({ status: 401 });
  });

  it("refuses the account routes spelled any other way", async () => {
    await serve();
    const headers = await owner_cookie();

    for (const target of ["/api/%61ccount/sessions", "/api/account/%73essions", "/%61pi/account/tokens", "/api//account/tokens", "/api/./account/tokens", "/api/me/../account/tokens"]) {
      expect((await send_raw(app, "GET", target, headers)).status, target).toBe(400);
    }
    expect(await send_raw(app, "GET", "/api/account/sessions", headers)).toMatchObject({ status: 200 });
    expect(await send_raw(app, "GET", "/api/me", headers)).toMatchObject({ status: 200 });
  });

  it("hands the app's rule the path as routed and the route's pattern", async () => {
    const seen: (string | null)[][] = [];
    await serve({
      needed: (_method, path, route) => {
        seen.push([path, route]);
        return "any";
      },
    });
    app.get("/api/builds/:id/products/:index", async () => "product");
    app.get("/api/hosts/:name/events", async (request) => (request.params as { name: string }).name);
    const headers = await owner_cookie();

    expect(await send_raw(app, "GET", "/api/builds/1/products/0", headers)).toMatchObject({ status: 200, body: "product" });
    expect(seen.at(-1)).toEqual(["/api/builds/1/products/0", "/api/builds/:id/products/:index"]);
    for (const target of ["/api/builds/1/%70roducts/0", "/api/builds/%31/products/0", "/api/builds/1/products/0#", "/api/builds/1//products/0", "/api/builds/1/x/../products/0"]) {
      expect((await send_raw(app, "GET", target, headers)).status, target).toBe(400);
    }
    expect((await send_raw(app, "GET", "/api/builds/1/products/0/", headers)).status).not.toBe(200);
    expect(await send_raw(app, "GET", "/api/hosts/my%20host/events?since=%25", headers)).toMatchObject({ status: 200, body: "my host" });
    expect(seen.at(-1)).toEqual(["/api/hosts/my host/events", "/api/hosts/:name/events"]);
  });

  it("keeps open paths and the read-only token's exceptions to their own spelling", async () => {
    const accounts = await serve({ open_paths: ["/api/health"], read_only_paths: ["/api/mcp"] });
    app.get("/api/health", async () => "healthy");
    app.post("/api/mcp", async () => "mcp");
    const { token } = accounts.create_token({ name: "script", read_only: true });
    const headers = { authorization: `Bearer ${token}` };

    expect(await send_raw(app, "GET", "/api/health")).toMatchObject({ status: 200, body: "healthy" });
    expect(await send_raw(app, "GET", "/api/%68ealth")).toMatchObject({ status: 400 });
    expect(await send_raw(app, "POST", "/api/mcp", headers)).toMatchObject({ status: 200, body: "mcp" });
    expect(await send_raw(app, "POST", "/api/%6Dcp", headers)).toMatchObject({ status: 400 });
    expect(await send_raw(app, "POST", "/api/thing%73", headers)).toMatchObject({ status: 400 });
    expect((await send_raw(app, "POST", "/api/things", headers)).status).toBe(403);
  });

  it("keeps a token from managing the account whatever the spelling", async () => {
    const accounts = await serve();
    const { token } = accounts.create_token({ name: "script", read_only: false });
    const headers = { authorization: `Bearer ${token}` };

    expect(await send_raw(app, "GET", "/api/account/sessions", headers)).toMatchObject({ status: 403 });
    expect(await send_raw(app, "GET", "/api/account/tokens", headers)).toMatchObject({ status: 403 });
    expect(await send_raw(app, "GET", "/api/%61ccount/sessions", headers)).toMatchObject({ status: 400 });
  });
});

describe("sign-in limits", () => {
  const too_many = { error: "Too many tries; wait a few minutes." };
  const new_password = "another long password";

  function sign_in_from(address: string, body: Record<string, unknown>): Promise<LightMyRequestResponse> {
    return app.inject({ method: "POST", url: "/api/login", payload: body, remoteAddress: address });
  }

  // A hasher whose checks wait until the test lets each one finish.
  function held_hasher() {
    const finishers: Array<() => void> = [];
    const hasher: PasswordHasher = {
      hash: async () => "unused",
      verify: async (given, stored) => {
        await new Promise<void>((finish) => finishers.push(finish));
        return verify_password_async(given, stored);
      },
    };
    return { hasher, finishers };
  }

  it("makes an address that keeps guessing wait, and no other", async () => {
    await serve({ address_tries_allowed: 3 });

    const refused = [];
    for (let attempt = 0; attempt < 4; attempt++) refused.push(await sign_in_from("10.0.0.1", { password: `guess${attempt}` }));
    const elsewhere = await sign_in_from("10.0.0.2", { password });

    expect(refused.map((response) => response.statusCode)).toEqual([401, 401, 401, 429]);
    expect(refused[3]!.json()).toEqual(too_many);
    expect(Number(refused[3]!.headers["retry-after"])).toBeGreaterThan(0);
    expect(elsewhere.statusCode).toBe(204);
  });

  it("makes the password form's own limit wait after five wrong tries when the address has more", async () => {
    await serve({ address_tries_allowed: 50 });

    for (let attempt = 0; attempt < 5; attempt++) await sign_in({ password: "wrong" });

    expect((await sign_in({ password })).statusCode).toBe(429);
    expect((await sign_in_from("10.0.0.9", { password: "wrong" })).statusCode).toBe(401);
  });

  it("counts wrong bearer tokens against the address, not right ones or calls without one", async () => {
    const accounts = await serve({ address_tries_allowed: 2, open_paths: ["/api/hook"] });
    app.get("/api/hook", async () => "open");
    const { token } = accounts.create_token({ name: "script", read_only: false });
    const call = (authorization: string | undefined, address = "10.0.0.1", url = "/api/things") =>
      app.inject({ url, remoteAddress: address, headers: authorization === undefined ? {} : { authorization } });

    const statuses = [];
    for (const authorization of [undefined, undefined, undefined, `Bearer ${token}`, `Bearer ${token}`, "Bearer xt_fake_guess_one"]) {
      statuses.push((await call(authorization)).statusCode);
    }
    statuses.push((await call("Bearer xt_fake_guess_two", "10.0.0.1", "/api/hook")).statusCode);
    statuses.push((await call("Bearer xt_fake_guess_three")).statusCode);
    const refused = await call(`Bearer ${token}`);

    expect(statuses).toEqual([401, 401, 401, 200, 200, 401, 200, 401]);
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual(too_many);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect((await sign_in_from("10.0.0.1", { password })).statusCode).toBe(429);
    expect((await call(`Bearer ${token}`, "10.0.0.2")).statusCode).toBe(200);
  });

  it("lets a right password in after a few wrong ones, without counting the sign-ins that worked", async () => {
    await serve({ address_tries_allowed: 3, tries_allowed: 100 });

    await sign_in({ password: "wrong" });
    await sign_in({ password: "wrong" });
    const statuses = [];
    for (let attempt = 0; attempt < 5; attempt++) statuses.push((await sign_in({ password })).statusCode);

    expect(statuses).toEqual([204, 204, 204, 204, 204]);
    expect((await sign_in({ password: "wrong" })).statusCode).toBe(401);
    expect((await sign_in({ password: "wrong" })).statusCode).toBe(429);
  });

  it("answers 429 with Retry-After when every password slot is taken, without queueing more", async () => {
    const held = held_hasher();
    await serve({}, { password_hashes: new PasswordHashSlots({ at_once: 1, waiting: 1, hasher: held.hasher }) });

    const running = sign_in_from("10.0.0.1", { password });
    const queued = sign_in_from("10.0.0.2", { password });
    while (held.finishers.length === 0) await new Promise((settle) => setTimeout(settle, 5));
    const refused = await sign_in_from("10.0.0.3", { password });
    held.finishers.shift()!();
    while (held.finishers.length === 0) await new Promise((settle) => setTimeout(settle, 5));
    held.finishers.shift()!();

    expect(refused.statusCode).toBe(429);
    expect(refused.headers["retry-after"]).toBe("1");
    expect(refused.json()).toEqual({ error: "The server is busy checking passwords; try again in a moment." });
    expect((await running).statusCode).toBe(204);
    expect((await queued).statusCode).toBe(204);
  });

  it("still pays a hash when no password is set", async () => {
    const checked: string[] = [];
    const hasher: PasswordHasher = {
      hash: async () => "unused",
      verify: async (given, stored) => {
        checked.push(stored);
        return verify_password_async(given, stored);
      },
    };
    await serve({}, { owner_password: null, password_hashes: new PasswordHashSlots({ hasher }) });

    const response = await sign_in({ password });

    expect(response.json()).toEqual({ error: "Wrong password." });
    expect(checked).toHaveLength(1);
    expect(checked[0]).toMatch(/^scrypt\$/);
  });

  it("limits the codes the owner may try, from any address, once the password is right", async () => {
    const accounts = await serve({ address_tries_allowed: 100 }, { secret_tries_allowed: 2 });
    const { secret } = accounts.start_totp();
    accounts.confirm_totp(code_at(secret, Date.now() / 1000));

    const first = await sign_in_from("10.0.0.1", { password, code: "000000" });
    const second = await sign_in_from("10.0.0.2", { password, code: "not a recovery code" });
    const third = await sign_in_from("10.0.0.3", { password, code: code_at(secret, Date.now() / 1000 + 30) });

    expect([first.statusCode, second.statusCode]).toEqual([401, 401]);
    expect(third.statusCode).toBe(429);
    expect(third.json()).toEqual({ ...too_many, code_needed: true });
    expect(Number(third.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("limits the codes tried to turn the second factor off", () => {
    const accounts = new AccountStore({ database: new DatabaseSync(":memory:"), app_name: "X-Test", owner_password: { hash: hash_password(password), identity: "root" }, secret_tries_allowed: 1 });
    const { secret } = accounts.start_totp();
    accounts.confirm_totp(code_at(secret, Date.now() / 1000));

    expect(() => accounts.disable_totp("000000")).toThrow("That code does not match.");
    expect(() => accounts.disable_totp(code_at(secret, Date.now() / 1000 + 30))).toThrow(too_many.error);
  });

  it("limits the current passwords the owner may try when changing it", async () => {
    const database = new DatabaseSync(":memory:");
    const accounts = await serve({}, { database, owner_password: null, secret_tries_allowed: 2 });
    database.prepare("INSERT INTO account_users (name, role, password_hash, created_epoch) VALUES ('owner', 'owner', ?, 0)").run(hash_password(password));
    const cookies = { x_test_session: cookie_of(await sign_in({ password })).value };
    const change = (current: string) => app.inject({ method: "PUT", url: "/api/account/password", cookies, payload: { current, next: new_password } });

    expect((await change("wrong")).statusCode).toBe(403);
    expect((await change(password)).statusCode).toBe(200);
    expect((await sign_in({ password: new_password })).statusCode).toBe(204);
    expect((await change("wrong")).statusCode).toBe(403);
    const refused = await change(new_password);
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual(too_many);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(() => accounts.change_password("wrong", "a third long password")).toThrow(too_many.error);
  });
});

describe("media links", () => {
  it("lets a GET of the linked path in as the owner, reading only, and nothing else", async () => {
    const accounts = await serve({ media_links: create_media_links({ prefixes: ["/api/stream/"] }) });
    app.get("/api/stream/:id", async (request) => ({ via: request.viewer?.via, read_only: request.viewer?.read_only }));
    app.post("/api/stream/:id", async () => ({ ok: true }));
    const { token } = accounts.create_token({ name: "phone", read_only: true });
    const headers = { authorization: `Bearer ${token}` };

    const made = await app.inject({ method: "POST", url: "/api/media_link", headers, payload: ["/api/stream/m1"] });
    const { link } = made.json() as { link: string };
    expect(link).toMatch(/^\/api\/stream\/m1\?link=/);
    expect((await app.inject({ url: link })).json()).toEqual({ via: "token", read_only: true });
    expect((await app.inject({ method: "POST", url: link })).statusCode).toBe(401);
    expect((await app.inject({ url: link.replace("m1", "m2") })).statusCode).toBe(401);
    expect((await app.inject({ url: link.replace("/api/stream/m1", "/api/things") })).statusCode).toBe(401);
    expect((await app.inject({ url: `${link}x` })).statusCode).toBe(401);
  });

  it("is made only for a signed-in viewer and a path under a media prefix", async () => {
    const accounts = await serve({ media_links: create_media_links({ prefixes: ["/api/stream/"] }) });
    const { token } = accounts.create_token({ name: "phone", read_only: true });
    const headers = { authorization: `Bearer ${token}` };
    expect((await app.inject({ method: "POST", url: "/api/media_link", payload: { path: "/api/stream/m1" } })).statusCode).toBe(401);
    for (const path of ["/api/things", "/api/stream/", "/api/stream/../things", "/api/stream/m1?x=1", 7]) {
      expect((await app.inject({ method: "POST", url: "/api/media_link", headers, payload: { path } })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: "POST", url: "/api/media_link", headers, payload: { path: "/api/stream/m1" } })).statusCode).toBe(200);
  });

  it("offers no media links unless the server names media", async () => {
    await serve();
    const cookie = cookie_of(await sign_in({ password }));
    expect((await app.inject({ method: "POST", url: "/api/media_link", cookies: { x_test_session: cookie.value }, payload: ["/api/stream/m1"] })).statusCode).toBe(404);
  });
});

it("with password sign-in off the right password is refused and the info says so", async () => {
  await serve({ password_sign_in: false });

  const response = await sign_in({ password });
  const info = await app.inject({ method: "GET", url: "/api/auth/info" });

  expect(response.statusCode).toBe(403);
  expect(cookie_of(response)).toBeUndefined();
  expect(info.json()).toMatchObject({ password: false });
});

describe("single sign-on", () => {
  // A provider that names whoever the test says signed in there.
  function provider(name: string) {
    return {
      settings: { label: "Example ID" },
      start: async () => "https://id.example/authorize?state=s1",
      finish: async () => name,
    } as unknown as NonNullable<AccountSignInOptions["oidc"]>;
  }

  async function finish(name: string): Promise<LightMyRequestResponse> {
    await serve({ oidc: provider(name) });
    return app.inject({ url: "/api/auth/oidc/callback?state=s1&code=c1", cookies: { x_test_session_oidc: "0.s1" } });
  }

  it("signs the owner in when the provider names the accounts file's name", async () => {
    const response = await finish("Root");

    expect(response.headers.location).toBe("/");
    expect((await app.inject({ url: "/api/me", cookies: { x_test_session: cookie_of(response).value } })).json()).toMatchObject({ via: "session" });
  });

  it("refuses anyone else the provider signs in", async () => {
    const response = await finish("vera");

    expect(String(response.headers.location)).toContain("sign_in_error=");
    expect(decodeURIComponent(String(response.headers.location))).toContain("'vera' is not the owner of this X-Test");
    expect(cookie_of(response)).toBeUndefined();
  });
});

describe("the trusted proxy", () => {
  it("signs in only the owner the accounts file names, and only from the proxy's address", async () => {
    await serve({ proxy: { header: "x-remote-user", trusted: new Set(["127.0.0.1"]) } });
    const me = (user: string, remoteAddress = "127.0.0.1") => app.inject({ url: "/api/me", headers: { "x-remote-user": user }, remoteAddress });

    expect((await me("root")).json()).toMatchObject({ via: "proxy" });
    expect((await me("vera")).statusCode).toBe(401);
    expect((await me("root", "10.0.0.5")).statusCode).toBe(401);
  });
});
