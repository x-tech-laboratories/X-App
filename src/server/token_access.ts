// What each token may do on the daemon it was made on: a holder in that daemon's own list, checked on every API and MCP call.

// ── Imports ──────────────────────────────────────────────────────────────────

import { check_permission, format_grant, read_grant, template_grants, template_of, type Grant, type PermissionEntry, type PermissionScopes, type PermissionTemplate, type WrittenGrant } from "../permissions.ts";
import { forget_holder, has_permission_tables, is_listed, read_holder, record_token_refusal, set_token_grants } from "../permission_store.ts";
import type { SqlDatabase } from "../sql.ts";
import type { DeclaredToken } from "./declared_tokens.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// A token as its grants are looked up: its holder, and the old kind it had before grants, for adopting it once.
export interface TokenHolder {
  holder: string;
  read_only: boolean;
  scope: string | null;
}

// What a token may do, as the account page shows it: its template, or null for Custom, and each grant.
export interface TokenAccessView {
  template: PermissionTemplate | null;
  grants: WrittenGrant[];
}

// A change to what a token may do: a template's grants, one grant set, or one removed by domain and scope.
export type TokenAccessChange = { template: PermissionTemplate } | { grant: Grant } | { remove: Pick<Grant, "domain" | "scope"> } | { grants: readonly Grant[] };

export interface TokenAccessOptions {
  // The daemon's own database, which holds its list.
  database: () => SqlDatabase;
  scopes: PermissionScopes;
  // Deprecated token_scopes: the grants an old token kept to a scope is adopted with, beside reading.
  token_scope_grants?: (scope: string) => readonly Grant[] | null;
}

export interface TokenAccess {
  // The token's grants, adopting a token made before grants once with what it could do then.
  grants_of: (token: TokenHolder) => Grant[];
  // Gives a token made in the old form, read_only or a scope, what that form let a token do.
  adopt: (token: TokenHolder) => void;
  // A config token's grants: its own, or for the old form what its scope let it do.
  declared_grants: (token: DeclaredToken) => Grant[];
  // Why the holder may not do what is asked, recorded, or null when it may.
  refusal: (holder: string, grants: readonly Grant[], needs: readonly Grant[], asked: string) => string | null;
  view: (token: TokenHolder) => TokenAccessView;
  change: (token: TokenHolder, change: TokenAccessChange) => TokenAccessView;
  // A revoked token's grants go with it.
  forget: (holder: string) => void;
  // A grant as the account page sends it, such as "data:view", refused in words when it is not one or names no declared scope.
  read: (text: unknown) => Grant;
  // Whether the grants let the holder write the ordinary part of Data, which an app's own routes read as not read-only.
  writes: (grants: readonly Grant[]) => boolean;
}

// The template a token made on the page gets unless another is chosen.
export const default_token_template: PermissionTemplate = "view_only";

// ── Adopting ─────────────────────────────────────────────────────────────────

// What a read-only token could do before grants: read every part of Data, sensitive ones included, and the device list.
export function read_only_grants(scopes: PermissionScopes): Grant[] {
  const sensitive = Object.keys(scopes.data ?? {}).filter((scope) => scope !== "own").map((scope): Grant => ({ domain: "data", scope, level: "view" }));
  return [{ domain: "data", level: "view" }, ...sensitive, { domain: "devices", level: "view" }];
}

// The grants an old token is adopted with: Full access for a full one, reading for a read-only one, and a scope's calls.
export function adopted_grants(token: Pick<TokenHolder, "read_only" | "scope">, options: Pick<TokenAccessOptions, "scopes" | "token_scope_grants">): Grant[] {
  if (!token.read_only && token.scope === null) return template_grants("full_access");
  const scoped = token.scope === null ? [] : (options.token_scope_grants?.(token.scope) ?? []);
  return merged([...read_only_grants(options.scopes), ...scoped]);
}

