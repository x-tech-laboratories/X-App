// What a token needs to make each of an app's calls, derived from its feature's tables unless its spec names a grant.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { MethodSpec } from "../api_spec.ts";
import { format_grant, read_grant, type Grant, type PermissionDomain, type PermissionScopes } from "../permissions.ts";
import type { SyncedTable } from "../sync_engine.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// A feature as the grants are read from it: its tables and its calls.
export interface GrantedFeature {
  id: string;
  tables: readonly SyncedTable[];
  api: Readonly<Record<string, MethodSpec>>;
}

export interface CallGrantsOptions {
  app: string;
  features: readonly GrantedFeature[];
  // Calls answered by no feature, such as the host tables' and MCP's own tools, by name.
  others?: Readonly<Record<string, MethodSpec>>;
  // The feature whose calls reach every catalogue, whose reading needs View in every scope a table is in.
  every_table_feature?: string;
  scopes: PermissionScopes;
  is_read_only: (method: string) => boolean;
}

// ── Grants ───────────────────────────────────────────────────────────────────

type Part = { domain: PermissionDomain; scope?: string };

// Every domain and scope a table's rows can be in, a column's scopes included; null when they cannot be known.
function scopes_of(table: SyncedTable, every_table: ReadonlyMap<string, SyncedTable>): Part[] | null {
  const item = table.access_of_item ? every_table.get(table.access_of_item.table) : table;
  if (!item || item.access_of_item) return null;
  const domain = item.access?.domain ?? "data";
  const scopes = [item.access?.scope, ...Object.values(item.row_scope?.scopes ?? {})];
  // A call reading a table with a secret column can return its values, so it needs the column's Secrets scope too.
  const secrets = [...new Set(Object.values(table.secret_columns ?? {}))].map((scope): Part => ({ domain: "secrets", scope }));
  return [...scopes.map((scope) => (scope === undefined ? { domain } : { domain, scope })), ...secrets];
}

// The domain and scope of each table, each once, the ordinary part of a domain having no scope; null when one is unknown.
function table_parts(tables: readonly SyncedTable[], every_table: ReadonlyMap<string, SyncedTable>): Part[] | null {
  const seen = new Map<string, Part>();
  for (const table of tables) {
    const parts = scopes_of(table, every_table);
    if (parts === null) return null;
    for (const part of parts) seen.set(`${part.domain}.${part.scope ?? ""}`, part);
  }
  return [...seen.values()];
}

// A spec's own grant, refused at start when it is not a grant or names a scope no one declared.
function declared_grants(app: string, method: string, spec: MethodSpec, scopes: PermissionScopes): Grant[] | null {
  if (spec.grant === undefined) return null;
  const texts = typeof spec.grant === "string" ? [spec.grant] : [...spec.grant];
  return texts.map((text) => {
    let grant: Grant;
    try {
      grant = read_grant(text);
    } catch (error) {
      throw new Error(`${app}'s call ${method} has the grant ${(error as Error).message}`);
    }
    if (grant.scope !== undefined && !Object.hasOwn(scopes[grant.domain] ?? {}, grant.scope)) throw new Error(`${app}'s call ${method} needs ${format_grant(grant)}, a scope no permission_scopes declares.`);
    return grant;
  });
}

// What each call needs, by name; a call no feature names is judged as one keeping no tables.
export function call_grants(options: CallGrantsOptions): (method: string) => Grant[] {
  const needs = new Map<string, Grant[]>();
  const tables = new Map(options.features.flatMap((feature) => feature.tables).map((table) => [table.name, table]));
  const every_table = table_parts([...tables.values()], tables)?.filter((part) => part.domain === "data" || part.domain === "secrets") ?? null;
  const derived = (method: string, parts: readonly Part[] | null): Grant[] => {
    // Scopes that cannot be known are covered only by Manage on Data.
    if (parts === null) return [{ domain: "data", level: "manage" }];
    const read_only = options.is_read_only(method);
    const used = parts.length > 0 ? parts : [{ domain: "data" as const }];
    // A secret is read at Use, the level it is sent at, and written at Manage.
    return used.map((part): Grant => ({ ...part, level: part.domain === "secrets" ? (read_only ? "use" : "manage") : read_only ? "view" : "use" }));
  };
  for (const feature of options.features) {
    const parts = feature.id === options.every_table_feature ? every_table : table_parts(feature.tables, tables);
    for (const [method, spec] of Object.entries(feature.api)) needs.set(method, declared_grants(options.app, method, spec, options.scopes) ?? derived(method, parts));
  }
  for (const [method, spec] of Object.entries(options.others ?? {})) {
    if (!needs.has(method)) needs.set(method, declared_grants(options.app, method, spec, options.scopes) ?? derived(method, []));
  }
  return (method) => needs.get(method) ?? derived(method, []);
}
