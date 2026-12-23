// The scopes an app declares beside X-App's own, checked as define_app starts, and the calls that read and change this
// device's own list of what it allows each other device, through the API and MCP like the app's own calls.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { ApiSpec } from "../api_spec.ts";
import { parse_duration } from "../durations.ts";
import { follow_device, followed_devices, forget_holder, has_permission_tables, permission_migrations, permission_owner, permission_tables, read_holders, read_published, remove_holder_grant, set_holder_grant, set_holder_template, this_device, unfollow_device, type HolderPermissions } from "../permission_store.ts";
import { base_permission_scopes, format_grant, is_permission_domain, is_permission_template, is_scope_id, parse_grant, permission_domains, permission_templates, read_grant, template_of, type Grant, type PermissionDomain, type PermissionScope, type PermissionScopes, type DevicePermissions, type PermissionTemplate } from "../permissions.ts";
import type { SqlDatabase } from "../sql.ts";
import type { Feature, StoreMethod } from "./define.ts";

export type { DevicePermissions } from "../permissions.ts";

// ── Scopes ───────────────────────────────────────────────────────────────────

// The app's scopes joined to X-App's own, refusing at start what a grant could not name or a request could not wait by.
export function permission_scopes_of(app: string, declared: PermissionScopes | undefined): PermissionScopes {
  const merged: Record<string, Record<string, PermissionScope>> = Object.fromEntries(Object.entries(base_permission_scopes).map(([domain, scopes]) => [domain, { ...scopes }]));
  for (const [domain, scopes] of Object.entries(declared ?? {})) {
    if (!is_permission_domain(domain)) throw new Error(`${app}'s permission_scopes names the domain ${domain}; the domains are ${permission_domains.join(", ")}.`);
    for (const [id, scope] of Object.entries(scopes ?? {})) {
      const name = `${domain}.${id}`;
      if (!is_scope_id(id)) throw new Error(`${app}'s permission scope ${name} needs an id of lower case letters, digits and underscores, starting with a letter.`);
      if (Object.hasOwn(merged[domain] ?? {}, id)) throw new Error(`${app}'s permission scope ${name} is X-App's own; give it another id.`);
      if (typeof scope !== "object" || scope === null) throw new Error(`${app}'s permission scope ${name} must be an object, such as {} or { sensitive: true }.`);
      const unknown = Object.keys(scope).filter((key) => !["sensitive", "label", "wait"].includes(key));
      if (unknown.length > 0) throw new Error(`${app}'s permission scope ${name} has ${unknown.join(", ")}; a scope takes sensitive, label and, for a command, wait.`);
      if (scope.sensitive !== undefined && typeof scope.sensitive !== "boolean") throw new Error(`${app}'s permission scope ${name} needs sensitive as true or false.`);
      if (scope.label !== undefined && (typeof scope.label !== "string" || scope.label.trim() === "")) throw new Error(`${app}'s permission scope ${name} needs a label in words.`);
      if (scope.wait !== undefined) {
        if (domain !== "commands") throw new Error(`${app}'s permission scope ${name} sets wait, which only a command scope has.`);
        if (typeof scope.wait !== "string" || parse_duration(scope.wait, `${name}.wait`) <= 0) throw new Error(`${app}'s permission scope ${name} needs wait as a duration longer than nothing, such as "10m".`);
      }
      (merged[domain] ??= {})[id] = { ...scope };
    }
  }
  return merged as PermissionScopes;
}

// ── Calls ────────────────────────────────────────────────────────────────────

export interface PermissionMethods {
  list_device_permissions: (database: SqlDatabase) => DevicePermissions[];
  set_device_template: (database: SqlDatabase, device: string, template: PermissionTemplate) => DevicePermissions;
  set_device_grant: (database: SqlDatabase, device: string, grant: string, until?: string, confirm?: boolean) => DevicePermissions;
  remove_device_grant: (database: SqlDatabase, device: string, grant: string) => DevicePermissions;
  unlist_device: (database: SqlDatabase, device: string) => DevicePermissions;
  follow_device: (database: SqlDatabase, device: string) => DevicePermissions;
  unfollow_device: (database: SqlDatabase, device: string) => DevicePermissions;
}