// A token made with grants whose holder is gone, as after a restore: Full access only if stored full, else View only.
export function restored_grants(token: Pick<TokenHolder, "read_only" | "scope">): Grant[] {
  return !token.read_only && token.scope === null ? template_grants("full_access") : [{ domain: "data", level: "view" }];
}

// Whether the token was made before grants, its holder marked so by the migration that named it.
export function made_before_grants(holder: string): boolean {
  return holder.startsWith("token:old-");
}

// One grant per domain and scope, the higher level kept.
function merged(grants: readonly Grant[]): Grant[] {
  const ranks = ["none", "view", "use", "manage"];
  const kept = new Map<string, Grant>();
  for (const grant of grants) {
    const key = `${grant.domain}.${grant.scope ?? ""}`;
    const held = kept.get(key);
    if (!held || ranks.indexOf(grant.level) > ranks.indexOf(held.level)) kept.set(key, grant);
  }
  return [...kept.values()];
}

// ── Access ───────────────────────────────────────────────────────────────────

const written = (grants: readonly Grant[]): WrittenGrant[] => grants.map((grant) => ({ grant: format_grant(grant), ...grant }));

// The plain reason a call is refused, naming what it lacks.
function refusal_text(needs: readonly Grant[], answer: "confirm" | "refused", asked: string): string {
  if (answer === "confirm") return `${asked} needs someone at this device to confirm it, which a token cannot ask for yet.`;
  return `This token may not do ${asked}: it needs ${needs.map(format_grant).join(" and ")}. Change what the token may do on the account page.`;
}

export function create_token_access(options: TokenAccessOptions): TokenAccess {
  const ready = () => has_permission_tables(options.database());

  function grants_of(token: TokenHolder): Grant[] {
    if (!ready()) return [];
    const database = options.database();
    if (!is_listed(database, token.holder)) set_token_grants(database, token.holder, made_before_grants(token.holder) ? adopted_grants(token, options) : restored_grants(token));
    return read_holder(database, token.holder)?.grants ?? [];
  }

  function view(token: TokenHolder): TokenAccessView {
    const grants = grants_of(token);
    return { template: template_of(grants), grants: written(grants) };
  }

  return {
    grants_of,
    adopt: (token) => {
      if (ready()) set_token_grants(options.database(), token.holder, adopted_grants(token, options));
    },
    declared_grants: (token) => token.grants ?? (token.read_only ? read_only_grants(options.scopes) : template_grants("full_access")),
    refusal: (holder, grants, needs, asked) => {
      const list: PermissionEntry[] = grants.map((grant) => ({ holder, ...grant }));
      const at = Date.now();
      for (const need of needs) {
        const answer = check_permission(list, { holder, domain: need.domain, level: need.level, ...(need.scope === undefined ? {} : { scope: need.scope }), at }, options.scopes);
        if (answer === "allowed") continue;
        const reason = refusal_text(needs, answer, asked);
        if (ready()) record_token_refusal(options.database(), holder, asked, reason);
        return reason;
      }
      return null;
    },
    view,
    change: (token, change) => {
      const now = grants_of(token);
      const key = (grant: Pick<Grant, "domain" | "scope">) => `${grant.domain}.${grant.scope ?? ""}`;
      const next = "template" in change
        ? template_grants(change.template)
        : "grants" in change
          ? merged(change.grants)
          : "grant" in change
            ? [...now.filter((grant) => key(grant) !== key(change.grant)), change.grant]
            : now.filter((grant) => key(grant) !== key(change.remove));
      set_token_grants(options.database(), token.holder, next);
      return view(token);
    },
    forget: (holder) => {
      if (ready()) forget_holder(options.database(), holder);
    },
    read: (text) => {
      const grant = read_grant(String(text));
      if (grant.scope !== undefined && !Object.hasOwn(options.scopes[grant.domain] ?? {}, grant.scope)) throw new Error(`The ${grant.domain} domain has no scope ${grant.scope}.`);
      return grant;
    },
    writes: (grants) => grants.some((grant) => grant.domain === "data" && grant.scope === undefined && (grant.level === "use" || grant.level === "manage")),
  };
}
