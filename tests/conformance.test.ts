import { describe, expect, it } from "vitest";

import { DatabaseSync } from "node:sqlite";

import { define_app } from "../src/app/define.ts";
import { conformance_findings, read_only_findings, sample_value, store_contents, identity_findings, secrets_in_export, undescribed_calls, unmarked_secret_settings } from "../src/app/conformance.ts";
import { shown } from "../src/settings.ts";
import { sample_app, sample_app_options, sample_app_with_tables } from "./app/sample_app.ts";

describe("conformance", () => {
  it("finds nothing in an app that meets the checks", () => {
    expect(conformance_findings(sample_app)).toEqual([]);
    expect(conformance_findings(sample_app_with_tables)).toEqual([]);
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
});
