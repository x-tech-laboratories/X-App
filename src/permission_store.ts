// A device's own list of what it allows each other device, kept in tables that never sync, and the published row: a
// synced row keyed by this device's id, written only by this device, holding its list for the others to read.

// ── Imports ──────────────────────────────────────────────────────────────────

import { default_link_template, grant_in_force, is_permission_domain, is_permission_level, template_grants, template_named, template_of, type Grant, type HolderKind, type PermissionDomain, type PermissionEntry, type PermissionTemplate } from "./permissions.ts";
import { in_transaction, type MigrationStep, type SqlDatabase } from "./sql.ts";
import type { SyncedTable } from "./sync_engine.ts";

// ── Tables ───────────────────────────────────────────────────────────────────

// The owner the steps are counted under in schema_versions.
export const permission_owner = "permissions";
export const published_permissions_table = "published_permissions";

// The holders and grants never sync; permission_upgrade marks devices linked earlier as still to be given Full access.
export const permission_migrations: readonly MigrationStep[] = [
  `CREATE TABLE permission_holders (
     holder TEXT PRIMARY KEY,
     kind TEXT NOT NULL DEFAULT 'device',
     template TEXT,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE permission_grants (
     holder TEXT NOT NULL REFERENCES permission_holders (holder) ON DELETE CASCADE,
     domain TEXT NOT NULL,
     scope TEXT NOT NULL DEFAULT '',
     level TEXT NOT NULL,
     until TEXT,
     confirm INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (holder, domain, scope)
   );
   CREATE TABLE published_permissions (
     device TEXT PRIMARY KEY,
     holders TEXT NOT NULL DEFAULT '[]',
     updated_at TEXT NOT NULL DEFAULT ''
   );
   CREATE TABLE permission_upgrade (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     adopt_linked INTEGER NOT NULL
   );
   INSERT INTO permission_upgrade (id, adopt_linked) VALUES (1, 1);`,
  // The templates' ids from 0.224.9 take their new names.
  `UPDATE permission_holders SET template = CASE template
     WHEN 'trusted' THEN 'full_access' WHEN 'portable' THEN 'standard' WHEN 'managed' THEN 'execute_only' WHEN 'read_only' THEN 'view_only'
     ELSE template END`,
];

// Only the published row syncs.
export const permission_tables: readonly SyncedTable[] = [{ name: published_permissions_table, key_columns: ["device"] }];

// ── Shapes ───────────────────────────────────────────────────────────────────

// One holder of this device's list: its template while its grants are exactly one, and its grants in force.
export interface HolderPermissions {
  holder: string;
  kind: HolderKind;
  template: PermissionTemplate | null;
  grants: Grant[];
}

// Another device's published list, as it wrote it.
export interface PublishedPermissions {
  device: string;
  holders: HolderPermissions[];
  updated_at: string;
}

interface GrantRow {
  holder: string;
  domain: string;
  scope: string;
  level: string;
  until: string | null;
  confirm: number;
}

// ── Reading ──────────────────────────────────────────────────────────────────

// Whether the database has the tables, as one an app made with define_app has; a bare test database has not.
export function has_permission_tables(database: SqlDatabase): boolean {
  return database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'permission_holders'").get() !== undefined;
}

// This device's id as sync claimed the database for it; empty before any sync peer ran on it.
export function this_device(database: SqlDatabase): string {
  try {
    const row = database.prepare("SELECT device FROM sync_state").get() as { device: string } | undefined;
    return row?.device ?? "";
  } catch {
    return "";
  }
}

function grant_of(row: GrantRow): Grant | null {
  if (!is_permission_domain(row.domain) || !is_permission_level(row.level)) return null;
  return {
    domain: row.domain,
    level: row.level,
    ...(row.scope ? { scope: row.scope } : {}),
    ...(row.until ? { until: row.until } : {}),
    ...(row.confirm ? { confirm: true } : {}),
  };
}

// The whole list as entries, leaving out grants whose end time has passed.
export function read_permission_list(database: SqlDatabase, at: number = Date.now()): PermissionEntry[] {
  const rows = database.prepare("SELECT holder, domain, scope, level, until, confirm FROM permission_grants ORDER BY holder, domain, scope").all() as unknown as GrantRow[];
  return rows.flatMap((row) => {
    const grant = grant_of(row);
    return grant && grant_in_force(grant, at) ? [{ holder: row.holder, ...grant }] : [];
  });
}

