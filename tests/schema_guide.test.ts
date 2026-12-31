// docs/guides/schema.md against the manifest's own types: every key has a row, every row is a key, and its example runs.

import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { parseAst } from "vite";
import { describe, expect, it } from "vitest";

import { build_app, call_tools } from "../src/app/manifest_app.ts";
import { conformance_findings } from "../src/app/conformance.ts";
import { entity_tables } from "../src/app/entity_tables.ts";
import chores from "./examples/chores.tsx";

const guide = readFileSync("docs/guides/schema.md", "utf8");

// ── The guide's tables ───────────────────────────────────────────────────────

// The keys in the first column of every table under the headings named, down to the next heading.
function documented(...headings: string[]): string[] {
  return headings.flatMap((heading) => {
    const start = guide.indexOf(`\n${heading}\n`);
    if (start < 0) throw new Error(`The guide has no heading ${heading}`);
    const section = guide.slice(start + heading.length + 2).split(/\n#+ /)[0]!;
    return section.split("\n").filter((line) => line.startsWith("| `")).flatMap((line) => [...line.split(" | ")[0]!.matchAll(/`([a-z_]+)`/g)].map((match) => match[1]!));
  });
}

// ── The types ────────────────────────────────────────────────────────────────

interface Node {
  type: string;
  [key: string]: unknown;
}

const declared = new Map(["src/app/manifest.ts", "src/entity.ts", "src/app/define.ts", "src/app/web/settings_page.tsx"].map((file) => [file, (parseAst(readFileSync(file, "utf8"), { lang: file.endsWith("x") ? "tsx" : "ts" }) as unknown as { body: Node[] }).body.map((each) => (each.declaration as Node | null) ?? each)]));

function find(file: string, name: string): Node {
  const found = declared.get(file)!.find((each) => (each.id as { name?: string } | null)?.name === name);
  if (!found) throw new Error(`${file} declares no ${name}`);
  return found;
}

const members = (node: Node): string[] => (node.members as Node[]).map((each) => (each.key as { name: string }).name);
const keys_of = (name: string, file = "src/app/manifest.ts"): string[] => members((find(file, name).body as { body: Node[] }).body ? { type: "", members: (find(file, name).body as { body: Node[] }).body } : find(file, name));
// The strings a type is written with, such as the keys a Pick or an Omit names.
const named = (node: unknown): string[] => (typeof node !== "object" || node === null ? [] : (node as Node).type === "Literal" ? [String((node as Node).value)] : Object.values(node).flatMap(named));

const without = (keys: string[], ...gone: string[]): string[] => keys.filter((key) => !gone.includes(key));
const sorted = (keys: string[]): string[] => [...new Set(keys)].toSorted();

const cases: [string, string[], string[]][] = [
  ["identity", ["## Who the app is"], keys_of("AppIdentity")],
  ["entities", ["## Entities"], keys_of("EntitySpec")],
  ["fields", ["### Fields"], [...keys_of("EntityField", "src/entity.ts"), ...keys_of("ManifestField")]],
  ["field types", ["### Field types"], named(find("src/entity.ts", "FieldType"))],
  ["commands", ["## Commands"], keys_of("CommandSpecOf")],
  ["pages", ["## Pages"], keys_of("PageSpec")],
  ["page parts", ["### More of a page"], named(find("src/app/manifest.ts", "PageParts"))],
  ["security and development", ["## Security and development"], ["security", "dev"]],
  ["the daemon and the server", ["## The daemon and the server"], [...keys_of("HostPart"), ...keys_of("ScheduleSpec"), ...keys_of("ServiceHooks"), ...keys_of("DaemonTools")]],
  ["the page", ["## The page"], [...keys_of("WebPart"), ...without(keys_of("AppPages", "src/app/web/settings_page.tsx"), "app", "pages", "phone_services", "phone_notifications")]],
  ["packages", ["## The desktop, Android and packages"], [...keys_of("AndroidPart"), ...keys_of("PackagePart"), ...named(((find("src/app/manifest.ts", "ManifestParts").body as { body: Node[] }).body.find((each) => (each.key as { name: string }).name === "desktop") as Node).typeAnnotation)]],
  ["other options", ["## Other options"], without(keys_of("AppOptions", "src/app/define.ts"), ...keys_of("AppIdentity"), ...named(find("src/app/manifest.ts", "KeptOptions")))],
];

describe("the schema guide", () => {
  it.each(cases)("lists every key of %s and no other", (_name, headings, keys) => {
    expect(sorted(documented(...headings))).toEqual(sorted(keys));
  });

  it("covers every part of the manifest", () => {
    for (const part of without(keys_of("ManifestParts"), "dev", "security")) expect(guide, part).toContain(`\`${part}\``);
  });
});

// ── The example ──────────────────────────────────────────────────────────────

describe("the guide's example", () => {
  it("is the app this test runs", () => {
    const shown = /```tsx\n([\s\S]*?)```/.exec(guide)![1]!;
    const run = readFileSync("tests/examples/chores.tsx", "utf8");
    const body = (code: string): string => code.slice(code.indexOf("export default"));
    expect(body(run)).toBe(body(shown));
  });

  it("makes a working app, whose tables drizzle-kit writes from its records", () => {
    const statements = ["rooms", "chores", "steps"].map((table) => ({
      rooms: "CREATE TABLE rooms (id text PRIMARY KEY NOT NULL, name text NOT NULL)",
      chores: "CREATE TABLE chores (id text PRIMARY KEY NOT NULL, title text NOT NULL, room_id text, effort text DEFAULT 'small' NOT NULL, due text, done integer DEFAULT 0 NOT NULL, notes text DEFAULT '' NOT NULL)",
      steps: "CREATE TABLE steps (id text PRIMARY KEY NOT NULL, chore_id text NOT NULL REFERENCES chores(id) ON DELETE CASCADE, text text NOT NULL)",
    })[table]!);
    expect(Object.keys(entity_tables(chores))).toEqual(["rooms", "chores", "steps"]);
    const app = build_app(chores, { version: "1.0.0", migrations: [{ name: "1", statements }] });
    const database = new DatabaseSync(":memory:");
    app.open_store(database);
    expect(app.schema_problems(database)).toEqual([]);
    expect(conformance_findings(app)).toEqual([]);
    const calls = app.bind_methods(() => database, () => undefined) as unknown as Record<string, (...args: unknown[]) => unknown>;
    chores.dev!.seed!({ commands: call_tools(chores, calls).commands, database });
    const [chore] = calls.list_chores!() as { id: string }[];
    calls.finish_chore!(chore!.id);
    expect(calls.list_chores!()).toEqual([expect.objectContaining({ title: "Water the plants", done: 1, effort: "small" })]);
  });
});
