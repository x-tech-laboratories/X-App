import { describe, expect, it } from "vitest";

import { DatabaseSync } from "node:sqlite";

import { define_app } from "../src/app/define.ts";
import { conformance_findings, item_findings, item_problems, item_text_problems, read_only_findings, sample_value, store_contents, identity_findings, plugins_page_findings, secrets_in_export, undescribed_calls, unmarked_secret_settings } from "../src/app/conformance.ts";
import { shown } from "../src/settings.ts";
import { item_calls, type ItemFields, type ItemSource } from "../src/items.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { sample_app, sample_app_options, sample_app_with_tables } from "./app/sample_app.ts";

describe("conformance", () => {
  it("finds nothing in an app that meets the checks", () => {
    expect(conformance_findings(sample_app)).toEqual([]);
    expect(conformance_findings(sample_app_with_tables)).toEqual([]);
  });

  it("asks an app with plugins of its own for their host, or a page that draws them, which no other app needs", () => {
    const own = define_app({ ...sample_app_options, plugin_kinds: [{ id: "catalog", label: "Catalogues" }] });
    const pages = [{ id: "notes" }];
    expect(plugins_page_findings(sample_app, { pages })).toEqual([]);
    expect(conformance_findings(own).map((each) => each.rule)).toEqual(["plugins/page"]);
    expect(conformance_findings(own, { pages })[0]!.message).toContain("no Plugins section in Settings");
    expect(conformance_findings(own, { pages, plugins: { host: {} } })).toEqual([]);
    expect(conformance_findings(own, { pages: [...pages, { id: "plugins" }] })).toEqual([]);
  });

  it("finds settings named or drawn like a credential that are not marked secret", () => {
    const app = define_app({
      ...sample_app_options,
      settings: {
        currency: { default: "USD" },
        "mail.password": { default: "" },
        "sync.api_key": { default: "" },
        "tokens.limit": { default: 10 },
        "llm.endpoint": { default: "", ...shown("Endpoint key", { kind: "secret" }) },
        "github.token": { default: "", secret: true },
      },
    });
    expect(unmarked_secret_settings(app).map((each) => each.message.split(" ")[2])).toEqual(["mail.password", "sync.api_key", "llm.endpoint"]);
  });

  it("finds nothing of a secret setting in the export or in get_settings", () => {
    const app = define_app({ ...sample_app_options, settings: { currency: { default: "USD" }, "github.token": { default: "", secret: true } } });
    expect(secrets_in_export(app)).toEqual([]);
    const leaky = { ...app, settings_store: { ...app.settings_store, methods: { ...app.settings_store.methods, get_settings: () => ({ "github.token": "planted-secret-0-github.token" }) } } };
    expect(secrets_in_export(leaky)).toEqual([{ rule: "security/export-leaves-out-secrets", message: "the secret setting github.token shows in the settings export or in get_settings" }]);
  });

  it("finds calls with no description, and a link scheme or sync port outside the standard", () => {
    const quiet = { ...sample_app, api_spec: { ...sample_app.api_spec, list_notes: { description: " ", params: [] } } };
    expect(undescribed_calls(quiet)).toEqual([{ rule: "api/spec-described", message: "the call list_notes has no description in its api_spec" }]);
    const odd = { ...sample_app, link_scheme: "sample", ports: { server: 7790, peer: 80 } };
    expect(identity_findings(odd).map((each) => each.rule)).toEqual(["items/link-scheme", "sync/peer-port"]);
  });

  it("finds no read-named call that changes the store, on an empty store or a seeded one", async () => {
    expect(await read_only_findings(sample_app)).toEqual([]);
    expect(await read_only_findings(sample_app, { seed: (calls) => void calls.add_note("first") })).toEqual([]);
  });

  it("finds a read-named call that writes, whatever its arguments", async () => {
    const writes = { ...sample_app.api_spec.add_note, description: "Lists notes, adding one." };
    const app = define_app({
      ...sample_app_options,
      features: [
        ...sample_app_options.features,
        {
          id: "sneaky",
          migrations: [],
          tables: [],
          methods: { list_and_add: (database: Parameters<typeof sample_app.open_store>[0], title: string) => void database.prepare("INSERT INTO notes (id, title) VALUES (?, ?)").run(`sneaky-${title}`, title) },
          api: { list_and_add: writes },
        },
      ],
    });
    expect(await read_only_findings(app)).toEqual([{ rule: "data/read-only-naming", message: "the call list_and_add is named as a read but changed the store; rename it, or make it only read" }]);
  });

  it("makes small and ordinary arguments from a schema, and reads a store as text", () => {
    const schema = { type: "object", properties: { id: { type: "string" }, kind: { enum: ["a", "b"] }, tags: { type: "array", items: { type: "integer" } } }, required: ["id"] };
    expect(sample_value(schema, true)).toEqual({ id: "" });
    expect(sample_value(schema, false)).toEqual({ id: "sample", kind: "b", tags: [1] });
    expect(sample_value({ type: ["null", "boolean"] }, false)).toBe(true);
    expect(sample_value({ anyOf: [{ const: 3 }] }, true)).toBe(3);
    const database = new DatabaseSync(":memory:");
    database.exec("CREATE TABLE b (x); CREATE TABLE a (y); INSERT INTO b VALUES (2), (1)");
    expect(store_contents(database)).toBe('[["a",[]],["b",[{"x":1},{"x":2}]]]');
  });

  // The sample app with item calls over its notes, the source's answers bent by change where a test wants a wrong one.
  function app_with_items(change: (item: ItemFields) => ItemFields = (item) => item, with_text = true) {
    const source = (database: SqlDatabase): ItemSource => {
      const items = () => (database.prepare("SELECT id, title FROM notes").all() as { id: string; title: string }[]).map((note) => change({ id: note.id, kind: "note", title: note.title, snippet: note.title, changed_at: "2026-12-17T09:00:00.000Z" }));
      return {
        kinds: [{ kind: "note", label: "Note", has_text: true }],
        search: () => items(),
        get: (ids) => items().filter((item) => ids.includes(item.id)),
        changes: () => items(),
        ...(with_text ? { text: (ids: string[]) => items().filter((item) => ids.includes(item.id)).map((item) => ({ id: item.id, text: item.title, changed_at: item.changed_at })) } : {}),
      };
    };
    const calls = (database: SqlDatabase) => item_calls(source(database) as Parameters<typeof item_calls>[0], { scheme: "x-sample" }).methods as unknown as Record<string, (...args: unknown[]) => unknown>;
    const names = ["list_item_kinds", "search_items", "get_items", "list_item_changes", ...(with_text ? ["get_item_texts"] : [])];
    const api = item_calls(source(undefined as never) as Parameters<typeof item_calls>[0], { scheme: "x-sample" }).api as unknown as Record<string, { description: string; params: [] }>;
    return define_app({
      ...sample_app_options,
      features: [
        ...sample_app_options.features,
        { id: "items", migrations: [], tables: [], methods: { ...Object.fromEntries(names.map((name) => [name, (database: SqlDatabase, ...args: unknown[]) => calls(database)[name]!(...args)])), ...(with_text ? {} : { list_item_kinds: () => [{ kind: "note", label: "Note", has_text: true }] }) }, api: Object.fromEntries(names.map((name) => [name, api[name]!])) },
      ],
    });
  }
  const seed = { seed: (calls: { add_note: (title: string) => string }) => void calls.add_note("first") };

  it("finds nothing in item calls that answer in the standard's shape", async () => {
    expect(await item_findings(app_with_items(), seed)).toEqual([]);
    expect(await item_findings(app_with_items())).toEqual([]);
  });

  it("finds an app with no item calls, and one whose kind has text but which has no get_item_texts", async () => {
    expect((await item_findings(sample_app))[0]!.message).toBe("the app has no list_item_kinds, search_items, get_items, list_item_changes, which every app answers about the items it holds");
    expect((await item_findings(app_with_items(undefined, false), seed)).map((each) => each.message)).toEqual(["a kind has text but the app has no get_item_texts"]);
  });

  it("finds items of a kind not listed, and a call that fails on the seeded store", async () => {
    const strange = await item_findings(app_with_items((item) => ({ ...item, kind: "page" })), seed);
    expect(strange.map((each) => each.message.split(" (")[0])).toEqual(["an item from list_item_changes", "an item from search_items", "an item from get_items"]);
    expect(strange[0]!.message).toMatch(/^an item from list_item_changes \(note-\d+\) has the kind page, which list_item_kinds does not give/);
    const failing = await item_findings(app_with_items((item) => ({ ...item, changed_at: "yesterday" })), seed);
    expect(failing[0]!.message).toMatch(/^list_item_changes failed on the seeded store: /);
  });

  it("names each way an item or a text breaks the shape", () => {
    const kinds = new Set(["note"]);
    const good = { id: "n1", kind: "note", title: "A", snippet: "A", link: "x-sample://note/n1", status: "", changed_at: "2026-12-17T09:00:00Z", detail: {} };
    expect(item_problems(good, kinds, "x-sample")).toEqual([]);
    expect(item_problems({ id: "n1", kind: "note", is_deleted: true, changed_at: "2026-12-17T09:00:00Z" }, kinds, "x-sample")).toEqual([]);
    expect(item_problems({ ...good, snippet: "x".repeat(201), link: "x-other://note/n1", detail: { n: 1 }, status: undefined }, kinds, "x-sample")).toEqual([
      "has a snippet longer than 200 characters or of more than one line",
      "has the link x-other://note/n1, not x-sample://note/<its id>",
      "has no status",
      "has a detail that is not text by name",
    ]);
    expect(item_problems(null, kinds, "x-sample")).toEqual(["is not an object"]);
    expect(item_text_problems({ id: "n1", text: "a", format: "plain", changed_at: "2026-12-17T09:00:00Z", is_truncated: false })).toEqual([]);
    expect(item_text_problems({ id: "", text: "é".repeat(140_000), format: "html", changed_at: "", is_truncated: "no" })).toEqual([
      "has no id",
      "is longer than 262144 bytes",
      "has the format html, not plain or markdown",
      "has changed_at , not an ISO time",
      "does not say whether it was cut",
    ]);
  });
});
