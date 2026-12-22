import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { list_modules, read_module, read_reference, reference_pages, undocumented_exports, write_reference } from "../src/site/reference.ts";

let folder = "";

function write(path: string, text: string): void {
  mkdirSync(join(folder, path, ".."), { recursive: true });
  writeFileSync(join(folder, path), text);
}

afterEach(() => rmSync(folder, { recursive: true, force: true }));

const durations = `// Durations written as text, such as "1h 30m", read and written back.

import { round } from "./numbers.ts";

// ── Reading ──────────────────────────────────────────────────────────────────

// How long a duration is, in seconds.
export function parse_duration(text: string): number {
  return round(Number(text));
}

export const default_unit = "minutes";

${["// The units a duration may be written in,", "// from the smallest to the largest."].join("\n")}
export type DurationUnit = "seconds" | "minutes" | "hours";

// ── Writing ──────────────────────────────────────────────────────────────────

// How a duration is shown.
export interface DurationFormat {
  // Whether units with nothing in them are left out.
  compact: boolean;
}

export { round } from "./numbers.ts";
export * from "./other.ts";
`;

describe("site reference", () => {
  it("reads a module's comment and each export with its signature and the // lines above it", () => {
    const module = read_module("durations.ts", durations);
    expect(module.summary).toBe("Durations written as text, such as \"1h 30m\", read and written back.");
    expect(module.exports).toEqual([
      { name: "parse_duration", kind: "function", signature: "export function parse_duration(text: string): number", description: "How long a duration is, in seconds.", section: "Reading" },
      { name: "default_unit", kind: "constant", signature: "export const default_unit = \"minutes\"", section: "Reading" },
      { name: "DurationUnit", kind: "type", signature: "export type DurationUnit = \"seconds\" | \"minutes\" | \"hours\";", description: "The units a duration may be written in, from the smallest to the largest.", section: "Reading" },
      { name: "DurationFormat", kind: "interface", signature: "export interface DurationFormat {\n  // Whether units with nothing in them are left out.\n  compact: boolean;\n}", description: "How a duration is shown.", section: "Writing" },
      { name: "round", kind: "re-export", signature: "export { round } from \"./numbers.ts\";", from: "./numbers.ts", section: "Writing" },
      { name: "*", kind: "re-export", signature: "export * from \"./other.ts\";", from: "./other.ts", section: "Writing" },
    ]);
  });

  it("takes a comment on the first export as that export's, not the module's", () => {
    const module = read_module("one.ts", "// The answer.\nexport const answer = 42;\n");
    expect(module.summary).toBeUndefined();
    expect(module.exports[0]).toMatchObject({ name: "answer", description: "The answer." });
  });

  it("shows a class by its reachable members, a long value by its start, overloads as one, and a local export by its declaration", () => {
    const module = read_module("store.ts", [
      "export class Store<T> extends Base {",
      "  private secret = 1;",
      "  #hidden = 2;",
      "  size: number = 0;",
      "  constructor(name: string) { super(); }",
      "  get(id: string): T | undefined { return undefined; }",
      "}",
      "export const options = define_options({",
      "  a: 1,",
      "});",
      "export const add = (a: number, b: number): number => a + b;",
      "export function pick(a: string): string;",
      "export function pick(a: number): number;",
      "export function pick(a: unknown) { return a; }",
      "// Kept for the old name.",
      "const legacy = 1;",
      "export { legacy as old_name };",
    ].join("\n"));
    expect(module.exports.map((entry) => [entry.name, entry.kind, entry.signature, entry.description])).toEqual([
      ["Store", "class", "export class Store<T> extends Base {\n  size: number;\n  constructor(name: string);\n  get(id: string): T | undefined;\n}", undefined],
      ["options", "constant", "export const options = define_options(…)", undefined],
      ["add", "constant", "export const add = (a: number, b: number): number => …", undefined],
      ["pick", "function", "export function pick(a: string): string;\nexport function pick(a: number): number;\nexport function pick(a: unknown)", undefined],
      ["old_name", "constant", "const legacy = 1", "Kept for the old name."],
    ]);
  });

  it("lists the modules of a folder, leaving out tests, declarations and generated JavaScript", () => {
    folder = mkdtempSync(join(tmpdir(), "x-reference-"));
    write("durations.ts", durations);
    write("durations.test.ts", "export {};\n");
    write("entity.d.ts", "export declare const x: number;\n");
    write("entity.js", "export const x = 1;\n");
    write("web/view.tsx", "// A view.\n\nexport function View() { return <div />; }\n");
    write("node_modules/pkg/index.ts", "export {};\n");
    expect(list_modules(folder)).toEqual(["durations.ts", "web/view.tsx"]);
    expect(read_reference(folder).map((module) => [module.path, module.exports.map((entry) => entry.name)])).toEqual([
      ["durations", ["parse_duration", "default_unit", "DurationUnit", "DurationFormat", "round", "*"]],
      ["web/view", ["View"]],
    ]);
  });

  it("names the exports with no comment, re-exports left out", () => {
    expect(undocumented_exports([read_module("durations.ts", durations)])).toEqual([{ module: "durations.ts", name: "default_unit", kind: "constant" }]);
  });

  it("writes a page per module titled by its import path and an index per folder linking each with its first sentence", () => {
    const modules = [
      { ...read_module("durations.ts", durations), path: "durations" },
      { path: "numbers", summary: "Numbers. More about them.", exports: [] },
      { path: "web/view", summary: "A view.", exports: [{ name: "View", kind: "function" as const, signature: "export function View()" }] },
      { path: "web/index", exports: [] },
    ];
    const pages = reference_pages({ source: "src", package: "@example/pkg" }, modules);
    expect([...pages.keys()]).toEqual(["index.md", "web/index.md", "durations.md", "numbers.md", "web/view.md", "web/index.module.md"]);

    const page = pages.get("durations.md")!;
    expect(page).toContain("title: \"@example/pkg/durations\"");
    expect(page).toContain("## Reading\n\n### `parse_duration`\n\n```ts\nexport function parse_duration(text: string): number\n```\n\nHow long a duration is, in seconds.");
    expect(page).toContain("Re-exported from [`@example/pkg/numbers`](./numbers.md).");
    expect(page).toContain("### Everything from `./other.ts`");
    expect(pages.get("web/view.md")).toContain("## `View`");

    const index = pages.get("index.md")!;
    expect(index).toContain("| [`web/`](./web/index.md) | 2 |");
    expect(index).toContain("| [`numbers`](./numbers.md) | Numbers. |");
    expect(pages.get("web/index.md")).toContain("| [`view`](./view.md) | A view. |");
  });

  it("writes the pages into a folder and gives the mount that shows them", () => {
    folder = mkdtempSync(join(tmpdir(), "x-reference-"));
    write("src/durations.ts", durations);
    const written = write_reference({ source: "src", base: "/api/", label: "API" }, folder, join(folder, "out"));
    expect(written.pages).toBe(2);
    expect(written.mount).toMatchObject({ at: "api", label: "API", source: { directory: join(folder, "out") }, collapsed: true, required: true });
    expect(readFileSync(join(folder, "out", "durations.md"), "utf8")).toContain("title: \"durations\"");
  });
});
