#!/usr/bin/env node
// The `x-app` command, which builds and runs an app that is one manifest (app/manifest): every target's build, the
// development servers, the tests, the migrations, app.json, the files X-App keeps and the seed. The app's package.json scripts call it by the
// Application Standard's names.

// ── Imports ──────────────────────────────────────────────────────────────────

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { InlineConfig } from "vite";

import { run_files } from "../app_files.ts";
import { bundle_app_daemon, prepare_android, run_capacitor } from "../app_android.ts";
import { manifest_split } from "../config/manifest_split.ts";
import { android_vite_config, web_vite_config, type PageFolders } from "../config/vite.ts";
import { are_facts_current, capacitor_config, entries_folder, facts_file, facts_text, public_folder, read_manifest, server_config_text, shared_text_link, widgets_of_manifest, write_entries, write_server_config } from "./build.ts";
import { names_of_manifest, type Manifest } from "./manifest.ts";
import { run_tests } from "./test_run.ts";

// ── Configs ──────────────────────────────────────────────────────────────────

function with_split(app_folder: string, config: InlineConfig, is_page = false): InlineConfig {
  // Vite would keep its cache in the entries' folder, which every build empties.
  return { ...config, configFile: false, cacheDir: join(app_folder, "node_modules/.vite"), plugins: [...(config.plugins ?? []), manifest_split({ is_page })] };
}

function page_folders(app_folder: string, out: "web" | "android"): PageFolders {
  return { root: join(app_folder, entries_folder, "page"), public_folder: public_folder(app_folder), out_folder: join(app_folder, "out", out) };
}

function web_config(app_folder: string, manifest: Manifest): InlineConfig {
  const config = web_vite_config({ port: manifest.ports.server }, page_folders(app_folder, "web"));
  return with_split(app_folder, { ...config, server: { ...config.server, fs: { allow: [app_folder] } } }, true);
}

// A script Node runs, built from the entries named, with the packages left to node_modules.
function script_config(app_folder: string, out: string, entries: readonly string[]): InlineConfig {
  return with_split(app_folder, {
    root: app_folder,
    build: { ssr: true, target: "node24", outDir: join(app_folder, "out", out), emptyOutDir: true, copyPublicDir: false, rolldownOptions: { input: Object.fromEntries(entries.map((entry) => [entry, join(app_folder, entries_folder, `${entry}.js`)])), output: { entryFileNames: "[name].js" } } },
  });
}

const desktop_config = (app_folder: string) => ({ root: app_folder, configFile: join(app_folder, entries_folder, "electron.vite.config.js") });

// ── Running ──────────────────────────────────────────────────────────────────

const say = (line: string) => void process.stdout.write(`${line}\n`);

