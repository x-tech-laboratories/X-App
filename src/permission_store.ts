// A device's own list of what it allows each other device, kept in tables that never sync, and the published row: a
// synced row keyed by this device's id, written only by this device, holding its list for the others to read.

// ── Imports ──────────────────────────────────────────────────────────────────

import { default_link_template, format_grant, grant_in_force, is_permission_domain, is_permission_level, parse_grant, template_grants, template_named, template_of, type Grant, type HolderKind, type PermissionDomain, type PermissionEntry, type PermissionTemplate } from "./permissions.ts";
import { in_transaction, type MigrationStep, type SqlDatabase } from "./sql.ts";
import { mark_peer_for_resend, type SyncedTable } from "./sync_engine.ts";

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
  // The devices followed with each one's last list, the followed devices that introduced an entry (set_by), and the follows published.
  `CREATE TABLE permission_follows (
     device TEXT PRIMARY KEY,
     holders TEXT,
     seen TEXT NOT NULL DEFAULT ''
   );
   ALTER TABLE permission_holders ADD COLUMN set_by TEXT;
   ALTER TABLE published_permissions ADD COLUMN follows TEXT NOT NULL DEFAULT '[]';`,
  // The newest refusals of a token's calls, kept as sync keeps the changes it refused.
  `CREATE TABLE permission_refusals (
     id INTEGER PRIMARY KEY,
     at TEXT NOT NULL,
     holder TEXT NOT NULL,
     asked TEXT NOT NULL,
     reason TEXT NOT NULL
   );`,
];

// Only the published row syncs, to a peer allowed Devices at View.
export const permission_tables: readonly SyncedTable[] = [{ name: published_permissions_table, key_columns: ["device"], access: { domain: "devices" } }];

// ── Shapes ───────────────────────────────────────────────────────────────────

// One holder of the list: its template if its grants match one, its grants in force, and the followed devices that introduced it.
export interface HolderPermissions {
  holder: string;
  kind: HolderKind;
  template: PermissionTemplate | null;
  grants: Grant[];
  introduced_by?: string[];
  /** @deprecated The same as introduced_by: an entry is introduced by a followed device, no longer set by it. */
  set_by?: string[];
}

// Another device's published list, as it wrote it, with the devices it follows.
export interface PublishedPermissions {
  device: string;
  holders: HolderPermissions[];
  follows: string[];
  updated_at: string;
}

// A device this one follows, with the devices it last said it lists over the sealed connection; null until it answered.
export interface FollowedDevice {
  device: string;
  holders: HolderPermissions[] | null;
  // The followed device's published row's time when the list was asked for, so a newer row asks again.
  seen: string;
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
  const holders = database.prepare("SELECT holder, kind, template, set_by FROM permission_holders ORDER BY holder").all() as { holder: string; kind: string; template: string | null; set_by: string | null }[];
  return holders.map((row) => {
    const grants = list.filter((entry) => entry.holder === row.holder).map(({ holder: _holder, ...grant }) => grant);
    const stored = template_named(row.template);
    const introduced_by = string_list(row.set_by);
    return { holder: row.holder, kind: row.kind === "token" ? "token" : "device", template: stored !== null && template_of(grants) === stored ? stored : null, grants, ...(introduced_by.length > 0 ? { introduced_by, set_by: introduced_by } : {}) };
  });
}

// A JSON list of ids, read with care: anything else reads as none.
function string_list(text: string | null | undefined): string[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? parsed.filter((each): each is string => typeof each === "string" && each !== "") : [];
  } catch {
    return [];
  }
}

// Holders another device wrote, kept only where each part reads as a holder and each grant as a grant.
export function holders_from(value: unknown): HolderPermissions[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((holder: unknown) => {
    if (!holder || typeof holder !== "object") return [];
    const { holder: id, kind, grants } = holder as { holder?: unknown; kind?: unknown; grants?: unknown };
    if (typeof id !== "string" || id === "") return [];
    const read = (Array.isArray(grants) ? grants : []).flatMap((grant: unknown) => {
      if (!grant || typeof grant !== "object") return [];
      const parsed = parse_grant(format_grant(grant as Grant));
      if (!parsed) return [];
      const { until, confirm } = grant as { until?: unknown; confirm?: unknown };
      return [{ ...parsed, ...(typeof until === "string" ? { until } : {}), ...(confirm === true ? { confirm: true } : {}) }];
    });
    return [{ holder: id, kind: kind === "token" ? ("token" as const) : ("device" as const), template: template_of(read), grants: read }];
  });
}

