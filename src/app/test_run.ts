// The tests of an app that is one manifest, as `x-app test` runs them: the app's own in tests/ and X-App's conformance
// checks, on X-App's preset or the app's own config/vitest.config.ts. The coverage floor is `coverage_floor` under the
// "x-app-check" key in package.json, raised there by a whole run with --coverage that beats it.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Plugin } from "vite";
import type { Reporter } from "vitest/node";

import { coverage_measures, read_coverage_floor } from "../change_checks.ts";
import { vitest_config_paths } from "../change_checks_git.ts";
import { coverage_ratchet, vitest_config } from "../config/vitest.ts";
import { manifest_file } from "./build.ts";

// ── The conformance checks ───────────────────────────────────────────────────

const conformance_file = "out/test/conformance.test.js";

// Writes X-App's conformance checks as a test, for an app that has no such test of its own; its path, or null.
export function write_conformance_test(app_folder: string): string | null {
  if (["ts", "tsx"].some((ending) => existsSync(join(app_folder, `tests/conformance.test.${ending}`)))) return null;
  const file = join(app_folder, conformance_file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `// Written by X-App; made afresh by every x-app test.

import { expect, it } from "vitest";

import { manifest_findings } from "@x-tech-laboratories/x-app/app/manifest_checks";

import app from "../../${manifest_file(app_folder)}";

it("follows the Application Standard", async () => {
  expect(await manifest_findings(app)).toEqual([]);
});
`,
  );
  return conformance_file;
}

// Adds a test file to those a config names, or to Vitest's own where it names none.
function with_test(file: string, usual: readonly string[]): Plugin {
  return { name: "x-app-conformance-test", config: (config) => ({ test: { include: [...(config.test?.include ? [] : usual), file] } }) };
}

// ── The coverage floor ───────────────────────────────────────────────────────

export type Coverage = Readonly<Record<string, number>>;

// package.json with its floor raised to what a run reached, one number following the lowest measure, or null where it stays.
export function raised_floor(package_text: string, reached: Coverage): string | null {
  const manifest = JSON.parse(package_text) as Record<string, unknown> & { "x-app-check"?: Record<string, unknown> };
  const given = manifest["x-app-check"]?.coverage_floor ?? 0;
  const old_floor = read_coverage_floor(package_text) ?? {};
  const of_each = (value: (measure: string) => number) => Object.fromEntries(coverage_measures.map((measure) => [measure, value(measure)]));
  const before = typeof given === "number" ? given : of_each((measure) => old_floor[measure] ?? 0);
  const raised = typeof given === "number" ? coverage_ratchet(Math.min(...coverage_measures.map((measure) => reached[measure] ?? 0)), given) : of_each((measure) => coverage_ratchet(reached[measure] ?? 0, old_floor[measure] ?? 0));
  if (JSON.stringify(raised) === JSON.stringify(before)) return null;
  const indent = /^([ \t]+)"/m.exec(package_text)?.[1] ?? "  ";
  return `${JSON.stringify({ ...manifest, "x-app-check": { ...manifest["x-app-check"], coverage_floor: raised } }, null, indent)}\n`;
}

// Keeps what a run covered, in percent, as Vitest hands it to its reporters, beside the reporters the run has anyway.
function coverage_kept(keep: (coverage: Coverage) => void): Plugin {
  const reporter: Reporter = {
    onCoverage: (coverage) => {
      const summary = (coverage as { getCoverageSummary: () => { data: Record<string, { pct: number | string }> } }).getCoverageSummary().data;
      keep(Object.fromEntries(coverage_measures.map((measure) => [measure, Number(summary[measure]?.pct) || 0])));
    },
  };
  return { name: "x-app-coverage", configureVitest: ({ vitest }) => void vitest.config.reporters.push(reporter) } as Plugin;
}

// Options that leave out some of the tests, or some of the code they cover.
const narrowing_options = ["testNamePattern", "dir", "exclude", "project", "tagsFilter", "shard", "changed", "sinceLastRun", "lastFailed", "mergeReports"];
const narrowing_coverage_options = ["include", "exclude", "changed", "excludeAfterRemap", "ignoreClassMethods"];

// What keeps a run from being a whole one, as it was asked for on the command line.
export function narrowed_by(filter: readonly string[], options: Readonly<Record<string, unknown>>): string[] {
  const coverage = (options.coverage ?? {}) as Record<string, unknown>;
  return [...filter, ...narrowing_options.filter((name) => options[name]).map((name) => `--${name}`), ...narrowing_coverage_options.filter((name) => coverage[name]).map((name) => `--coverage.${name}`)];
}

// ── Running ──────────────────────────────────────────────────────────────────

export async function run_tests(app_folder: string, args: readonly string[]): Promise<void> {
  const { parseCLI, startVitest } = await import("vitest/node");
  const { configDefaults, mergeConfig } = await import("vitest/config");
  const { filter, options } = parseCLI(["vitest", "run", ...args]);
  const narrowed = narrowed_by(filter, options as Record<string, unknown>);
  const own_config = vitest_config_paths.find((path) => existsSync(join(app_folder, path)));
  const package_file = join(app_folder, "package.json");
  const conformance = write_conformance_test(app_folder);

  // ── Setup ──

  let reached: Coverage | null = null;
  const plugins = conformance ? [with_test(conformance, configDefaults.include)] : [];
  const preset = mergeConfig(vitest_config(), {
    plugins: [coverage_kept((coverage) => void (reached = coverage)), ...plugins],
    test: { coverage: { thresholds: { autoUpdate: false, ...read_coverage_floor(readFileSync(package_file, "utf8")) } } },
  });

  // ── The run ──

  const vitest = await startVitest("test", filter, { ...options, root: app_folder, config: own_config ?? false }, own_config ? { plugins } : preset);

  // ── The floor ──

  // Only a whole run says what the tests cover; Vitest itself raises the floor an app's own config holds.
  if (!own_config && reached && narrowed.length > 0) process.stdout.write(`The coverage floor was not raised, since the run was narrowed by ${narrowed.join(", ")}.\n`);
  else if (!own_config && reached && !process.exitCode) {
    const raised = raised_floor(readFileSync(package_file, "utf8"), reached);
    if (raised) {
      writeFileSync(package_file, raised);
      process.stdout.write("Raised coverage_floor in package.json; commit it.\n");
    }
  }
  if (!vitest.shouldKeepServer()) await vitest.exit();
}
