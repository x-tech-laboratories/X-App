// The install's one owner, kept in the app's SQLite database: their second factor, the sessions they are signed in
// with, the tokens their devices and programs use, and their preferences as JSON text by key. Every install of an X-app
// belongs to one person, so there are no user names or roles; a token limits what a program may do, not who it is.
//
// The owner's password comes from the accounts file, which the page cannot change; without one it is the password kept
// in the database. An older install's several accounts become the owner's once, as `keep_one_owner` says.

// ── Imports ──────────────────────────────────────────────────────────────────

import { createHash, randomBytes } from "node:crypto";

import { migrate, type SqlDatabase, type SqlValue } from "../sql.ts";
import { AttemptLimit, too_many_tries_text } from "./attempt_limit.ts";
import { hash_password, shared_password_hashes, verify_password, type OwnerPassword, type PasswordHashSlots } from "./passwords.ts";
import { match_declared_token, type DeclaredToken } from "./declared_tokens.ts";
import { matching_step, new_secret, otpauth_uri } from "./totp.ts";
import type { TokenKind } from "./viewers.ts";

export type { TokenKind };

// ── Shapes ───────────────────────────────────────────────────────────────────

// The owner as the account page shows them.
export interface Owner {
  totp_enabled: boolean;
  has_password: boolean;
  // Where the password comes from: the accounts file, which the page cannot change, or the page.
  source: "declared" | "page";
}

export interface SessionInfo {
  id: number;
  // Whether "Keep me signed in" was ticked.
  remember: boolean;
  // What signed in, such as the browser.
  label: string;
  created_epoch: number;
  last_seen_epoch: number;
  // When it ends on its own, or null for when the browser closes or it is revoked.
  expires_epoch: number | null;
}

export interface Token {
  id: number;
  name: string;
  // A device's token may make what only the owner may change; a program's may not.
  kind: TokenKind;
  // A read-only token can only make GET requests.
  read_only: boolean;
  // The app's token scope it is kept to, as a read-only token that may also make the scope's calls, or null for none.
  scope: string | null;
  created_epoch: number;
  last_used_epoch: number | null;
  // When it stops working, or null for never.
  expires_epoch: number | null;
  // Its id in the list of what each holder may do, as server/token_access names it.
  holder: string;
}

// A narrower kind of token the app offers beside full and read-only ones, such as one that may only add items: it reads
// as a read-only token does and may also make the calls named here, on the API and over MCP alike.
export interface TokenScope {
  // What the token form calls it, such as "Add items".
  label: string;
  // A line under it saying what such a token may do.
  hint?: string;
  // The calls it may make beyond reading, by name, such as ["add_item"].
  calls: readonly string[];
}

// A scope as the page lists it, by its id.
export interface TokenScopeInfo {
  id: string;
  label: string;
  hint: string;
  calls: string[];
}

// One of the owner's preferences as stored, its value still JSON text.
export interface StoredPref {
  key: string;
  value: string;
  changed_epoch: number;
}

export class AccountError extends Error {
  readonly status: number;
  // How many seconds a refused try waits before the next, sent as Retry-After, or null when waiting does not help.
  readonly retry_after_seconds: number | null;

  constructor(message: string, status = 400, retry_after_seconds: number | null = null) {
    super(message);
    this.name = "AccountError";
    this.status = status;
    this.retry_after_seconds = retry_after_seconds;
  }
}

// What a sign-in check found: the owner when all matched, whether a code is asked for, and the wait after too many wrong codes.
export interface SignInCheck {
  owner: Owner | null;
  needs_code: boolean;
  retry_after_seconds?: number;
}

export interface AccountStoreOptions {
  database: SqlDatabase;
  // The app's name, shown in authenticator apps.
  app_name: string;
  // The owner's password from the accounts file, which the page cannot change; the one kept in the database unless set.
  owner_password?: OwnerPassword | null;
  // What a token starts with, so it can be recognised; "xt" unless set.
  token_prefix?: string;
  // The fewest characters a password may have; 12 unless set.
  shortest_password?: number;
  // Tokens from the app's config, read by `read_declared_tokens`, which no page can list or revoke.
  declared_tokens?: readonly DeclaredToken[];
  // The narrower tokens the owner may make, by id, such as { add_items: { label: "Add items", calls: ["add_item"] } }.
  token_scopes?: Record<string, TokenScope>;
  // The most days a token lasts, which is also how long one lasts when made without its own; null, the default, allows tokens that never end.
  longest_token_days?: number | null;
  // How many wrong codes, and apart from those wrong current passwords, may be sent before waiting; 5 in 300 seconds unless set.
  secret_tries_allowed?: number;
  secret_try_window_seconds?: number;
  // Where the request handlers' password hashes run; the process's `shared_password_hashes` unless set.
  password_hashes?: PasswordHashSlots;
}