// Each holder with its template and grants in force.
export function read_holders(database: SqlDatabase, at: number = Date.now()): HolderPermissions[] {
  const list = read_permission_list(database, at);
  const holders = database.prepare("SELECT holder, kind, template FROM permission_holders ORDER BY holder").all() as { holder: string; kind: string; template: string | null }[];
  return holders.map((row) => {
    const grants = list.filter((entry) => entry.holder === row.holder).map(({ holder: _holder, ...grant }) => grant);
    const stored = template_named(row.template);
    return { holder: row.holder, kind: row.kind === "token" ? "token" : "device", template: stored !== null && template_of(grants) === stored ? stored : null, grants };
  });
}

// One holder's entry, or null when this device lists it not at all.
export function read_holder(database: SqlDatabase, holder: string, at: number = Date.now()): HolderPermissions | null {
  return read_holders(database, at).find((each) => each.holder === holder) ?? null;
}

// Every device's published list as it last reached this one, this device's own included.
export function read_published(database: SqlDatabase): PublishedPermissions[] {
  const rows = database.prepare(`SELECT device, holders, updated_at FROM ${published_permissions_table} ORDER BY device`).all() as { device: string; holders: string; updated_at: string }[];
  return rows.map((row) => {
    let holders: HolderPermissions[] = [];
    try {
      const parsed = JSON.parse(row.holders) as unknown;
      // A device still on 0.224.9 publishes the templates' former ids, read here as their new names.
      if (Array.isArray(parsed)) holders = (parsed as HolderPermissions[]).map((holder) => (holder && typeof holder === "object" ? { ...holder, template: template_named(holder.template) } : holder));
    } catch {
      holders = [];
    }
    return { device: row.device, holders, updated_at: row.updated_at };
  });
}

// ── Writing ──────────────────────────────────────────────────────────────────

function ensure_holder(database: SqlDatabase, holder: string, kind: HolderKind): void {
  database
    .prepare("INSERT INTO permission_holders (holder, kind, template, updated_at) VALUES (?, ?, NULL, ?) ON CONFLICT (holder) DO NOTHING")
    .run(holder, kind, new Date().toISOString());
}

function write_grant(database: SqlDatabase, holder: string, grant: Grant): void {
  database
    .prepare(
      `INSERT INTO permission_grants (holder, domain, scope, level, until, confirm) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (holder, domain, scope) DO UPDATE SET level = excluded.level, until = excluded.until, confirm = excluded.confirm`,
    )
    .run(holder, grant.domain, grant.scope ?? "", grant.level, grant.until ?? null, grant.confirm ? 1 : 0);
}

function mark_holder(database: SqlDatabase, holder: string, template: PermissionTemplate | null): void {
  database.prepare("UPDATE permission_holders SET template = ?, updated_at = ? WHERE holder = ?").run(template, new Date().toISOString(), holder);
}

// Grants whose end time has passed are gone, so a list read later never shows them.
function forget_ended(database: SqlDatabase, at: number): void {
  const rows = database.prepare("SELECT holder, domain, scope, level, until, confirm FROM permission_grants WHERE until IS NOT NULL").all() as unknown as GrantRow[];
  for (const row of rows) {
    const grant = grant_of(row);
    if (!grant || !grant_in_force(grant, at)) database.prepare("DELETE FROM permission_grants WHERE holder = ? AND domain = ? AND scope = ?").run(row.holder, row.domain, row.scope);
  }
}

// Writes this device's list into its published row; nothing before a sync peer gave the database a device id.
export function publish_permissions(database: SqlDatabase, at: number = Date.now()): void {
  const me = this_device(database);
  if (!me) return;
  const holders = JSON.stringify(read_holders(database, at));
  const current = database.prepare(`SELECT holders FROM ${published_permissions_table} WHERE device = ?`).get(me) as { holders: string } | undefined;
  // An empty list is published only over one published before, so a device that lists nobody writes nothing to sync.
  if (current?.holders === holders || (current === undefined && holders === "[]")) return;
  database
    .prepare(`INSERT INTO ${published_permissions_table} (device, holders, updated_at) VALUES (?, ?, ?) ON CONFLICT (device) DO UPDATE SET holders = excluded.holders, updated_at = excluded.updated_at`)
    .run(me, holders, new Date(at).toISOString());
}

