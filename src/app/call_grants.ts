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

// The domain and scope of each table, each once, the ordinary part of a domain having no scope.
function table_parts(tables: readonly SyncedTable[]): { domain: PermissionDomain; scope?: string }[] {
  const seen = new Map<string, { domain: PermissionDomain; scope?: string }>();
  for (const table of tables) {
    const domain = table.access?.domain ?? "data";
    const scope = table.access?.scope;
    seen.set(`${domain}.${scope ?? ""}`, scope === undefined ? { domain } : { domain, scope });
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
  const every_table = table_parts(options.features.flatMap((feature) => feature.tables)).filter((part) => part.domain === "data");
  const derived = (method: string, parts: readonly { domain: PermissionDomain; scope?: string }[]): Grant[] => {
    const level = options.is_read_only(method) ? "view" : "use";
    const used = parts.length > 0 ? parts : [{ domain: "data" as const }];
    return used.map((part) => ({ ...part, level }));
  };
  for (const feature of options.features) {
    const parts = feature.id === options.every_table_feature ? every_table : table_parts(feature.tables);
    for (const [method, spec] of Object.entries(feature.api)) needs.set(method, declared_grants(options.app, method, spec, options.scopes) ?? derived(method, parts));
  }
  for (const [method, spec] of Object.entries(options.others ?? {})) {
    if (!needs.has(method)) needs.set(method, declared_grants(options.app, method, spec, options.scopes) ?? derived(method, []));
  }
  return (method) => needs.get(method) ?? derived(method, []);
}
