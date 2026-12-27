import { existsSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { names_of, new_app_files, new_app_links, parse_new_app_args, write_new_app, type NewAppOptions } from "../src/app_new.ts";
import { define_entity } from "../src/entity.ts";
import type { SqlDatabase } from "../src/sql.ts";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const options: NewAppOptions = { name: "X-Media-Notes", port: 7790, desktop: true, android: true };

describe("x-app-new", () => {
  it("names the app's package, variables, files and Android id from its name", () => {
    expect(names_of("X-Media-Notes")).toEqual({ name: "X-Media-Notes", slug: "x-media-notes", env_prefix: "X_MEDIA_NOTES", short: "media-notes", app_id: "com.xtechlaboratories.xmedianotes" });
    expect(() => names_of("Notes")).toThrow("not an X-app name");
  });

  it("lays the app out as the standard asks, on X-App's base, presets, Nix lib and actions", () => {
    const files = new_app_files(options);
    const manifest = JSON.parse(files["package.json"]!) as { name: string; license: string; dependencies: Record<string, string>; scripts: Record<string, string>; overrides: Record<string, unknown> };

    expect(Object.keys(files)).toEqual(expect.arrayContaining(["src/app.ts", "src/server/main.ts", "src/daemon/main.ts", "src/main/index.ts", "src/preload/index.ts", "src/web/main.tsx", "tests/app.test.ts", "config/tsconfig.base.json", "config/vite.config.ts", "config/vitest.config.ts", "nix/flake.nix", "nix/shell.nix", ".github/workflows/ci.yml", "LICENSE"]));
    expect(manifest).toMatchObject({ name: "x-media-notes", license: "GPL-3.0-or-later" });
    expect(manifest.dependencies["@x-tech-laboratories/x-app"]).toMatch(/^\^\d+\.\d+\.\d+$/);
    expect(Object.keys(manifest.scripts)).toEqual(expect.arrayContaining(["dev:server", "dev:web", "dev", "build", "start", "test", "coverage", "lint"]));
    expect(files["src/app.ts"]).toContain('env_prefix: "X_MEDIA_NOTES"');
    expect(files["src/app.ts"]).toContain("ports: { server: 7790, peer: 27791 }");
    expect(files["config/tsconfig.base.json"]).toContain("@x-tech-laboratories/x-app/config/tsconfig/base.json");
    expect(files["nix/flake.nix"]).toContain("x-app.lib.desktop_package pkgs app");
    expect(files[".github/workflows/ci.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-ci@main");
    expect(files[".github/workflows/ci.yml"]).toContain("\n  merge_group:\n");
    expect(files[".github/workflows/ci.yml"]).toContain("\n      pull-requests: read\n");
    expect(files[".github/workflows/x-app-upgrade.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-upgrade-issue@main");
    expect(files["AGENTS.md"]).toContain("Before other work, run `npx x-app-upgrade`.");
    expect(files["AGENTS.md"]).toContain("[Halon](https://github.com/x-tech-laboratories/Halon)");
    expect(files["AGENTS.md"]).toContain("wherever\n  X-Media-Notes could use it");
    expect(JSON.parse(files[".oxlintrc.json"]!)).toEqual({ extends: ["./node_modules/@x-tech-laboratories/x-app/config/oxlint.json"] });
    expect(JSON.parse(files["config/conformance-baseline.json"]!)).toEqual({ lint: {} });
    expect(files["tests/conformance.test.ts"]).toContain("expect(conformance_findings(app)).toEqual([]);");
    expect(files["tests/conformance.test.ts"]).toContain("expect(await read_only_findings(app)).toEqual([]);");
    expect(files[".github/workflows/ci.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-android@main");
    expect(files[".github/workflows/ci.yml"]).toContain("release: push");
    expect(files[".github/workflows/ci.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-linux@main");
    expect(files[".github/workflows/ci.yml"]).toContain("needs: [android, linux]");
    const jobs = files[".github/workflows/ci.yml"]!;
    expect(jobs.match(/permissions:/g)).toHaveLength(jobs.match(/runs-on:/g)!.length);
    expect(files[".github/workflows/ci.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-release@main");
    expect(files["config/electron-builder.mjs"]).toContain("electron_builder_config({ id: \"x-media-notes\", name: \"X-Media-Notes\", app_id: \"com.xtechlaboratories.xmedianotes\"");
    expect(files["nix/flake.nix"]).toContain("android_emulator_shell nixpkgs system app");
    expect(manifest.scripts["build:android"]).toContain("x-app-android");
    expect(manifest.overrides).toMatchObject({ tar: expect.any(String) });
    expect(files[".gitignore"]).toContain("android/");
    expect(files["README.md"]).toContain("obtainium://add/https://github.com/x-tech-laboratories/X-Media-Notes\"");
  });

  it("declares its notes once and ships the migration made from them, with no SQL of its own", () => {
    const files = new_app_files(options);
    const database = new DatabaseSync(":memory:");
    const note = define_entity({ name: "note", plural: "notes", label: "Note", table: "notes", fields: { title: { type: "text", required: true, title: true, hint: "The note's title." } }, add_with: ["title"], order: "title" });
    const migration = Object.keys(files).find((path) => path.endsWith("/migration.sql"))!;
    database.exec(files[migration]!);

    expect(note.schema_problems(database as unknown as SqlDatabase)).toEqual([]);
    expect(files["src/shared/notes/migrations/index.ts"]).toContain("CREATE TABLE `notes`");
    expect(files["src/shared/notes/schema.ts"]).toContain("drizzle_table(note_entity)");
    expect(files["src/shared/notes/store.ts"]).not.toMatch(/CREATE TABLE|SELECT|INSERT|prepare\(/);
    expect(JSON.parse(files["package.json"]!)).toMatchObject({ scripts: { "db:generate": expect.stringContaining("drizzle-kit generate") }, devDependencies: { "drizzle-kit": expect.any(String) } });
  });

  it("leaves out what a web-only app has no use for", () => {
    const files = new_app_files({ ...options, desktop: false, android: false });

    expect(Object.keys(files).filter((path) => /src\/(main|preload|daemon)|electron|android|capacitor/.test(path))).toEqual([]);
    expect(files["nix/flake.nix"]).not.toContain("desktop_package");
    expect(files[".github/workflows/ci.yml"]).toContain("targets: ./nix#default\n");
    expect(files[".github/workflows/ci.yml"]).not.toContain("app-android");
    expect(files[".github/workflows/ci.yml"]).not.toContain("app-release");
    expect(files["README.md"]).not.toContain("obtainium");
    expect(JSON.parse(files["package.json"]!).devDependencies).not.toHaveProperty("electron");
    expect(JSON.parse(files["package.json"]!)).not.toHaveProperty("overrides");
  });

  it("writes the app into a new folder and never over one that holds an app", () => {
    const folder = mkdtempSync(join(tmpdir(), "x-app-new-"));
    folders.push(folder);

    const written = write_new_app(folder, options);

    expect(written.length).toBe(Object.keys(new_app_files(options)).length + Object.keys(new_app_links).length);
    expect(readlinkSync(join(folder, "CLAUDE.md"))).toBe("AGENTS.md");
    expect(readFileSync(join(folder, "CLAUDE.md"), "utf8")).toBe(readFileSync(join(folder, "AGENTS.md"), "utf8"));
    expect(existsSync(join(folder, "src/web/notes/NotesView.tsx"))).toBe(true);
    expect(readFileSync(join(folder, "LICENSE"), "utf8")).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(() => write_new_app(folder, options)).toThrow("already holds an app");
  });

  it("reads its command line, with a port and targets left out", () => {
    expect(parse_new_app_args(["X-Notes"]).options).toEqual({ name: "X-Notes", port: 7800, desktop: true, android: true });
    expect(parse_new_app_args(["X-Notes", "--port", "7810", "--no-android", "--folder", "/tmp/notes"])).toEqual({ folder: "/tmp/notes", options: { name: "X-Notes", port: 7810, desktop: true, android: false } });
    expect(() => parse_new_app_args([])).toThrow("Usage");
    expect(() => parse_new_app_args(["X-Notes", "--port", "80"])).toThrow("not a port");
  });
});