// The devices sync knows of, the ones the list names, and the ones that published a list, this device left out.
function known_devices(database: SqlDatabase, holders: readonly HolderPermissions[]): string[] {
  let synced: string[] = [];
  try {
    synced = (database.prepare("SELECT device FROM sync_peers").all() as { device: string }[]).map((row) => row.device);
  } catch {
    synced = [];
  }
  const me = this_device(database);
  const devices = new Set([...synced, ...holders.filter((holder) => holder.kind === "device").map((holder) => holder.holder), ...read_published(database).map((row) => row.device)]);
  devices.delete(me);
  devices.delete("");
  return [...devices].sort();
}

const written = (grants: readonly Grant[]) => grants.map((grant) => ({ grant: format_grant(grant), ...grant }));

// What that device's published list gives this one, its grants read with care since another device wrote them.
function allowed_by(database: SqlDatabase, device: string): DevicePermissions["allows_this_device"] {
  const me = this_device(database);
  const row = read_published(database).find((each) => each.device === device);
  const mine = row?.holders.find((holder) => holder?.holder === me);
  if (!mine) return null;
  const grants = (Array.isArray(mine.grants) ? mine.grants : []).flatMap((grant) => {
    const read = grant && typeof grant === "object" ? parse_grant(format_grant(grant)) : null;
    return read ? [{ ...read, ...(typeof grant.until === "string" ? { until: grant.until } : {}), ...(grant.confirm === true ? { confirm: true } : {}) }] : [];
  });
  return { template: template_of(grants), grants: written(grants) };
}

function device_permissions(database: SqlDatabase, device: string, holder: HolderPermissions | undefined, followed: readonly string[]): DevicePermissions {
  return { device, listed: holder !== undefined, template: holder?.template ?? null, grants: written(holder?.grants ?? []), allows_this_device: allowed_by(database, device), followed: followed.includes(device), set_by: holder?.set_by ?? [] };
}

// An entry taken from a followed device changes only there, or here once this device stops following it.
function checked_own(database: SqlDatabase, device: string): string {
  const set_by = read_holders(database).find((holder) => holder.holder === device)?.set_by ?? [];
  if (set_by.length > 0) throw new Error(`What ${device} may do here is set by the device this one follows (${set_by.join(", ")}); change it there, or stop following that device to change it here.`);
  return device;
}

// A followed device has Full access while it is followed; unlisting it, which ends the follow, stays open.
function checked_unfollowed(database: SqlDatabase, device: string): string {
  if (followed_devices(database).includes(device)) throw new Error(`${device} has Full access while this device follows it; stop following it to change what it may do here.`);
  return checked_own(database, device);
}

// A device other than this one, named by its id.
function checked_device(database: SqlDatabase, device: unknown): string {
  if (typeof device !== "string" || device.trim() === "") throw new Error("Name the device by its id, as list_device_permissions gives it.");
  if (device === this_device(database)) throw new Error("This device always may do everything on itself; name another device.");
  return device;
}

