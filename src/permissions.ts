// What a device allows the other devices of its mesh and the tokens made on it, as docs/permissions.md sets it out:
// grants of a level in a domain, for an optional scope, until an optional end time. Pure: the types, the level ladder,
// the written form such as "commands.media:use", the four templates, and the one check every device makes.

// ── Domains and levels ───────────────────────────────────────────────────────

// The four kinds of thing a grant is about, the same in every app.
export const permission_domains = ["data", "commands", "secrets", "devices"] as const;
export type PermissionDomain = (typeof permission_domains)[number];

// The ladder, lowest first; each level includes the ones before it.
export const permission_levels = ["none", "view", "use", "manage"] as const;
export type PermissionLevel = (typeof permission_levels)[number];

export function is_permission_domain(value: unknown): value is PermissionDomain {
  return typeof value === "string" && (permission_domains as readonly string[]).includes(value);
}

export function is_permission_level(value: unknown): value is PermissionLevel {
  return typeof value === "string" && (permission_levels as readonly string[]).includes(value);
}

// Where a level stands on the ladder, none being 0.
export function level_rank(level: PermissionLevel): number {
  return permission_levels.indexOf(level);
}

// Whether holding one level gives another, such as use giving view.
export function level_includes(held: PermissionLevel, wanted: PermissionLevel): boolean {
  return level_rank(held) >= level_rank(wanted);
}

// ── Scopes ───────────────────────────────────────────────────────────────────

// A named part of a domain; wait, on a command scope, is how long a request waits for an offline device, such as "10m".
export interface PermissionScope {
  sensitive?: boolean;
  label?: string;
  wait?: string;
}

// An app's scopes by domain and id, as define_app's permission_scopes takes them.
export type PermissionScopes = { readonly [Domain in PermissionDomain]?: Readonly<Record<string, PermissionScope>> };

// X-App's own scopes: a device's own rows and secrets, the synced settings and their secrets, which are sensitive, and ping.
export const base_permission_scopes = {
  data: {
    own: { label: "Its own rows" },
    settings: { sensitive: true, label: "Settings" },
  },
  secrets: {
    own: { label: "Its own secrets" },
    settings: { sensitive: true, label: "The app's keys and passwords in Settings" },
  },
  commands: {
    ping: { label: "Check that it answers", wait: "15s" },
  },
} as const satisfies PermissionScopes;

// A scope id is lower case letters, digits and underscores, starting with a letter, so the written form stays plain.
export function is_scope_id(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9_]*$/.test(value);
}

// Whether a scope is sensitive; a scope the app did not declare counts as sensitive, so a mistake refuses.
export function is_sensitive_scope(scopes: PermissionScopes, domain: PermissionDomain, scope: string): boolean {
  const declared = scopes[domain];
  if (!declared || !Object.hasOwn(declared, scope)) return true;
  return declared[scope]!.sensitive === true;
}

// ── Grants ───────────────────────────────────────────────────────────────────

// An entry without its holder; until is an ISO end time, and confirm waits for someone at this device to accept.
export interface Grant {
  domain: PermissionDomain;
  level: PermissionLevel;
  scope?: string;
  until?: string;
  confirm?: boolean;
}

// What a grant is given to: another device by its id, or a token made on this device.
export type HolderKind = "device" | "token";

// One entry of a device's list.
export interface PermissionEntry extends Grant {
  holder: string;
}

// The written form, "domain.scope:level" or "domain:level", such as "commands.media:use"; null when it is not one.
export function parse_grant(text: string): Grant | null {
  const match = /^([a-z]+)(?:\.([a-z][a-z0-9_]*))?:([a-z]+)$/.exec(text.trim());
  if (!match) return null;
  const [, domain, scope, level] = match;
  if (!is_permission_domain(domain) || !is_permission_level(level)) return null;
  return scope ? { domain, scope, level } : { domain, level };
}

// The same, throwing in plain words when the text is not a grant.
export function read_grant(text: string): Grant {
  const grant = parse_grant(text);
  if (!grant) throw new Error(`${JSON.stringify(text)} is not a grant; write it as domain:level or domain.scope:level, such as "data:view" or "commands.media:use", with a domain of ${permission_domains.join(", ")} and a level of ${permission_levels.join(", ")}.`);
  return grant;
}

// A grant in its written form; until and confirm are not part of it.
export function format_grant(grant: Grant): string {
  return `${grant.domain}${grant.scope ? `.${grant.scope}` : ""}:${grant.level}`;
}

// Whether the grant is still in force at the time given; one whose end time cannot be read is not.
export function grant_in_force(grant: Grant, at: number): boolean {
  if (grant.until === undefined) return true;
  const end = Date.parse(grant.until);
  return Number.isFinite(end) && at < end;
}

// ── Templates ────────────────────────────────────────────────────────────────

