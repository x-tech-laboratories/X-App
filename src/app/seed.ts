// A development database filled with an app's example data, made by the app's own calls so it is laid out as the app
// keeps it, and never the user's real data: the desktop app's database in ~/.config/<id> is refused, whatever path leads
// there. An app's seed script is one call, run as `<script> <file> [--reset]`.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import type { App } from "./define.ts";

// ── Files ────────────────────────────────────────────────────────────────────

// Where the desktop app keeps the user's own data, which is never seeded.
export function real_database_path(app: Pick<App, "id" | "database_file">, home = homedir()): string {
  return join(home, ".config", app.id, app.database_file);
}

function same_file(first: string, second: string): boolean {
  const real_path = (path: string) => (existsSync(path) ? realpathSync(path) : resolve(path));
  return real_path(first) === real_path(second);
}

// The database goes together with its write-ahead log and shared memory.
function remove_database(path: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
}

// ── Seeding ──────────────────────────────────────────────────────────────────

export interface SeedOptions<Methods> {
  file: string;
  // Replaces a file already there; without it one is refused.
  reset?: boolean;
  // Fills the new database through the app's calls, made as the page makes them.
  seed: (calls: Methods, database: DatabaseSync) => void;
  // The home folder the real database is looked for in; the user's own unless a test hands in one.
  home?: string;
}

// Makes the file afresh with the app's schema and example data; refuses the real database and, without reset, any file there.
export function seed_app_database<Methods>(app: App & { bind_methods: (database: () => DatabaseSync, on_change: () => void) => Methods }, options: SeedOptions<Methods>): void {
  const path = resolve(options.file);
  if (same_file(path, real_database_path(app, options.home))) throw new Error(`refusing to seed the real database at ${path}`);
  if (existsSync(path)) {
    if (!options.reset) throw new Error(`${path} already exists; pass --reset to replace it`);
    remove_database(path);
  }
  mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(path);
  try {
    database.exec("PRAGMA journal_mode = WAL");
    app.open_store(database);
    options.seed(app.bind_methods(() => database, () => undefined), database);
  } finally {
    database.close();
  }
}

// ── Command ──────────────────────────────────────────────────────────────────

// The seed script's command line: the file and --reset, or the usage on --help or a missing file.
export function seed_target(argv: string[], app_name: string): { file: string; reset: boolean } | { usage: string; code: number } {
  const usage = `Usage: seed-database <file> [--reset]\n\nMakes a development ${app_name} database filled with example data, dated around today.\n  --reset   replace the file if it already exists`;
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { reset: { type: "boolean" }, help: { type: "boolean" } } });
  if (values.help || positionals.length !== 1) return { usage, code: values.help ? 0 : 1 };
  return { file: positionals[0]!, reset: values.reset === true };
}

// Runs a seed script from the command line, printing what it made or why it would not.
export function run_seed<Methods>(app: Parameters<typeof seed_app_database<Methods>>[0], seed: SeedOptions<Methods>["seed"], argv = process.argv.slice(2)): void {
  const target = seed_target(argv, app.name);
  if ("usage" in target) {
    console.log(target.usage);
    process.exitCode = target.code;
    return;
  }
  seed_app_database(app, { file: target.file, reset: target.reset, seed });
  console.log(`Seeded ${resolve(target.file)}`);
}
