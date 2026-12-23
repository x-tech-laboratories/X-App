// Which build is running: the stamp read from the environment or a checkout, written as build.json and read back.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { define_app } from "../src/app/define.ts";
import { read_build_stamp, repository_address, stamp_from, x_app_version, type BuildStamp } from "../src/build_stamp.ts";
import { build_stamp_plugin } from "../src/config/build_stamp.ts";
import { sample_app_options } from "./app/sample_app.ts";

const own_version = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

// An app's folder with its package.json, and a .git folder when asked.
function app_folder(extra: Record<string, unknown> = {}, with_git = false): string {
  const folder = mkdtempSync(join(tmpdir(), "x-app-stamp-"));
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "x-sample", version: "1.2.3", license: "GPL-3.0-or-later", repository: { type: "git", url: "git+https://github.com/example/x-sample.git" }, ...extra }));
  if (with_git) mkdirSync(join(folder, ".git"));
  return folder;
}

const sha = "0123456789abcdef0123456789abcdef01234567";
const no_git = () => null;

describe("the build stamp", () => {
  it("takes Nix's commit first, marking a dirty tree, then CI's, with CI's run as the build number", () => {
    const folder = app_folder();
    expect(stamp_from({ X_APP_COMMIT: `${sha}-dirty`, GITHUB_SHA: "f".repeat(40) }, folder, no_git)).toEqual({ commit: sha, dirty: true, build: null, x_app_version: own_version, license: "GPL-3.0-or-later", repository: "https://github.com/example/x-sample" });
    expect(stamp_from({ GITHUB_SHA: sha, GITHUB_ACTIONS: "true", GITHUB_RUN_NUMBER: "70" }, folder, no_git)).toMatchObject({ commit: sha, dirty: false, build: "70" });
    expect(stamp_from({ GITHUB_RUN_NUMBER: "70" }, folder, no_git).build).toBeNull();
    expect(stamp_from({ X_APP_BUILD_NUMBER: "12" }, folder, no_git).build).toBe("12");
  });

  it("reads a checkout's HEAD and whether it has changes, and leaves everything it was not told unknown", () => {
    const checkout = app_folder({}, true);
    const git = (args: readonly string[]) => (args[0] === "rev-parse" ? sha : " M src/app.ts");
    expect(stamp_from({}, checkout, git)).toMatchObject({ commit: sha, dirty: true });
    expect(stamp_from({}, app_folder({ license: undefined, repository: undefined }), git)).toEqual({ commit: null, dirty: false, build: null, x_app_version: own_version, license: null, repository: null });
    expect(stamp_from({ X_APP_COMMIT: "not a commit" }, app_folder(), no_git).commit).toBeNull();
  });

  it("turns each form of a package.json repository into a web address", () => {
    expect(repository_address("github:example/x-sample")).toBe("https://github.com/example/x-sample");
    expect(repository_address("example/x-sample")).toBe("https://github.com/example/x-sample");
    expect(repository_address("git@github.com:example/x-sample.git")).toBe("https://github.com/example/x-sample");
    expect(repository_address({ url: "https://codeberg.org/example/x-sample" })).toBe("https://codeberg.org/example/x-sample");
    expect(repository_address({})).toBeNull();
    expect(x_app_version()).toBe(own_version);
  });

  it("is written beside the build by the Vite plugin, put into the page, and read back at start", () => {
    const folder = app_folder();
    const plugin = build_stamp_plugin(folder) as unknown as { config: () => { define: Record<string, string> }; generateBundle: (this: { emitFile: (file: { fileName: string; source: string }) => void }) => void };
    const emitted: { fileName: string; source: string }[] = [];
    plugin.generateBundle.call({ emitFile: (file) => void emitted.push(file) });
    expect(emitted.map((file) => file.fileName)).toEqual(["build.json"]);
    const written = JSON.parse(emitted[0]!.source) as BuildStamp;
    expect(JSON.parse(plugin.config().define.__X_APP_PAGE_BUILD__!)).toEqual(written);

    mkdirSync(join(folder, "out", "web"), { recursive: true });
    mkdirSync(join(folder, "src", "server"), { recursive: true });
    writeFileSync(join(folder, "out", "web", "build.json"), JSON.stringify({ ...written, commit: sha, build: "70" }));
    expect(read_build_stamp(join(folder, "src", "server", "main.ts"), {})).toMatchObject({ commit: sha, build: "70", license: "GPL-3.0-or-later" });
    expect(read_build_stamp(join(app_folder(), "out", "main", "daemon.js"), { X_APP_COMMIT: sha })).toMatchObject({ commit: sha, build: null });
    // A checkout reads its commit now, past a build.json an earlier build left.
    const checkout = app_folder({}, true);
    mkdirSync(join(checkout, "out", "web"), { recursive: true });
    writeFileSync(join(checkout, "out", "web", "build.json"), JSON.stringify({ ...written, commit: sha, build: "70" }));
    expect(read_build_stamp(join(checkout, "src", "server", "main.ts"), { X_APP_COMMIT: "f".repeat(40) })).toMatchObject({ commit: "f".repeat(40), build: null });
  });
});

describe("get_about", () => {
  it("answers the app's name and version with every value unknown until its host tells which build it is", () => {
    const app = define_app(sample_app_options);
    const database = new DatabaseSync(":memory:");
    app.open_store(database);
    const methods = app.bind_methods(() => database, () => undefined) as unknown as { get_about: () => unknown };
    expect(methods.get_about()).toEqual({ name: sample_app_options.name, version: sample_app_options.version, commit: null, dirty: false, build: null, x_app_version: null, license: null, repository: null });
    app.know_build({ commit: sha, dirty: false, build: "70", x_app_version: "0.224.12", license: "GPL-3.0-or-later", repository: null });
    expect(methods.get_about()).toMatchObject({ commit: sha, build: "70", x_app_version: "0.224.12" });
    expect(app.is_read_only("get_about")).toBe(true);
    expect(app.page_only.is_page_only("get_about")).toBe(false);
  });
});