// A named set of grants: what this device allows one other device. The page's words for them are its own.
export const permission_templates = {
  view_only: { grants: ["data:view", "commands:view", "devices:view"] },
  execute_only: { grants: ["data.own:use", "secrets.own:use"] },
  standard: { grants: ["data:use", "commands:use", "devices:view"] },
  full_access: { grants: ["data:manage", "commands:manage", "secrets:manage", "devices:manage"] },
} as const satisfies Record<string, { grants: readonly string[] }>;

export type PermissionTemplate = keyof typeof permission_templates;

// The template a newly linked device gets unless the device linking says otherwise.
export const default_link_template: PermissionTemplate = "standard";

export function is_permission_template(value: unknown): value is PermissionTemplate {
  return typeof value === "string" && Object.hasOwn(permission_templates, value);
}

// The ids 0.224.9 stored and published, by the template each now is, for reading what an older device wrote.
export const former_template_ids: Readonly<Record<string, PermissionTemplate>> = { trusted: "full_access", portable: "standard", managed: "execute_only", read_only: "view_only" };

// A template id as stored or published, a former one taken as its new name; null for anything else.
export function template_named(value: unknown): PermissionTemplate | null {
  if (is_permission_template(value)) return value;
  return typeof value === "string" && Object.hasOwn(former_template_ids, value) ? former_template_ids[value]! : null;
}

// A template's grants, as entries for nobody yet.
export function template_grants(template: PermissionTemplate): Grant[] {
  return permission_templates[template].grants.map((text) => read_grant(text));
}

// The template whose grants are exactly these, with no end time and no confirm, or null for a custom set.
export function template_of(grants: readonly Grant[]): PermissionTemplate | null {
  if (grants.some((grant) => grant.until !== undefined || grant.confirm === true)) return null;
  const written = grants.filter((grant) => grant.level !== "none").map(format_grant).sort();
  for (const [name, template] of Object.entries(permission_templates)) {
    const wanted = [...template.grants].sort();
    if (wanted.length === written.length && wanted.every((text, index) => text === written[index])) return name as PermissionTemplate;
  }
  return null;
}

// ── Listing ──────────────────────────────────────────────────────────────────

// A grant with its written form, as a listing gives it.
export type WrittenGrant = Grant & { grant: string };

// What this device allows one other device, and what that device allows this one, as list_device_permissions gives it.
export interface DevicePermissions {
  device: string;
  // Whether this device lists it at all; one it does not list gets nothing.
  listed: boolean;
  // Its template, or null when its grants match none.
  template: PermissionTemplate | null;
  grants: WrittenGrant[];
  // From that device's published list; null until its list names this device.
  allows_this_device: { template: PermissionTemplate | null; grants: WrittenGrant[] } | null;
  // Whether this device follows it, taking from it which devices to add and remove.
  followed: boolean;
  // The followed devices that introduced this entry, by id; empty for one linked here, absent from a daemon on an earlier release.
  introduced_by?: string[];
  /** @deprecated The same as introduced_by: an entry is introduced by a followed device and changed here, no longer set by it. */
  set_by: string[];
}

// ── The check ────────────────────────────────────────────────────────────────

// May this holder have this level in this domain, for this scope or, with none named, its ordinary part, at this time.
export interface PermissionAsk {
  holder: string;
  domain: PermissionDomain;
  level: PermissionLevel;
  scope?: string;
  at: number;
}

// allowed, or allowed once someone at this device accepts (a grant with confirm), or refused.
export type PermissionAnswer = "allowed" | "confirm" | "refused";

// A grant naming a scope reaches it alone; one naming none reaches the ordinary scopes, and sensitive ones as Manage.
function reaches(grant: Grant, ask: PermissionAsk, scopes: PermissionScopes): boolean {
  if (grant.scope !== undefined) return grant.scope === ask.scope;
  if (ask.scope === undefined) return true;
  return grant.level === "manage" || !is_sensitive_scope(scopes, ask.domain, ask.scope);
}

// The answer a device's own list gives. Nothing is allowed without a grant; None is never refused.
export function check_permission(list: readonly PermissionEntry[], ask: PermissionAsk, scopes: PermissionScopes): PermissionAnswer {
  if (ask.level === "none") return "allowed";
  const covering = list.filter((entry) => entry.holder === ask.holder && entry.domain === ask.domain && grant_in_force(entry, ask.at) && reaches(entry, ask, scopes) && level_includes(entry.level, ask.level));
  if (covering.some((entry) => entry.confirm !== true)) return "allowed";
  return covering.length > 0 ? "confirm" : "refused";
}

// Whether the list allows it with no one at this device asked.
export function allows(list: readonly PermissionEntry[], ask: PermissionAsk, scopes: PermissionScopes): boolean {
  return check_permission(list, ask, scopes) === "allowed";
}
