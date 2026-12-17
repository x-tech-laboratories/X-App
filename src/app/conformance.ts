// Checks an app's define_app against the parts of the Application Standard its description shows: settings that hold
// another service's key are marked secret and stay out of an export, every call says what it does, the item links are
// x-<app>:// and the sync port is in range; and, on a store filled by the app's seed, calls named as reads change nothing.
// An app runs them from tests/conformance.test.ts, as x-app-new writes it, and expects no findings.

// ── Imports ──────────────────────────────────────────────────────────────────

import { DatabaseSync } from "node:sqlite";

import type { JsonSchema } from "../api_spec.ts";
import type { App } from "./define.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface ConformanceFinding {
  // The rule's id in X-App's conformance plan, such as "security/secret-settings".
  rule: string;
  message: string;
}

// ── Checks ───────────────────────────────────────────────────────────────────

// A setting whose last part names a key, token, password or other credential.
const secret_name = /(?:^|[._-])(?:password|passphrase|token|secret|credentials?|api[_-]?key|private[_-]?key|access[_-]?key)s?$/i;

// Settings named like a credential, or drawn as a secret field, that are not marked secret.
export function unmarked_secret_settings(app: App): ConformanceFinding[] {
  return Object.entries(app.settings_store.specs)
    .filter(([key, spec]) => !spec.secret && (secret_name.test(key) || spec.show?.control.kind === "secret"))
    .map(([key]) => ({ rule: "security/secret-settings", message: `the setting ${key} looks like a credential but is not marked secret: true, so exports and API answers would carry it` }));
}

// Each secret setting set to a value of its own, then the settings file exported as any program gets it: none may show.
export function secrets_in_export(app: App): ConformanceFinding[] {
  const secret_keys = Object.entries(app.settings_store.specs).filter(([, spec]) => spec.secret).map(([key]) => key);
  if (!secret_keys.length) return [];
  const database = new DatabaseSync(":memory:");
  try {
    app.open_store(database);
    const planted = new Map(secret_keys.map((key, index) => [key, `planted-secret-${index}-${key}`]));
    for (const [key, value] of planted) app.settings_store.methods.set_setting(database, key, value);
    const exported = JSON.stringify(app.settings_store.methods.export_settings(database));
    const shown = JSON.stringify(app.settings_store.methods.get_settings(database));
    return [...planted]
      .filter(([, value]) => exported.includes(value) || shown.includes(value))
      .map(([key]) => ({ rule: "security/export-leaves-out-secrets", message: `the secret setting ${key} shows in the settings export or in get_settings` }));
  } finally {
    database.close();
  }
}

// Calls whose spec says nothing of what they do.
export function undescribed_calls(app: App): ConformanceFinding[] {
  return Object.entries(app.api_spec as Record<string, { description?: string }>)
    .filter(([, spec]) => !spec.description?.trim())
    .map(([method]) => ({ rule: "api/spec-described", message: `the call ${method} has no description in its api_spec` }));
}

// The link scheme, where the app has one, and the sync port.
export function identity_findings(app: App): ConformanceFinding[] {
  const findings: ConformanceFinding[] = [];
  const scheme = (app as { link_scheme?: string }).link_scheme;
  if (scheme !== undefined && scheme !== app.id) findings.push({ rule: "items/link-scheme", message: `the link scheme is ${scheme}, where the standard has ${app.id}:// for item links` });
  const peer = app.ports.peer;
  if (peer < 10000 || peer > 32767) findings.push({ rule: "sync/peer-port", message: `the sync port ${peer} is outside 10000 to 32767` });
  return findings;
}

// Every finding for an app, in the order of the checks above.
export function conformance_findings(app: App): ConformanceFinding[] {
  return [...unmarked_secret_settings(app), ...secrets_in_export(app), ...undescribed_calls(app), ...identity_findings(app)];
}

// ── Seeded runs ──────────────────────────────────────────────────────────────

export interface SeededOptions {
  // Fills the store first through the app's calls, as its seed script does; an empty store when left out.
  seed?: (calls: ReturnType<App["bind_methods"]>, database: DatabaseSync) => void | Promise<void>;
}

// Every row of every table, in a stable order, so the store at two moments compares as text.
export function store_contents(database: DatabaseSync): string {
  const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
  return JSON.stringify(tables.map(({ name }) => [name, database.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}" ORDER BY 1`).all()]));
}

// A value a schema takes, plain where small is true and ordinary otherwise: its const, enum, default or example first.
export function sample_value(schema: JsonSchema, small: boolean): unknown {
  if ("const" in schema) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[small ? 0 : schema.enum.length - 1];
  if ("default" in schema) return schema.default;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  const options = (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined;
  if (Array.isArray(options) && options.length) return sample_value(options[0]!, small);
  const type = Array.isArray(schema.type) ? schema.type.find((each) => each !== "null") : schema.type;
  if (type === "string") return small ? "" : "sample";
  if (type === "integer" || type === "number") return small ? 0 : 1;
  if (type === "boolean") return !small;
  if (type === "array") return small || !schema.items ? [] : [sample_value(schema.items as JsonSchema, small)];
  if (type === "object") {
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
    const required = new Set((schema.required ?? []) as string[]);
    return Object.fromEntries(Object.entries(properties).filter(([name]) => !small || required.has(name)).map(([name, each]) => [name, sample_value(each, small)]));
  }
  return null;
}

// Each call named as a read, made on the seeded store with small and ordinary arguments from its spec: none may change a row.
export async function read_only_findings(app: App, options: SeededOptions = {}): Promise<ConformanceFinding[]> {
  const database = new DatabaseSync(":memory:");
  try {
    app.open_store(database);
    const calls = app.bind_methods(() => database, () => undefined);
    await options.seed?.(calls, database);
    const findings: ConformanceFinding[] = [];
    for (const method of app.method_names.filter((name) => app.is_read_only(name))) {
      const params = (app.api_spec[method]?.params ?? []).filter((param) => !param.optional);
      for (const small of [true, false]) {
        const before = store_contents(database);
        try {
          await (calls as Record<string, (...args: unknown[]) => unknown>)[method]!(...params.map((param) => sample_value(param.schema, small)));
        } catch {
          // A read refused these arguments, which is no change.
        }
        if (store_contents(database) !== before) {
          findings.push({ rule: "data/read-only-naming", message: `the call ${method} is named as a read but changed the store; rename it, or make it only read` });
          break;
        }
      }
    }
    return findings;
  } finally {
    database.close();
  }
}