// ── Settings ─────────────────────────────────────────────────────────────────

const recovery_code_count = 8;
const default_secret_tries_allowed = 5;
const default_secret_try_window_seconds = 5 * 60;

// The name the owner's rows are kept under, in tables whose rows an older version kept per user.
export const owner_name = "owner";

// A session's last-seen time is written at most this often.
const seen_interval_in_seconds = 60;

const schema = [`
  CREATE TABLE account_users (
    name TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    access TEXT,
    password_hash TEXT,
    totp_secret TEXT,
    totp_pending TEXT,
    totp_last_step INTEGER,
    recovery_codes TEXT,
    created_epoch INTEGER NOT NULL
  );
  CREATE TABLE account_sessions (
    id INTEGER PRIMARY KEY,
    hash TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    remember INTEGER NOT NULL,
    label TEXT NOT NULL,
    created_epoch INTEGER NOT NULL,
    last_seen_epoch INTEGER NOT NULL,
    expires_epoch INTEGER
  );
  CREATE INDEX account_sessions_by_name ON account_sessions (name);
  CREATE TABLE account_tokens (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    owner TEXT NOT NULL,
    read_only INTEGER NOT NULL,
    created_epoch INTEGER NOT NULL,
    last_used_epoch INTEGER
  );
`, "ALTER TABLE account_tokens ADD COLUMN scope TEXT", "ALTER TABLE account_tokens ADD COLUMN expires_epoch INTEGER",
// Tokens made before kinds were kept cannot be told apart, so every full one counts as a device and no device is cut off.
[
  "ALTER TABLE account_tokens ADD COLUMN kind TEXT NOT NULL DEFAULT 'program'",
  "UPDATE account_tokens SET kind = 'device' WHERE read_only = 0 AND scope IS NULL",
], `
  CREATE TABLE account_prefs (
    name TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    changed_epoch INTEGER NOT NULL,
    PRIMARY KEY (name, key)
  );
`,
// Each token's name in the app's list of what it may do, never reused; a token from before grants is marked old-.
["ALTER TABLE account_tokens ADD COLUMN holder TEXT", "UPDATE account_tokens SET holder = 'old-' || lower(hex(randomblob(12))) WHERE holder IS NULL"]];

type Row = Record<string, SqlValue>;

// ── Moving ───────────────────────────────────────────────────────────────────