export function permissions_feature(scopes: PermissionScopes): Feature {
  // A grant may name a scope the app or X-App declared.
  function checked_scope(domain: PermissionDomain, scope: string | undefined): void {
    if (scope === undefined || Object.hasOwn(scopes[domain] ?? {}, scope)) return;
    const known = Object.keys(scopes[domain] ?? {});
    throw new Error(`The ${domain} domain has no scope ${scope}; it has ${known.length > 0 ? known.join(", ") : "none"}.`);
  }

  function one(database: SqlDatabase, device: string): DevicePermissions {
    return device_permissions(database, device, read_holders(database).find((holder) => holder.holder === device), followed_devices(database));
  }

  const methods: PermissionMethods = {
    list_device_permissions: (database) => {
      if (!has_permission_tables(database)) return [];
      const holders = read_holders(database);
      const followed = followed_devices(database);
      return known_devices(database, holders).map((device) => device_permissions(database, device, holders.find((holder) => holder.holder === device), followed));
    },
    set_device_template: (database, device, template) => {
      const id = checked_unfollowed(database, checked_device(database, device));
      if (!is_permission_template(template)) throw new Error(`${JSON.stringify(template)} is not a template; use ${Object.keys(permission_templates).join(", ")}.`);
      set_holder_template(database, id, template);
      return one(database, id);
    },
    set_device_grant: (database, device, grant, until, confirm) => {
      const id = checked_unfollowed(database, checked_device(database, device));
      const read = read_grant(String(grant));
      checked_scope(read.domain, read.scope);
      let end: string | undefined;
      if (until !== undefined && until !== null && until !== "") {
        const at = Date.parse(String(until));
        if (!Number.isFinite(at)) throw new Error(`until must be a time such as "2026-12-24T18:00:00Z", not ${JSON.stringify(until)}.`);
        end = new Date(at).toISOString();
      }
      if (confirm !== undefined && typeof confirm !== "boolean") throw new Error("confirm must be true or false.");
      set_holder_grant(database, id, { ...read, ...(end ? { until: end } : {}), ...(confirm ? { confirm: true } : {}) });
      return one(database, id);
    },
    remove_device_grant: (database, device, grant) => {
      const id = checked_unfollowed(database, checked_device(database, device));
      const text = String(grant).trim();
      // The level is not needed to name a grant, so "commands.media" and "commands.media:use" both name it.
      const read = parse_grant(text.includes(":") ? text : `${text}:none`);
      if (!read) throw new Error(`${JSON.stringify(grant)} does not name a grant; write it as domain or domain.scope, such as "data" or "commands.media".`);
      remove_holder_grant(database, id, read.domain, read.scope);
      return one(database, id);
    },
    unlist_device: (database, device) => {
      const id = checked_own(database, checked_device(database, device));
      forget_holder(database, id);
      return one(database, id);
    },
    follow_device: (database, device) => {
      const id = checked_device(database, device);
      follow_device(database, id);
      return one(database, id);
    },
    unfollow_device: (database, device) => {
      const id = checked_device(database, device);
      unfollow_device(database, id);
      return one(database, id);
    },
  };

  const device_param = { name: "device", schema: { type: "string", description: "The other device's id, as list_device_permissions gives it." } };
  const api: ApiSpec<PermissionMethods> = {
    list_device_permissions: {
      description: "Every other device this device knows, with what this device allows it: whether it is listed (one that is not gets nothing), its template (view_only, execute_only, standard or full_access; null when its grants match none) and each grant, written domain.scope:level such as commands.media:use, with its end time and whether someone at this device must accept first. It also gives what that device allows this one, from the list it published, or null until that list names this device. Grants are this device's own and nothing in sync or elsewhere checks them yet.",
      params: [],
    },
    set_device_template: {
      description: "Gives another device exactly a template's grants on this device, replacing the ones it had: view_only (view of data, commands and the device list), execute_only (use of its own rows and its own secrets, as a server that only does work), standard (use of data and commands, view of the device list) or full_access (manage in every domain).",
      params: [device_param, { name: "template", schema: { type: "string", enum: Object.keys(permission_templates) } }],
      destructive: true,
      page_only: true,
    },
    set_device_grant: {
      description: "Sets one grant this device gives another device, replacing the one it had in the same domain and scope. The grant is written domain:level or domain.scope:level, such as data:view or commands.media:use; the domains are data, commands, secrets and devices, the levels none, view, use and manage. A grant naming no scope covers the ordinary scopes only; a sensitive scope needs a grant naming it, or manage.",
      params: [
        device_param,
        { name: "grant", schema: { type: "string", description: "Such as commands.media:use." } },
        { name: "until", schema: { type: "string", description: "An ISO time after which the grant is gone, such as 2026-12-24T18:00:00Z." }, optional: true },
        { name: "confirm", schema: { type: "boolean", description: "Whether this device acts on it only once someone at it accepts." }, optional: true },
      ],
      page_only: true,
    },
    remove_device_grant: {
      description: "Takes one grant away from another device by its domain and scope, such as commands.media or data; the device stays listed.",
      params: [device_param, { name: "grant", schema: { type: "string", description: "domain or domain.scope, such as commands.media." } }],
      destructive: true,
      page_only: true,
    },
    unlist_device: {
      description: "Takes another device off this device's list with every grant it had, so it is allowed nothing here until it is given a template or a grant again. A device this one follows is then no longer followed.",
      params: [device_param],
      destructive: true,
      page_only: true,
    },
    follow_device: {
      description: "Follows another device: it gets full_access here, and this device's list is kept the same as that device's own, which it asks that device for over sync. Each device that device lists gets here what it gives there, and an entry it changes or removes changes or goes here too; entries taken from it can be changed only there. Refused for a device that follows this one.",
      params: [device_param],
      destructive: true,
      page_only: true,
    },
    unfollow_device: {
      description: "Stops following another device. The entries taken from it stay as they are, now this device's own.",
      params: [device_param],
      page_only: true,
    },
  };

  return { id: permission_owner, migrations: permission_migrations, tables: permission_tables, methods: { ...methods } as unknown as Record<string, StoreMethod>, api: api as unknown as ApiSpec<Record<string, StoreMethod>>, catalogue: false };
}
