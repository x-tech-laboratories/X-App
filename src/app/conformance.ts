// Checks an app's define_app against the parts of the Application Standard its description shows: settings that hold
// another service's key are marked secret and stay out of an export, every call says what it does, the item links are
// x-<app>:// and the sync port is in range; and, on a store filled by the app's seed, calls named as reads change nothing
// and the item calls answer in the standard's shape.
// x-app test makes them of an app that is one object; any other runs them from tests/conformance.test.ts and expects no findings.

// ── Imports ──────────────────────────────────────────────────────────────────

import { DatabaseSync } from "node:sqlite";

import type { JsonSchema } from "../api_spec.ts";
import { item_method_names, item_text_formats, item_text_max_bytes, item_text_method_name, parse_item_link, snippet_length } from "../items.ts";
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

// What render_app is given, as far as the checks read it.
export interface CheckedPages {
  pages: readonly { id: string }[];
  plugins?: unknown;
}

// An app with plugins of its own hands render_app their host for Settings, or draws them on a page with the id "plugins".
export function plugins_page_findings(app: Pick<App, "has_own_plugins">, pages?: CheckedPages): ConformanceFinding[] {
  if (!app.has_own_plugins || pages?.plugins || pages?.pages.some((page) => page.id === "plugins")) return [];
  const message = pages
    ? "the app has plugins of its own but no Plugins section in Settings; give render_app their host as plugins: { host }"
    : "the app has plugins of its own; give conformance_findings what render_app is given, so its Plugins section is checked";
  return [{ rule: "plugins/page", message }];
}

