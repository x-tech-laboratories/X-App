import { describe, expect, it } from "vitest";

import { define_app } from "../src/app/define.ts";
import { conformance_findings, identity_findings, secrets_in_export, undescribed_calls, unmarked_secret_settings } from "../src/app/conformance.ts";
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
});