// The template's grants in place of the holder's, inside a transaction the caller holds.
function apply_template(database: SqlDatabase, holder: string, template: PermissionTemplate, kind: HolderKind): void {
  ensure_holder(database, holder, kind);
  database.prepare("DELETE FROM permission_grants WHERE holder = ?").run(holder);
  for (const grant of template_grants(template)) write_grant(database, holder, grant);
  mark_holder(database, holder, template);
}

// Gives a holder exactly a template's grants, replacing what it had.
export function set_holder_template(database: SqlDatabase, holder: string, template: PermissionTemplate, kind: HolderKind = "device"): void {
  in_transaction(database, () => {
    apply_template(database, holder, template, kind);
    forget_ended(database, Date.now());
    publish_permissions(database);
  });
}

// Sets one grant of a holder, replacing the one it had in the same domain and scope.
export function set_holder_grant(database: SqlDatabase, holder: string, grant: Grant, kind: HolderKind = "device"): void {
  in_transaction(database, () => {
    ensure_holder(database, holder, kind);
    write_grant(database, holder, grant);
    forget_ended(database, Date.now());
    mark_holder(database, holder, template_of(read_holder(database, holder)?.grants ?? []));
    publish_permissions(database);
  });
}

// Takes one grant away from a holder, by its domain and scope; the holder stays listed.
export function remove_holder_grant(database: SqlDatabase, holder: string, domain: PermissionDomain, scope?: string): void {
  in_transaction(database, () => {
    database.prepare("DELETE FROM permission_grants WHERE holder = ? AND domain = ? AND scope = ?").run(holder, domain, scope ?? "");
    forget_ended(database, Date.now());
    if (database.prepare("SELECT 1 FROM permission_holders WHERE holder = ?").get(holder) !== undefined) mark_holder(database, holder, template_of(read_holder(database, holder)?.grants ?? []));
    publish_permissions(database);
  });
}

// ── Devices joining and leaving ─────────────────────────────────────────────

function listed_holders(database: SqlDatabase): Set<string> {
  return new Set((database.prepare("SELECT holder FROM permission_holders").all() as { holder: string }[]).map((row) => row.holder));
}

// As the sync peer starts: devices linked before lists existed, which could do everything, get Full access, once.
export function adopt_linked_devices(database: SqlDatabase, devices: readonly string[]): void {
  if (!has_permission_tables(database)) return;
  const pending = database.prepare("SELECT adopt_linked FROM permission_upgrade WHERE id = 1").get() as { adopt_linked: number } | undefined;
  // Otherwise the published row is written again only where it differs, such as one published under the former ids.
  if (!pending?.adopt_linked) return publish_permissions(database);
  in_transaction(database, () => {
    const listed = listed_holders(database);
    for (const device of devices) if (!listed.has(device)) apply_template(database, device, "full_access", "device");
    database.prepare("UPDATE permission_upgrade SET adopt_linked = 0 WHERE id = 1").run();
    publish_permissions(database);
  });
}

// A device this one paired, linked or signed in with directly gets the default unless it is listed already.
export function list_unlisted_devices(database: SqlDatabase, devices: readonly string[]): void {
  if (!has_permission_tables(database)) return;
  in_transaction(database, () => {
    const listed = listed_holders(database);
    for (const device of devices) if (!listed.has(device)) apply_template(database, device, default_link_template, "device");
    publish_permissions(database);
  });
}

// When a link is accepted, the template this device gives the device it linked with; a bare test database keeps none.
export function record_linked_device(database: SqlDatabase, device: string, template: PermissionTemplate): void {
  if (!has_permission_tables(database)) return;
  set_holder_template(database, device, template);
}

// A device removed here loses what this device allowed it.
export function forget_holder(database: SqlDatabase, holder: string): void {
  if (!has_permission_tables(database)) return;
  in_transaction(database, () => {
    database.prepare("DELETE FROM permission_grants WHERE holder = ?").run(holder);
    database.prepare("DELETE FROM permission_holders WHERE holder = ?").run(holder);
    publish_permissions(database);
  });
}
