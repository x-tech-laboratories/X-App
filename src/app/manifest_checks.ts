// Every check X-App has of an app that is one manifest, in one call: its description against the Application Standard,
// its read calls and item calls on a store its seed filled, the tables its migrations make against its records, and
// app.json. `x-app test` runs it beside the app's own tests and expects no findings.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { read_migrations } from "../drizzle_migrations.ts";
import { app_version, are_facts_current, facts_file, migrations_folder } from "./build.ts";
import { conformance_findings, item_findings, read_only_findings, type ConformanceFinding } from "./conformance.ts";
import type { Manifest } from "./manifest.ts";
import { build_app, call_tools } from "./manifest_app.ts";

// ── Checks ───────────────────────────────────────────────────────────────────

// Pages and widgets that show what the app has not, which build_app and the page would refuse once they run.
function page_findings(manifest: Manifest): ConformanceFinding[] {
  const shown = new Set(["history", ...Object.keys(manifest.entities ?? {}), ...Object.keys(manifest.web?.views ?? {})]);
  const unlisted = (shows: string | undefined): boolean => manifest.entities?.[shows ?? ""]?.calls?.includes("list") === false && !Object.hasOwn(manifest.web?.views ?? {}, shows ?? "");
  const pages = Object.entries(manifest.pages);
  return [
    ...pages.filter(([, page]) => !shown.has(page.shows)).map(([id, page]) => `the page ${id} shows ${page.shows}, which is none of the app's entities or views`),
    ...pages.filter(([, page]) => page.active_as !== undefined && !Object.hasOwn(manifest.pages, page.active_as)).map(([id, page]) => `the page ${id} is active_as ${page.active_as}, which is none of the app's pages`),
    ...[...pages, ...Object.entries(manifest.widgets ?? {})].filter(([, { shows }]) => unlisted(shows)).map(([id, { shows }]) => `${id} shows ${shows}, whose calls leave out list`),
  ].map((message) => ({ rule: "shared/define-app", message }));
}

export async function manifest_findings(manifest: Manifest, app_folder = process.cwd()): Promise<ConformanceFinding[]> {
  const folder = join(app_folder, migrations_folder);
  const app = build_app(manifest, { version: app_version(app_folder), migrations: existsSync(folder) ? read_migrations(folder) : [] });
  const findings = page_findings(manifest);
  if (!are_facts_current(app_folder, manifest)) findings.push({ rule: "layout/files", message: `${facts_file} does not say what the manifest does; run npx x-app facts` });

  const database = new DatabaseSync(":memory:");
  try {
    app.open_store(database);
    for (const problem of app.schema_problems(database)) findings.push({ rule: "shared/entity-owns-table", message: `${problem}; run npm run db:generate` });
  } finally {
    database.close();
  }
  if (findings.length > 0) return findings;

  const fill = manifest.dev?.seed;
  const options = fill ? { seed: (calls: unknown, seeded: DatabaseSync) => fill({ commands: call_tools(manifest, calls as Parameters<typeof call_tools>[1]).commands, database: seeded }) } : {};
  return [...conformance_findings(app), ...(await read_only_findings(app, options as never)), ...(await item_findings(app, options as never))];
}
