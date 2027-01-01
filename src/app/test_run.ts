// The tests of an app that is one manifest, as `x-app test` runs them: the app's own in tests/ and X-App's conformance
// checks, on X-App's preset or the app's own config/vitest.config.ts.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Plugin } from "vite";

import { vitest_config } from "../config/vitest.ts";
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

// ── Running ──────────────────────────────────────────────────────────────────

// Where an app keeps a vitest config of its own, as the standard lays it out, then where older apps keep it.
const vitest_config_paths = ["config/vitest.config.ts", "vitest.config.ts"];

export async function run_tests(app_folder: string, args: readonly string[]): Promise<void> {
  const { parseCLI, startVitest } = await import("vitest/node");
  const { configDefaults, mergeConfig } = await import("vitest/config");
  const { filter, options } = parseCLI(["vitest", "run", ...args]);
  const own_config = vitest_config_paths.find((path) => existsSync(join(app_folder, path)));
  const conformance = write_conformance_test(app_folder);
  const plugins = conformance ? [with_test(conformance, configDefaults.include)] : [];
  const vitest = await startVitest("test", filter, { ...options, root: app_folder, config: own_config ?? false }, own_config ? { plugins } : mergeConfig(vitest_config(), { plugins }));
  if (!vitest.shouldKeepServer()) await vitest.exit();
}