// One holder's entry, or null when this device lists it not at all.
export function read_holder(database: SqlDatabase, holder: string, at: number = Date.now()): HolderPermissions | null {
  return read_holders(database, at).find((each) => each.holder === holder) ?? null;
}

// Every device's published list as it last reached this one, this device's own included.
export function read_published(database: SqlDatabase): PublishedPermissions[] {
  const rows = database.prepare(`SELECT device, holders, follows, updated_at FROM ${published_permissions_table} ORDER BY device`).all() as { device: string; holders: string; follows: string; updated_at: string }[];
  return rows.map((row) => {
    let holders: HolderPermissions[] = [];
    try {
      const parsed = JSON.parse(row.holders) as unknown;
      // A device still on 0.224.9 publishes the templates' former ids, read here as their new names.
      if (Array.isArray(parsed)) holders = (parsed as HolderPermissions[]).map((holder) => (holder && typeof holder === "object" ? { ...holder, template: template_named(holder.template) } : holder));
    } catch {
      holders = [];
    }
    return { device: row.device, holders, follows: string_list(row.follows), updated_at: row.updated_at };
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
  // A token's grants are this device's alone and never published.
  const listed = read_holders(database, at).filter((holder) => holder.kind === "device");
  const holders = JSON.stringify(listed);
  const follows = JSON.stringify(followed_devices(database));
  const current = database.prepare(`SELECT holders, follows FROM ${published_permissions_table} WHERE device = ?`).get(me) as { holders: string; follows: string } | undefined;
  // An empty list is published only over one published before, so a device that lists nobody writes nothing to sync.
  if ((current?.holders === holders && current.follows === follows) || (current === undefined && holders === "[]" && follows === "[]")) return;
  for (const device of changed_holders(current?.holders, listed)) mark_peer_for_resend(database, device);
  database
    .prepare(`INSERT INTO ${published_permissions_table} (device, holders, follows, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (device) DO UPDATE SET holders = excluded.holders, follows = excluded.follows, updated_at = excluded.updated_at`)
    .run(me, holders, follows, new Date(at).toISOString());
}

// The holders whose grants differ from the list published before, each to be sent everything again under its new view.
function changed_holders(before: string | undefined, now: readonly HolderPermissions[]): string[] {
  let was: HolderPermissions[] = [];
  try {
    was = before ? holders_from(JSON.parse(before)) : [];
  } catch {
    was = [];
  }
  const grants_of = (list: readonly HolderPermissions[]) => new Map(list.map((holder) => [holder.holder, JSON.stringify(holder.grants.map((grant) => `${format_grant(grant)} ${grant.until ?? ""} ${grant.confirm ? "confirm" : ""}`).sort())]));
  const old_grants = grants_of(was);
  const new_grants = grants_of(now);
  return [...new Set([...old_grants.keys(), ...new_grants.keys()])].filter((device) => old_grants.get(device) !== new_grants.get(device));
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

// ── Tokens ───────────────────────────────────────────────────────────────────

// Gives a token exactly these grants, replacing what it had; grants of a token never change what is published.
export function set_token_grants(database: SqlDatabase, holder: string, grants: readonly Grant[]): void {
  in_transaction(database, () => {
    ensure_holder(database, holder, "token");
    database.prepare("DELETE FROM permission_grants WHERE holder = ?").run(holder);
    for (const grant of grants) if (grant.level !== "none") write_grant(database, holder, grant);
    mark_holder(database, holder, template_of(grants));
  });
}

// Whether the list names the holder at all, as a token adopted or given grants is.
export function is_listed(database: SqlDatabase, holder: string): boolean {
  return database.prepare("SELECT 1 FROM permission_holders WHERE holder = ?").get(holder) !== undefined;
}

// A token's refused call, the newest twenty kept.
export function record_token_refusal(database: SqlDatabase, holder: string, asked: string, reason: string): void {
  database.prepare("INSERT INTO permission_refusals (at, holder, asked, reason) VALUES (?, ?, ?, ?)").run(new Date().toISOString(), holder, asked, reason);
  database.exec("DELETE FROM permission_refusals WHERE id <= (SELECT max(id) - 20 FROM permission_refusals)");
}

export interface TokenRefusal {
  at: string;
  holder: string;
  asked: string;
  reason: string;
}

// The refused calls of tokens, newest first.
export function read_token_refusals(database: SqlDatabase): TokenRefusal[] {
  return (database.prepare("SELECT at, holder, asked, reason FROM permission_refusals ORDER BY id DESC").all() as unknown as TokenRefusal[]).map((row) => ({ ...row }));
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

// A device removed here loses what it was allowed, an introduced one kept at No access; a followed one stops being followed, with the entries only it introduced.
export function forget_holder(database: SqlDatabase, holder: string): void {
  if (!has_permission_tables(database)) return;
  in_transaction(database, () => {
    const followed = followed_devices(database).includes(holder);
    database.prepare("DELETE FROM permission_grants WHERE holder = ?").run(holder);
    if (!followed && is_introduced(database, holder)) mark_holder(database, holder, null);
    else database.prepare("DELETE FROM permission_holders WHERE holder = ?").run(holder);
    if (followed) {
      database.prepare("DELETE FROM permission_follows WHERE device = ?").run(holder);
      for (const row of set_by_rows(database)) {
        const rest = row.set_by.filter((device) => device !== holder);
        if (rest.length === row.set_by.length) continue;
        if (rest.length === 0) remove_entry(database, row.holder);
        else write_set_by(database, row.holder, rest);
      }
      introduce_follows(database);
    }
    publish_permissions(database);
  });
}

// A device the configuration names gets exactly these grants as an entry of this device's own, no longer introduced by a follow.
export function set_declared_grants(database: SqlDatabase, holder: string, grants: readonly Grant[]): void {
  if (!has_permission_tables(database)) return;
  in_transaction(database, () => {
    ensure_holder(database, holder, "device");
    database.prepare("DELETE FROM permission_grants WHERE holder = ?").run(holder);
    for (const grant of grants) if (grant.level !== "none") write_grant(database, holder, grant);
    mark_holder(database, holder, template_of(grants.filter((grant) => grant.level !== "none")));
    write_set_by(database, holder, []);
    forget_ended(database, Date.now());
    publish_permissions(database);
  });
}

// Before a device the configuration no longer names is removed, it is marked as introduced by each followed device still listing it, so it stays at No access.
export function release_declared_holder(database: SqlDatabase, holder: string, at: number = Date.now()): void {
  if (!has_permission_tables(database)) return;
  const listing = read_follows(database).filter((follow) => (follow.holders ?? []).some((each) => each.holder === holder && lists_device(each, at))).map((follow) => follow.device);
  if (listing.length > 0 && listed_holders(database).has(holder)) write_set_by(database, holder, listing);
}

// ── Following ────────────────────────────────────────────────────────────────

// The devices this one follows, by id.
export function followed_devices(database: SqlDatabase): string[] {
  try {
    return (database.prepare("SELECT device FROM permission_follows ORDER BY device").all() as { device: string }[]).map((row) => row.device);
  } catch {
    return [];
  }
}

export function read_follows(database: SqlDatabase): FollowedDevice[] {
  const rows = database.prepare("SELECT device, holders, seen FROM permission_follows ORDER BY device").all() as { device: string; holders: string | null; seen: string }[];
  return rows.map((row) => {
    let holders: HolderPermissions[] | null = null;
    try {
      holders = row.holders === null ? null : holders_from(JSON.parse(row.holders));
    } catch {
      holders = null;
    }
    return { device: row.device, holders, seen: row.seen };
  });
}

function set_by_rows(database: SqlDatabase): { holder: string; set_by: string[] }[] {
  const rows = database.prepare("SELECT holder, set_by FROM permission_holders WHERE set_by IS NOT NULL").all() as { holder: string; set_by: string }[];
  return rows.map((row) => ({ holder: row.holder, set_by: string_list(row.set_by) }));
}

// Whether a followed device introduced this holder, so that removing it here keeps it at No access.
function is_introduced(database: SqlDatabase, holder: string): boolean {
  return set_by_rows(database).some((row) => row.holder === holder && row.set_by.length > 0);
}

// Whether a holder is listed above No access, which an introduced entry kept with no grants is not.
export function lists_above_none(holder: HolderPermissions | null | undefined): boolean {
  return holder !== null && holder !== undefined && holder.grants.some((grant) => grant.level !== "none");
}

function write_set_by(database: SqlDatabase, holder: string, set_by: readonly string[]): void {
  database.prepare("UPDATE permission_holders SET set_by = ? WHERE holder = ?").run(set_by.length > 0 ? JSON.stringify([...set_by].sort()) : null, holder);
}

function remove_entry(database: SqlDatabase, holder: string): void {
  database.prepare("DELETE FROM permission_grants WHERE holder = ?").run(holder);
  database.prepare("DELETE FROM permission_holders WHERE holder = ?").run(holder);
}

// The followed devices whose list says they follow this device, which this device then may not follow.
function follows_back(database: SqlDatabase, device: string): boolean {
  const me = this_device(database);
  return read_published(database).some((row) => row.device === device && row.follows.includes(me));
}

// Whether a followed device's list names a holder above No access: by its id alone, or with a grant in force above None.
function lists_device(holder: HolderPermissions, at: number): boolean {
  return holder.kind === "device" && (holder.grants.length === 0 || holder.grants.some((grant) => grant.level !== "none" && grant_in_force(grant, at)));
}

// Adds each device a followed device lists and this one does not, at the default, never raising one listed here, and removes the ones no followed device lists.
export function introduce_follows(database: SqlDatabase, at: number = Date.now()): void {
  const me = this_device(database);
  const follows = read_follows(database);
  const followed = new Set(follows.map((each) => each.device));
  // A followed device that has not answered yet keeps the entries it introduced.
  const unheard = new Set(follows.filter((each) => each.holders === null).map((each) => each.device));
  const listed_by = new Map<string, string[]>();
  for (const follow of follows) {
    for (const holder of follow.holders ?? []) {
      if (holder.holder === me || holder.holder === follow.device || !lists_device(holder, at)) continue;
      listed_by.set(holder.holder, [...(listed_by.get(holder.holder) ?? []), follow.device]);
    }
  }
  const rows = new Map(set_by_rows(database).map((row) => [row.holder, row.set_by]));
  const listed = listed_holders(database);
  for (const [holder, set_by] of rows) {
    const kept = [...new Set([...(listed_by.get(holder) ?? []), ...set_by.filter((device) => unheard.has(device))])];
    // A device this one follows is never removed by another; it only loses the mark.
    if (kept.length === 0 && !followed.has(holder)) remove_entry(database, holder);
    else write_set_by(database, holder, kept);
  }
  for (const [holder, by] of listed_by) {
    if (listed.has(holder)) continue;
    apply_template(database, holder, default_link_template, "device");
    write_set_by(database, holder, by);
  }
}

/** @deprecated Use introduce_follows: a follower no longer mirrors a followed device's grants, it only takes the devices it lists. */
export const mirror_follows = introduce_follows;

// Follows a device: the devices it lists are added here, and removed when it no longer lists them; what it may do here stays as it is.
export function follow_device(database: SqlDatabase, device: string): void {
  if (follows_back(database, device)) throw new Error("That device follows this one, and two devices may not follow each other. Stop following this device on it first.");
  in_transaction(database, () => {
    database.prepare("INSERT INTO permission_follows (device, holders, seen) VALUES (?, NULL, '') ON CONFLICT (device) DO NOTHING").run(device);
    introduce_follows(database);
    forget_ended(database, Date.now());
    publish_permissions(database);
  });
}

// Stops following a device: the entries it introduced stay as they are, no longer removed when it drops them.
export function unfollow_device(database: SqlDatabase, device: string): void {
  in_transaction(database, () => {
    database.prepare("DELETE FROM permission_follows WHERE device = ?").run(device);
    for (const row of set_by_rows(database)) if (row.set_by.includes(device)) write_set_by(database, row.holder, row.set_by.filter((each) => each !== device));
    introduce_follows(database);
    publish_permissions(database);
  });
}

// Keeps the devices a followed device said it lists over the sealed connection, and introduces them; a device not followed is not heard.
export function receive_followed_list(database: SqlDatabase, device: string, holders: unknown, seen: string): boolean {
  if (!has_permission_tables(database) || !followed_devices(database).includes(device)) return false;
  in_transaction(database, () => {
    database.prepare("UPDATE permission_follows SET holders = ?, seen = ? WHERE device = ?").run(JSON.stringify(holders_from(holders)), seen, device);
    introduce_follows(database);
    publish_permissions(database);
  });
  return true;
}

// What a followed device tells a follower it lists: its devices above No access, by id, with their grants only for one that may see them.
export function introduced_list(database: SqlDatabase, with_grants: boolean, at: number = Date.now()): HolderPermissions[] {
  return read_holders(database, at)
    .filter((holder) => holder.kind === "device" && holder.grants.some((grant) => grant.level !== "none"))
    .map((holder) => (with_grants ? { holder: holder.holder, kind: holder.kind, template: holder.template, grants: holder.grants } : { holder: holder.holder, kind: holder.kind, template: null, grants: [] }));
}

// The followed devices whose published row changed since their list last came, or whose list never came.
export function follows_to_refresh(database: SqlDatabase): string[] {
  if (!has_permission_tables(database)) return [];
  const published = new Map(read_published(database).map((row) => [row.device, row.updated_at]));
  return read_follows(database).filter((follow) => follow.holders === null || (published.get(follow.device) ?? "") !== follow.seen).map((follow) => follow.device);
}

// The published row's time for a device, which a list asked for now is recorded against.
export function published_at(database: SqlDatabase, device: string): string {
  return read_published(database).find((row) => row.device === device)?.updated_at ?? "";
}