// Every finding for an app, in the order of the checks above; an app with plugins of its own gives its pages too.
export function conformance_findings(app: App, pages?: CheckedPages): ConformanceFinding[] {
  return [...unmarked_secret_settings(app), ...secrets_in_export(app), ...undescribed_calls(app), ...identity_findings(app), ...plugins_page_findings(app, pages)];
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

type Calls = Record<string, (...args: unknown[]) => unknown>;

// Runs the check on a store in memory with the app's schema, filled by the seed, and closes it after.
async function on_seeded_store<Result>(app: App, options: SeededOptions, check: (calls: Calls, database: DatabaseSync) => Promise<Result>): Promise<Result> {
  const database = new DatabaseSync(":memory:");
  try {
    app.open_store(database);
    const calls = app.bind_methods(() => database, () => undefined);
    await options.seed?.(calls, database);
    return await check(calls as Calls, database);
  } finally {
    database.close();
  }
}

// Each call named as a read, made on the seeded store with small and ordinary arguments from its spec: none may change a row.
export async function read_only_findings(app: App, options: SeededOptions = {}): Promise<ConformanceFinding[]> {
  // Keep external catalogue lookups offline so read-only checks never hit the network.
  const previous_fetch = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new Error("offline"));
  try {
    return await on_seeded_store(app, options, async (calls, database) => {
      const findings: ConformanceFinding[] = [];
      for (const method of app.method_names.filter((name) => app.is_read_only(name))) {
        const params = (app.api_spec[method]?.params ?? []).filter((param) => !param.optional);
        for (const small of [true, false]) {
          const before = store_contents(database);
          try {
            await calls[method]!(...params.map((param) => sample_value(param.schema, small)));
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
    });
  } finally {
    globalThis.fetch = previous_fetch;
  }
}

// ── Items ────────────────────────────────────────────────────────────────────

const iso_time = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

// What is wrong with one item as a call gave it, by the standard's item shape, each as a short phrase.
export function item_problems(item: unknown, kinds: ReadonlySet<string>, scheme: string): string[] {
  if (!item || typeof item !== "object") return ["is not an object"];
  const { id, kind, title, snippet, link, status, changed_at, detail, is_deleted } = item as Record<string, unknown>;
  const problems: string[] = [];
  if (typeof id !== "string" || id === "") problems.push("has no id");
  if (typeof kind !== "string" || !kinds.has(kind)) problems.push(`has the kind ${String(kind)}, which list_item_kinds does not give`);
  if (typeof changed_at !== "string" || !iso_time.test(changed_at)) problems.push(`has changed_at ${String(changed_at)}, not an ISO time`);
  if (is_deleted === true) return problems;
  if (typeof title !== "string") problems.push("has no title");
  if (typeof snippet !== "string") problems.push("has no snippet");
  else if (Array.from(snippet).length > snippet_length || /\n/.test(snippet)) problems.push(`has a snippet longer than ${snippet_length} characters or of more than one line`);
  const parsed = typeof link === "string" ? parse_item_link(link, scheme) : null;
  if (!parsed || parsed.kind !== kind || parsed.id !== id) problems.push(`has the link ${String(link)}, not ${scheme}://${String(kind)}/<its id>`);
  if (typeof status !== "string") problems.push("has no status");
  if (!detail || typeof detail !== "object" || Object.values(detail).some((value) => typeof value !== "string")) problems.push("has a detail that is not text by name");
  return problems;
}

// What is wrong with one item text as get_item_texts gave it.
export function item_text_problems(text: unknown): string[] {
  if (!text || typeof text !== "object") return ["is not an object"];
  const { id, text: body, format, changed_at, is_truncated } = text as Record<string, unknown>;
  const problems: string[] = [];
  if (typeof id !== "string" || id === "") problems.push("has no id");
  if (typeof body !== "string") problems.push("has no text");
  else if (new TextEncoder().encode(body).length > item_text_max_bytes) problems.push(`is longer than ${item_text_max_bytes} bytes`);
  if (!item_text_formats.includes(format as never)) problems.push(`has the format ${String(format)}, not ${item_text_formats.join(" or ")}`);
  if (typeof changed_at !== "string" || !iso_time.test(changed_at)) problems.push(`has changed_at ${String(changed_at)}, not an ISO time`);
  if (typeof is_truncated !== "boolean") problems.push("does not say whether it was cut");
  return problems;
}

// The item calls exist, get_item_texts too where a kind has text, and their answers on the seeded store have the standard's shape.
export async function item_findings(app: App, options: SeededOptions = {}): Promise<ConformanceFinding[]> {
  const missing = item_method_names.filter((name) => !app.method_names.includes(name));
  if (missing.length) return [{ rule: "items/calls", message: `the app has no ${missing.join(", ")}, which every app answers about the items it holds` }];
  const scheme = (app as { link_scheme?: string }).link_scheme ?? app.id;
  return on_seeded_store(app, options, async (calls) => {
    const findings: ConformanceFinding[] = [];
    const found = (message: string) => findings.push({ rule: "items/calls", message });
    // A call that throws on the seeded store is a finding, and answers nothing.
    const answer = async (call: string, ...args: unknown[]): Promise<unknown[]> => {
      try {
        return (await calls[call]!(...args)) as unknown[];
      } catch (error) {
        found(`${call} failed on the seeded store: ${error instanceof Error ? error.message : String(error)}`);
        return [];
      }
    };
    const kinds = (await answer("list_item_kinds")) as { kind: string; has_text?: boolean }[];
    const kind_names = new Set(kinds.map((each) => each.kind));
    const has_text = kinds.some((each) => each.has_text === true);
    if (has_text && !app.method_names.includes(item_text_method_name)) found("a kind has text but the app has no get_item_texts");
    const changes = await answer("list_item_changes", null, 100);
    const first_title = changes.map((each) => (each as { title?: unknown }).title).find((title): title is string => typeof title === "string" && title.trim() !== "");
    const searched = await answer("search_items", first_title ?? "", 100);
    const ids = changes.filter((each) => (each as { is_deleted?: boolean }).is_deleted !== true).map((each) => (each as { id: string }).id);
    const got = ids.length ? await answer("get_items", ids.slice(0, 100)) : [];
    for (const [call, items] of [["list_item_changes", changes], ["search_items", searched], ["get_items", got]] as const) {
      for (const item of items) {
        const problems = item_problems(item, kind_names, scheme);
        if (problems.length) found(`an item from ${call} (${String((item as { id?: unknown })?.id)}) ${problems.join("; ")}`);
      }
    }
    if (has_text && app.method_names.includes(item_text_method_name) && ids.length) {
      for (const text of await answer(item_text_method_name, ids.slice(0, 100))) {
        const problems = item_text_problems(text);
        if (problems.length) found(`a text from get_item_texts (${String((text as { id?: unknown })?.id)}) ${problems.join("; ")}`);
      }
    }
    return findings;
  });
}