function has_table(database: SqlDatabase, name: string): boolean {
  return database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

// Whether a database keeps accounts, as an older version kept them in the app's own.
export function holds_accounts(database: SqlDatabase): boolean {
  return has_table(database, "account_users");
}

// Moves the accounts an older version kept in the app's own database into their own, once: their tables, indexes, rows
// and schema version go across as they are and leave the app's database, so a restored backup no longer holds them.
// Does nothing when the accounts database already has accounts or the app's has none; says whether it moved them.
export function move_accounts(from: SqlDatabase, to: SqlDatabase): boolean {
  if (!holds_accounts(from) || holds_accounts(to)) return false;
  const objects = from.prepare("SELECT type, name, sql FROM sqlite_master WHERE name LIKE 'account\\_%' ESCAPE '\\' AND sql IS NOT NULL ORDER BY type = 'index', rowid").all() as { type: string; name: string; sql: string }[];
  const versions = from.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'schema_versions'").get() as { sql: string } | undefined;
  to.exec("BEGIN");
  try {
    if (versions && !has_table(to, "schema_versions")) to.exec(versions.sql);
    for (const object of objects) {
      to.exec(object.sql);
      if (object.type !== "table") continue;
      for (const row of from.prepare(`SELECT * FROM "${object.name}"`).all() as Row[]) {
        const columns = Object.keys(row);
        to.prepare(`INSERT INTO "${object.name}" (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((column) => row[column]!));
      }
    }
    const version = versions ? (from.prepare("SELECT * FROM schema_versions WHERE owner = 'accounts'").get() as Row | undefined) : undefined;
    if (version) {
      const columns = Object.keys(version);
      to.prepare(`INSERT INTO schema_versions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((column) => version[column]!));
    }
    to.exec("COMMIT");
  } catch (error) {
    to.exec("ROLLBACK");
    throw error;
  }
  from.exec("BEGIN");
  for (const object of objects.filter((each) => each.type === "table")) from.exec(`DROP TABLE "${object.name}"`);
  if (versions) from.prepare("DELETE FROM schema_versions WHERE owner = 'accounts'").run();
  from.exec("COMMIT");
  return true;
}

// ── One owner ────────────────────────────────────────────────────────────────

// Makes an older install's accounts the one owner's, once and idempotently: the account the accounts file names
// (declared_name) is kept, failing that the oldest admin made on the page, failing that the oldest account. Its rows
// are renamed to `owner_name`, and every other account goes with its sessions, tokens and preferences. Answers the name
// kept, or null when there was nothing to change.
export function keep_one_owner(database: SqlDatabase, declared_name: string | null): string | null {
  const names = new Set((database.prepare(`
    SELECT name FROM account_users UNION SELECT name FROM account_sessions UNION SELECT owner FROM account_tokens UNION SELECT name FROM account_prefs
  `).all() as { name: string }[]).map((row) => row.name));
  names.delete(owner_name);
  if (names.size === 0) return null;
  const has_owner = database.prepare("SELECT 1 FROM account_users WHERE name = ?").get(owner_name) !== undefined;
  const oldest_admin = database.prepare("SELECT name FROM account_users ORDER BY role = 'admin' DESC, created_epoch, name LIMIT 1").get() as { name: string } | undefined;
  const kept = has_owner ? owner_name : declared_name !== null && names.has(declared_name) ? declared_name : oldest_admin?.name ?? null;
  database.exec("BEGIN");
  try {
    const others = [...names].filter((name) => name !== kept);
    for (const name of others) {
      database.prepare("DELETE FROM account_users WHERE name = ?").run(name);
      database.prepare("DELETE FROM account_sessions WHERE name = ?").run(name);
      database.prepare("DELETE FROM account_tokens WHERE owner = ?").run(name);
      database.prepare("DELETE FROM account_prefs WHERE name = ?").run(name);
    }
    if (kept !== null && kept !== owner_name) {
      database.prepare("DELETE FROM account_users WHERE name = ?").run(owner_name);
      database.prepare("DELETE FROM account_prefs WHERE name = ?").run(owner_name);
      database.prepare("UPDATE account_users SET name = ?, role = ?, access = NULL WHERE name = ?").run(owner_name, owner_name, kept);
      database.prepare("UPDATE account_sessions SET name = ? WHERE name = ?").run(owner_name, kept);
      database.prepare("UPDATE account_tokens SET owner = ? WHERE owner = ?").run(owner_name, kept);
      database.prepare("UPDATE account_prefs SET name = ? WHERE name = ?").run(owner_name, kept);
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
  return kept;
}

// ── Store ────────────────────────────────────────────────────────────────────

export class AccountStore {
  readonly app_name: string;
  private readonly database: SqlDatabase;
  private readonly declared: OwnerPassword | null;
  private readonly token_prefix: string;
  private readonly shortest_password: number;
  private declared_token_list: readonly DeclaredToken[];
  private readonly scopes: Record<string, TokenScope>;
  readonly longest_token_days: number | null;
  private readonly secret_tries: AttemptLimit;
  private readonly password_hashes: PasswordHashSlots;

  constructor(options: AccountStoreOptions) {
    this.secret_tries = new AttemptLimit({
      tries_allowed: options.secret_tries_allowed ?? default_secret_tries_allowed,
      window_seconds: options.secret_try_window_seconds ?? default_secret_try_window_seconds,
    });
    this.password_hashes = options.password_hashes ?? shared_password_hashes;
    this.database = options.database;
    this.app_name = options.app_name;
    this.declared = options.owner_password ?? null;
    this.token_prefix = options.token_prefix ?? "xt";
    this.shortest_password = options.shortest_password ?? 12;
    this.declared_token_list = options.declared_tokens ?? [];
    this.scopes = options.token_scopes ?? {};
    this.longest_token_days = options.longest_token_days ?? null;
    migrate(this.database, schema, { owner: "accounts" });
    keep_one_owner(this.database, this.declared?.identity ?? null);
  }

  // The name single sign-on or the trusted proxy must give to sign the owner in, from the accounts file, or null when it
  // names none, so neither signs anyone in.
  get identity(): string | null {
    return this.declared?.identity ?? null;
  }

  // ── Owner ────────────────────────────────────────────────────────────────

  owner(): Owner {
    const row = this.get("SELECT * FROM account_users WHERE name = ?", owner_name);
    return {
      totp_enabled: Boolean(row?.totp_secret),
      has_password: this.password_hash() !== null,
      source: this.declared === null ? "page" : "declared",
    };
  }

  // Checks the password and then any second factor, hashing on the thread, so a request handler uses `authenticate_async`.
  authenticate(password: string, code: string | undefined): SignInCheck {
    const stored = this.password_hash();
    // No password at all still costs a hash, so timing does not tell whether one is set.
    const password_ok = verify_password(password, stored ?? stand_in_hash);
    return this.after_password(stored !== null && password_ok, code);
  }

  // The same check with the hash in one of the shared slots, which throws `PasswordHashesBusy` when they are full.
  async authenticate_async(password: string, code: string | undefined): Promise<SignInCheck> {
    const stored = this.password_hash();
    const password_ok = await this.password_hashes.verify(password, stored ?? stand_in_hash);
    return this.after_password(stored !== null && password_ok, code);
  }

  // Checks the second factor once the password is right, a recovery code standing in for a code once, each counted as a try.
  private after_password(password_ok: boolean, code: string | undefined): SignInCheck {
    if (!password_ok) return { owner: null, needs_code: false };
    const owner = this.owner();
    if (!owner.totp_enabled) return { owner, needs_code: false };
    if (!code) return { owner: null, needs_code: true };
    const wait = this.secret_tries.take("code");
    if (wait > 0) return { owner: null, needs_code: true, retry_after_seconds: wait };
    if (!this.second_factor(code)) return { owner: null, needs_code: true };
    this.secret_tries.give_back("code");
    return { owner, needs_code: true };
  }

  // This hashes on the thread, so a request handler uses `change_password_async`.
  change_password(current: unknown, next: unknown): void {
    const stored = this.take_password_try();
    if (stored === null || typeof current !== "string" || !verify_password(current, stored)) throw new AccountError("The current password is wrong.", 403);
    this.secret_tries.give_back("password");
    this.set_password_hash(hash_password(this.checked_password(next)));
  }

  async change_password_async(current: unknown, next: unknown): Promise<void> {
    const stored = this.take_password_try();
    if (stored === null || typeof current !== "string" || !(await this.password_hashes.verify(current, stored))) {
      throw new AccountError("The current password is wrong.", 403);
    }
    this.secret_tries.give_back("password");
    this.set_password_hash(await this.password_hashes.hash(this.checked_password(next)));
  }

  // Counts a try at the current password, refusing it once the tries are used up, and answers the stored hash.
  private take_password_try(): string | null {
    if (this.declared !== null) throw new AccountError("The password cannot be changed here: it is in the accounts file.", 403);
    const wait = this.secret_tries.take("password");
    if (wait > 0) throw new AccountError(too_many_tries_text, 429, wait);
    return this.password_hash();
  }

  private set_password_hash(password_hash: string): void {
    this.ensure_row();
    this.run("UPDATE account_users SET password_hash = ? WHERE name = ?", password_hash, owner_name);
  }

  // ── Second factor ────────────────────────────────────────────────────────

  // Starts setting up a second factor: the secret waits until a code from it proves the app has it.
  start_totp(): { secret: string; uri: string } {
    this.ensure_row();
    const secret = new_secret();
    this.run("UPDATE account_users SET totp_pending = ? WHERE name = ?", secret, owner_name);
    return { secret, uri: otpauth_uri(secret, this.identity ?? owner_name, this.app_name) };
  }

  confirm_totp(code: unknown): string[] {
    const row = this.get("SELECT totp_pending FROM account_users WHERE name = ?", owner_name);
    const pending = row?.totp_pending ? String(row.totp_pending) : null;
    if (pending === null) throw new AccountError("Start setting up the second factor first.");
    const step = matching_step(pending, String(code ?? ""));
    if (step === null) throw new AccountError("That code does not match; check the phone's clock and try the next one.");
    const codes = Array.from({ length: recovery_code_count }, () => randomBytes(5).toString("hex"));
    this.run(
      "UPDATE account_users SET totp_secret = ?, totp_pending = NULL, totp_last_step = ?, recovery_codes = ? WHERE name = ?",
      pending, step, JSON.stringify(codes.map(digest)), owner_name,
    );
    return codes;
  }

  // Turning the second factor off takes a code, counted against the same tries as signing in with one.
  disable_totp(code: unknown): void {
    const wait = this.secret_tries.take("code");
    if (wait > 0) throw new AccountError(too_many_tries_text, 429, wait);
    if (!this.second_factor(String(code ?? ""))) throw new AccountError("That code does not match.", 403);
    this.secret_tries.give_back("code");
    this.run("UPDATE account_users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL, recovery_codes = NULL WHERE name = ?", owner_name);
  }

  // A code from the app, each used once, or one of the recovery codes, each used once.
  private second_factor(code: string): boolean {
    const row = this.get("SELECT totp_secret, totp_last_step, recovery_codes FROM account_users WHERE name = ?", owner_name);
    if (!row?.totp_secret) return false;
    const step = matching_step(String(row.totp_secret), code);
    if (step !== null) {
      if (row.totp_last_step !== null && step <= Number(row.totp_last_step)) return false;
      this.run("UPDATE account_users SET totp_last_step = ? WHERE name = ?", step, owner_name);
      return true;
    }
    const recovery = JSON.parse(String(row.recovery_codes ?? "[]")) as string[];
    const index = recovery.indexOf(digest(code.trim().toLowerCase()));
    if (index === -1) return false;
    recovery.splice(index, 1);
    this.run("UPDATE account_users SET recovery_codes = ? WHERE name = ?", JSON.stringify(recovery), owner_name);
    return true;
  }

  // ── Sessions ─────────────────────────────────────────────────────────────

  // Opens a session and hands back the secret its cookie holds; only a digest of it is kept.
  open_session(fields: { remember: boolean; label: string; lifetime_in_seconds: number | null }): { secret: string; id: number } {
    const secret = randomBytes(32).toString("base64url");
    const now = now_seconds();
    const expires = fields.lifetime_in_seconds === null ? null : now + fields.lifetime_in_seconds;
    const id = this.run(
      "INSERT INTO account_sessions (hash, name, remember, label, created_epoch, last_seen_epoch, expires_epoch) VALUES (?, ?, ?, ?, ?, ?, ?)",
      digest(secret), owner_name, fields.remember ? 1 : 0, fields.label.slice(0, 200), now, now, expires,
    );
    return { secret, id };
  }

  // The session the secret opens, noting it was seen, or null when it is unknown or ended.
  session(secret: string): SessionInfo | null {
    const row = this.get("SELECT * FROM account_sessions WHERE hash = ? AND name = ?", digest(secret), owner_name);
    if (!row) return null;
    const session = session_of(row);
    const now = now_seconds();
    if (session.expires_epoch !== null && session.expires_epoch <= now) {
      this.run("DELETE FROM account_sessions WHERE id = ?", session.id);
      return null;
    }
    if (now - session.last_seen_epoch >= seen_interval_in_seconds) {
      this.run("UPDATE account_sessions SET last_seen_epoch = ? WHERE id = ?", now, session.id);
      session.last_seen_epoch = now;
    }
    return session;
  }

  sessions(): SessionInfo[] {
    this.run("DELETE FROM account_sessions WHERE expires_epoch IS NOT NULL AND expires_epoch <= ?", now_seconds());
    return this.all("SELECT * FROM account_sessions WHERE name = ? ORDER BY last_seen_epoch DESC", owner_name).map(session_of);
  }

  // Ends one session.
  close_session(id: number): void {
    const changed = this.run("DELETE FROM account_sessions WHERE id = ? AND name = ?", id, owner_name);
    if (changed === 0) throw new AccountError("No such session.", 404);
  }

  // Ends every session except the one kept, such as after the password changed.
  close_sessions(keep: number | null = null): void {
    this.run("DELETE FROM account_sessions WHERE name = ? AND id IS NOT ?", owner_name, keep);
  }

  // ── Tokens ───────────────────────────────────────────────────────────────

  // A token that acts as the owner, shown once; only its digest is kept. A scoped token is read-only plus its scope's calls.
  // A program's unless `kind` says the device sign-in made it, which is always a full token.
  create_token(fields: { name: unknown; read_only: unknown; scope?: unknown; days?: unknown; kind?: TokenKind }): { token: string; id: number; expires_epoch: number | null; holder: string } {
    const label = String(fields.name ?? "").trim();
    if (!label || label.length > 64) throw new AccountError("Give the token a name of up to 64 characters, such as what will use it.");
    const kind: TokenKind = fields.kind === "device" ? "device" : "program";
    const scope = fields.scope === undefined || fields.scope === null || fields.scope === "" ? null : String(fields.scope);
    if (kind === "device" && (scope !== null || fields.read_only !== false)) throw new AccountError("A device's token is a full token.");
    if (scope !== null && !Object.hasOwn(this.scopes, scope)) throw new AccountError(`No token scope named '${scope}'.`);
    const days = this.token_days(fields.days);
    const now = now_seconds();
    const expires_epoch = days === null ? null : now + days * 86400;
    const token = `${this.token_prefix}_${randomBytes(32).toString("base64url")}`;
    const holder = randomBytes(12).toString("hex");
    const id = this.run(
      "INSERT INTO account_tokens (name, hash, owner, read_only, scope, kind, created_epoch, expires_epoch, holder) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      label, digest(token), owner_name, scope !== null || fields.read_only !== false ? 1 : 0, scope, kind, now, expires_epoch, holder,
    );
    return { token, id, expires_epoch, holder: `token:${holder}` };
  }

  // How many days a new token lasts, or null for one that never ends.
  private token_days(given: unknown): number | null {
    const longest = this.longest_token_days;
    if (given === undefined || given === null || given === "") return longest;
    const days = Number(given);
    if (!Number.isInteger(days) || days < 1) throw new AccountError("Give the token's lifetime as a whole number of days.");
    if (longest !== null && days > longest) throw new AccountError(`A token lasts at most ${longest} days.`);
    return days;
  }

  // The narrower tokens the app offers, in the order it gave them.
  get token_scopes(): TokenScopeInfo[] {
    return Object.entries(this.scopes).map(([id, scope]) => ({ id, label: scope.label, hint: scope.hint ?? "", calls: [...scope.calls] }));
  }

  // The scope a token is kept to, or null for one the app no longer offers, which then only reads.
  token_scope(id: string | null): TokenScopeInfo | null {
    return id === null ? null : this.token_scopes.find((scope) => scope.id === id) ?? null;
  }

  tokens(): Token[] {
    return this.all("SELECT * FROM account_tokens WHERE owner = ? ORDER BY id", owner_name).map(token_of);
  }

  // One token by its id, or null.
  token(id: number): Token | null {
    const row = this.get("SELECT * FROM account_tokens WHERE id = ? AND owner = ?", id, owner_name);
    return row ? token_of(row) : null;
  }

  // Revokes a token, answering its holder so what it was allowed goes too.
  delete_token(id: number): string {
    const found = this.token(id);
    const changed = this.run("DELETE FROM account_tokens WHERE id = ? AND owner = ?", id, owner_name);
    if (changed === 0 || found === null) throw new AccountError("No such token.", 404);
    return found.holder;
  }

  // The token when it is valid, noting when it was last used.
  check_token(token: string): Token | null {
    const row = this.get("SELECT * FROM account_tokens WHERE hash = ? AND owner = ?", digest(token), owner_name);
    if (!row) return null;
    const now = now_seconds();
    if (row.expires_epoch !== null && row.expires_epoch !== undefined && Number(row.expires_epoch) <= now) return null;
    this.run("UPDATE account_tokens SET last_used_epoch = ? WHERE id = ?", now, Number(row.id));
    return { ...token_of(row), last_used_epoch: now };
  }

  // The config's tokens, which a reload of the config may replace.
  get declared_tokens(): readonly DeclaredToken[] {
    return this.declared_token_list;
  }

  set_declared_tokens(tokens: readonly DeclaredToken[]): void {
    this.declared_token_list = tokens;
  }

  // The config's token the presented one matches, or null.
  check_declared_token(token: string): DeclaredToken | null {
    return match_declared_token(this.declared_token_list, token);
  }

  // ── Preferences ──────────────────────────────────────────────────────────

  // The owner's preference under the key, or null when none is stored.
  pref(key: string): StoredPref | null {
    const row = this.get("SELECT key, value, changed_epoch FROM account_prefs WHERE name = ? AND key = ?", owner_name, key);
    return row ? { key: String(row.key), value: String(row.value), changed_epoch: Number(row.changed_epoch) } : null;
  }

  // Keeps the owner's preference under the key as the JSON text given, replacing any before it.
  set_pref(key: string, value: string): StoredPref {
    const changed_epoch = now_seconds();
    this.run(
      "INSERT INTO account_prefs (name, key, value, changed_epoch) VALUES (?, ?, ?, ?) ON CONFLICT (name, key) DO UPDATE SET value = excluded.value, changed_epoch = excluded.changed_epoch",
      owner_name, key, value, changed_epoch,
    );
    return { key, value, changed_epoch };
  }

  // ── Checks ───────────────────────────────────────────────────────────────

  private checked_password(value: unknown): string {
    if (typeof value !== "string" || value.length < this.shortest_password) {
      throw new AccountError(`A password needs at least ${this.shortest_password} characters.`);
    }
    return value;
  }

  // The accounts file's hash, or the one kept in the database, or null when there is none.
  private password_hash(): string | null {
    if (this.declared !== null) return this.declared.hash;
    const row = this.get("SELECT password_hash FROM account_users WHERE name = ?", owner_name);
    return row?.password_hash ? String(row.password_hash) : null;
  }

  // The owner has no row until their second factor or a password set on the page needs one.
  private ensure_row(): void {
    if (this.get("SELECT name FROM account_users WHERE name = ?", owner_name)) return;
    this.run("INSERT INTO account_users (name, role, created_epoch) VALUES (?, ?, ?)", owner_name, owner_name, now_seconds());
  }

  // ── Database ─────────────────────────────────────────────────────────────

  private get(sql: string, ...params: SqlValue[]): Row | undefined {
    return this.database.prepare(sql).get(...params) as Row | undefined;
  }

  private all(sql: string, ...params: SqlValue[]): Row[] {
    return this.database.prepare(sql).all(...params) as Row[];
  }

  // The new row's id for an insert, or how many rows changed otherwise.
  private run(sql: string, ...params: SqlValue[]): number {
    const result = this.database.prepare(sql).run(...params);
    return Number(sql.trimStart().startsWith("INSERT") ? result.lastInsertRowid : result.changes);
  }
}

// ── Rows ─────────────────────────────────────────────────────────────────────

// With no password set this hash is checked, so it takes as long to refuse as a wrong password.
const stand_in_hash = hash_password(randomBytes(16).toString("hex"));

function session_of(row: Row): SessionInfo {
  return {
    id: Number(row.id),
    remember: Boolean(row.remember),
    label: String(row.label),
    created_epoch: Number(row.created_epoch),
    last_seen_epoch: Number(row.last_seen_epoch),
    expires_epoch: row.expires_epoch === null ? null : Number(row.expires_epoch),
  };
}

function token_of(row: Row): Token {
  return {
    id: Number(row.id),
    name: String(row.name),
    kind: row.kind === "device" ? "device" : "program",
    read_only: Boolean(row.read_only),
    scope: row.scope === null || row.scope === undefined ? null : String(row.scope),
    created_epoch: Number(row.created_epoch),
    last_used_epoch: row.last_used_epoch === null ? null : Number(row.last_used_epoch),
    expires_epoch: row.expires_epoch === null || row.expires_epoch === undefined ? null : Number(row.expires_epoch),
    holder: `token:${String(row.holder ?? row.id)}`,
  };
}

export function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function now_seconds(): number {
  return Math.floor(Date.now() / 1000);
}