// Runs another program in the app's folder and ends with its failure.
function run(app_folder: string, command: string, args: readonly string[]): void {
  const { status } = spawnSync(command, args, { cwd: app_folder, stdio: "inherit" });
  if (status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

// A long-lived program, whose end ends this one, and the other way round.
function keep(app_folder: string, command: string, args: readonly string[], env: Record<string, string>): ChildProcess {
  const child = spawn(command, args, { cwd: app_folder, stdio: "inherit", env: { ...env, ...process.env } });
  child.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
  return child;
}

// ── Commands ─────────────────────────────────────────────────────────────────

type Command = (app_folder: string, manifest: Manifest, rest: readonly string[]) => Promise<void> | void;

async function build_server(app_folder: string): Promise<void> {
  const { build } = await import("vite");
  await build(script_config(app_folder, "server", ["server", "hash_password"]));
}

const builds: Readonly<Record<string, Command>> = {
  web: async (app_folder, manifest) => {
    const { build } = await import("vite");
    await build(web_config(app_folder, manifest));
  },
  server: build_server,
  desktop: async (app_folder) => {
    const { build } = await import("electron-vite");
    await build(desktop_config(app_folder));
  },
  android: async (app_folder, manifest) => {
    const { build } = await import("vite");
    await build(with_split(app_folder, android_vite_config(page_folders(app_folder, "android")), true));
    writeFileSync(join(app_folder, "capacitor.config.json"), `${JSON.stringify(capacitor_config(manifest), null, 2)}\n`);
    const daemon = await bundle_app_daemon(app_folder, join(app_folder, entries_folder, "daemon.js"), undefined, [manifest_split()]);
    for (const line of prepare_android(app_folder, run_capacitor, daemon, widgets_of_manifest(app_folder, manifest), shared_text_link(app_folder, manifest))) say(line);
  },
};

const developments: Readonly<Record<string, Command>> = {
  web: async (app_folder, manifest) => {
    const { createServer } = await import("vite");
    const server = await createServer(web_config(app_folder, manifest));
    await server.listen();
    server.printUrls();
  },
  server: async (app_folder, manifest) => {
    const { build } = await import("vite");
    const prefix = names_of_manifest(manifest).env_prefix;
    await build_server(app_folder);
    const config = script_config(app_folder, "server", ["server", "hash_password"]);
    await build({ ...config, build: { ...config.build, emptyOutDir: false, watch: {} } });
    keep(app_folder, process.execPath, ["--watch", "out/server/server.js"], { [`${prefix}_CONFIG`]: await write_server_config(app_folder), [`${prefix}_PASSWORD_HASH_FILE`]: "dev-data/password.hash" });
  },
  desktop: async (app_folder, manifest) => {
    const { createServer } = await import("electron-vite");
    process.env[`${names_of_manifest(manifest).env_prefix}_USER_DATA`] ??= "dev-data/desktop";
    await createServer(desktop_config(app_folder), { rendererOnly: false });
  },
};

function check_facts(app_folder: string, manifest: Manifest): void {
  if (!are_facts_current(app_folder, manifest)) throw new Error(`${facts_file} does not say what the manifest does; run npx x-app facts and commit it.`);
}

const commands: Readonly<Record<string, Command>> = {
  build: async (app_folder, manifest, targets) => {
    check_facts(app_folder, manifest);
    for (const target of targets.length > 0 ? targets : ["web", "server"]) await named(builds, target)(app_folder, manifest, []);
  },
  dev: (app_folder, manifest, [target = "desktop"]) => named(developments, target)(app_folder, manifest, []),
  facts: (app_folder, manifest, [option]) => {
    if (option === "--check") return check_facts(app_folder, manifest);
    writeFileSync(join(app_folder, facts_file), facts_text(manifest));
    say(`Wrote ${facts_file}`);
  },
  db: async (app_folder) => {
    const { build } = await import("vite");
    await build(script_config(app_folder, "schema", ["schema"]));
    run(app_folder, "npx", ["drizzle-kit", "generate", "--config", `${entries_folder}/drizzle.config.ts`]);
  },
  seed: async (app_folder, _manifest, rest) => {
    const { build } = await import("vite");
    await build(script_config(app_folder, "seed", ["seed"]));
    run(app_folder, process.execPath, ["out/seed/seed.js", ...rest]);
  },
};

// What needs no entries, so it leaves those a running x-app dev reads as they are.
const plain_commands: Readonly<Record<string, (app_folder: string, rest: readonly string[]) => Promise<void>>> = {
  config: async (app_folder) => void process.stdout.write(await server_config_text(app_folder)),
  test: run_tests,
  files: async (app_folder, rest) => run_files(app_folder, rest, say),
};

export const usage = `Usage: x-app <command>

  build [web] [server] [desktop] [android]   builds the targets named, or the page and its server
  dev [desktop|web|server]                   runs one while it is being worked on
  db                                         writes a migration for what changed in the records
  test [--coverage] [vitest options]         runs the app's tests and X-App's conformance checks of it
  config                                     prints the server's whole default config, which dev server runs with
  facts [--check]                            writes app.json, which Nix reads, or checks it is current
  files [--check] [--replace <path>]         writes the workflows and other files X-App keeps, or checks they are current
  seed <file> [--reset]                      makes a development database with example data`;

function named(table: Readonly<Record<string, Command>>, name: string, others: readonly string[] = []): Command {
  if (!Object.hasOwn(table, name)) throw new Error(`There is no ${name}; there is ${[...Object.keys(table), ...others].join(", ")}.`);
  return table[name]!;
}

export async function run_x_app(argv: readonly string[], app_folder = resolve(".")): Promise<void> {
  const [name, ...rest] = argv;
  if (!name || name === "--help") return say(usage);
  if (Object.hasOwn(plain_commands, name)) return plain_commands[name]!(app_folder, rest);
  const command = named(commands, name, Object.keys(plain_commands));
  const manifest = await read_manifest(app_folder);
  write_entries(app_folder, manifest);
  await command(app_folder, manifest, rest);
}

if (import.meta.main) {
  try {
    await run_x_app(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
