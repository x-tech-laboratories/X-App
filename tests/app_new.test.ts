import { mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { Manifest } from "../src/app/manifest.ts";
import { manifest_findings } from "../src/app/manifest_checks.ts";
import { names_of, new_app_files, parse_new_app_args, write_new_app, type NewAppOptions } from "../src/app_new.ts";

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

    expect(Object.keys(files)).toEqual(expect.arrayContaining(["src/app.ts", "app.json", "tsconfig.json", "nix/flake.nix", ".github/workflows/ci.yml", "LICENSE"]));
    expect(Object.keys(files).filter((path) => path.startsWith("src/"))).toEqual(["src/app.ts"]);
    expect(manifest).toMatchObject({ name: "x-media-notes", license: "GPL-3.0-or-later" });
    expect(manifest.dependencies["@x-tech-laboratories/x-app"]).toMatch(/^\^\d+\.\d+\.\d+$/);
    expect(Object.keys(manifest.scripts)).toEqual(expect.arrayContaining(["dev:server", "dev:web", "dev", "build", "start", "test", "coverage", "lint"]));
    expect(files["src/app.ts"]).toContain('id: "x-media-notes"');
    expect(files["src/app.ts"]).toContain("ports: { server: 7790, sync: 27791 }");
    expect(files["tsconfig.json"]).toContain("@x-tech-laboratories/x-app/config/tsconfig/app.json");
    expect(files["nix/flake.nix"]).toContain("x-app.lib.app_flake inputs ../.");
    expect(files[".github/workflows/ci.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-ci@main");
    expect(files[".github/workflows/ci.yml"]).toContain("\n  merge_group:\n");
    expect(files[".github/workflows/ci.yml"]).toContain("\n      pull-requests: read\n");
    expect(files[".github/workflows/x-app-upgrade.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-upgrade-issue@main");
    expect(files["AGENTS.md"]).toContain("Before other work, run `npx x-app-upgrade`.");
    expect(files["AGENTS.md"]).toContain("[Halon](https://github.com/x-tech-laboratories/Halon)");
    expect(files["AGENTS.md"]).toContain("wherever\n  X-Media-Notes could use it");
    expect(JSON.parse(files[".oxlintrc.json"]!)).toEqual({ extends: ["./node_modules/@x-tech-laboratories/x-app/config/oxlint.json"] });
    expect(Object.keys(files).filter((path) => /^(?:config|tests)\/|^config\.example\.json$|shell\.nix$|icon\.png$/.test(path))).toEqual([]);
    expect(manifest.scripts).toMatchObject({ test: "x-app test", coverage: "x-app test --coverage" });
    expect(files[".github/workflows/ci.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-android@main");
    expect(files[".github/workflows/ci.yml"]).toContain("release: push");
    expect(files[".github/workflows/ci.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-linux@main");
    expect(files[".github/workflows/ci.yml"]).toContain("needs: [android, linux]");
    const jobs = files[".github/workflows/ci.yml"]!;
    expect(jobs).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    expect(jobs).toContain("if: needs.ci.outputs.nix != 'false'");
    expect(jobs).toContain("if: github.event_name != 'pull_request' && (github.event_name != 'push' || github.actor != 'github-merge-queue[bot]')");
    expect(jobs).toContain("if: ${{ !cancelled() && needs.android.result == 'success' && needs.linux.result == 'success' }}");
    expect(jobs.match(/permissions:/g)).toHaveLength(jobs.match(/runs-on:/g)!.length);
    expect(files[".github/workflows/ci.yml"]).toContain("x-tech-laboratories/X-App/.github/actions/app-release@main");
    expect(manifest.scripts["build:android"]).toBe("tsc && x-app build android");
    expect(manifest.overrides).toMatchObject({ tar: expect.any(String) });
    expect(files[".gitignore"]).toContain("android/\ncapacitor.config.json\n");
    expect(files["README.md"]).toContain("obtainium://add/https://github.com/x-tech-laboratories/X-Media-Notes\"");
    expect(files["README.md"]).toContain("releases/latest/download/x-media-notes-x86_64.AppImage");
    expect(files["README.md"]).toContain("releases/latest/download/x-media-notes-x86_64.flatpak");
    expect(files["README.md"]).toContain("releases/latest/download/x-media-notes.apk");
    expect(files["README.md"]).toContain("](nix/flake.nix)");
  });

  it("ships the migration its records need and the app.json its manifest gives", async () => {
    for (const each of [options, { ...options, name: "X-Notes", port: 7800, desktop: false }]) {
      const folder = mkdtempSync(join(tmpdir(), "x-app-new-"));
      folders.push(folder);
      write_new_app(folder, each);
      // The app's manifest, run from this repository's source in place of the installed package.
      const source = readFileSync(join(folder, "src/app.ts"), "utf8").replace('"@x-tech-laboratories/x-app"', JSON.stringify(join(process.cwd(), "src/app/manifest.ts")));
      writeFileSync(join(folder, "src/app.ts"), source);
      const manifest = ((await import(/* @vite-ignore */ join(folder, "src/app.ts"))) as { default: Manifest }).default;

      expect(await manifest_findings(manifest, folder)).toEqual([]);
    }
  });

  it("leaves out what a web-only app has no use for", () => {
    const files = new_app_files({ ...options, desktop: false, android: false });

    expect(Object.keys(files).filter((path) => /src\/(main|preload|daemon)|electron|android|capacitor/.test(path))).toEqual([]);
    expect(files["nix/flake.nix"]).not.toContain("wpe-node");
    expect(JSON.parse(files["app.json"]!)).toMatchObject({ desktop: false });
    expect(files[".github/workflows/ci.yml"]).toContain("targets: ./nix#default\n");
    expect(files[".github/workflows/ci.yml"]).not.toContain("app-android");
    expect(files[".github/workflows/ci.yml"]).not.toContain("app-release");
    expect(files["README.md"]).not.toContain("obtainium");
    expect(files["README.md"]).not.toContain("AppImage");
    expect(files["README.md"]).not.toContain("flatpak");
    expect(files["README.md"]).not.toContain(".apk");
    expect(files["README.md"]).toContain("](nix/flake.nix)");
    expect(JSON.parse(files["package.json"]!).devDependencies).not.toHaveProperty("electron");
    expect(JSON.parse(files["package.json"]!)).not.toHaveProperty("overrides");
  });

  it("writes the app into a new folder and never over one that holds an app", () => {
    const folder = mkdtempSync(join(tmpdir(), "x-app-new-"));
    folders.push(folder);

    const written = write_new_app(folder, options);

    expect(written.length).toBe(Object.keys(new_app_files(options)).length + 1);
    expect(readlinkSync(join(folder, "CLAUDE.md"))).toBe("AGENTS.md");
    expect(readFileSync(join(folder, "CLAUDE.md"), "utf8")).toBe(readFileSync(join(folder, "AGENTS.md"), "utf8"));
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
