import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { real_database_path, run_seed, seed_app_database, seed_target } from "../src/app/seed.ts";
import { sample_app } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

const folder = mkdtempSync(join(tmpdir(), "x-libs-app-seed-"));
const home = join(folder, "home");

afterEach(() => vi.restoreAllMocks());

function titles(file: string): string[] {
  const database = new DatabaseSync(file, { readOnly: true });
  const rows = database.prepare("SELECT title FROM notes ORDER BY title").all() as { title: string }[];
  database.close();
  return rows.map((row) => row.title);
}

// ============================================================================
// Seeding
// ============================================================================

describe("seed_app_database", () => {
  it("makes the file with the app's schema and fills it through its calls", () => {
    const file = join(folder, "one", "sample.db");
    seed_app_database(sample_app, { file, home, seed: (calls) => void calls.add_note("Groceries") });

    expect(titles(file)).toEqual(["Groceries"]);
  });

  it("refuses a file already there unless asked to reset, and then starts afresh", () => {
    const file = join(folder, "two.db");
    seed_app_database(sample_app, { file, home, seed: (calls) => void calls.add_note("First") });

    expect(() => seed_app_database(sample_app, { file, home, seed: () => undefined })).toThrow("pass --reset");
    seed_app_database(sample_app, { file, home, reset: true, seed: (calls) => void calls.add_note("Second") });
    expect(titles(file)).toEqual(["Second"]);
  });

  it("never seeds the desktop app's real database, whatever path leads there", () => {
    const real = real_database_path(sample_app, home);
    mkdirSync(join(home, ".config", "x-sample"), { recursive: true });
    writeFileSync(real, "");

    expect(() => seed_app_database(sample_app, { file: join(home, ".config", "x-sample", "..", "x-sample", "sample.db"), home, reset: true, seed: () => undefined })).toThrow("refusing to seed the real database");
    expect(existsSync(real)).toBe(true);
  });
});

describe("the seed command", () => {
  it("reads the file and --reset, or gives the usage", () => {
    expect(seed_target(["dev.db", "--reset"], "X-Sample")).toEqual({ file: "dev.db", reset: true });
    expect(seed_target([], "X-Sample")).toMatchObject({ code: 1, usage: expect.stringContaining("X-Sample database") });
    expect(seed_target(["--help"], "X-Sample")).toMatchObject({ code: 0 });
  });

  it("seeds from the command line and says where", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const file = join(folder, "three.db");
    run_seed(sample_app, (calls) => void calls.add_note("From the command"), [file]);

    expect(titles(file)).toEqual(["From the command"]);
    expect(log).toHaveBeenCalledWith(`Seeded ${file}`);
    run_seed(sample_app, () => undefined, []);
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
  });
});
