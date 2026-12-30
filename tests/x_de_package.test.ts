import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../nix/x_de_package.mjs", import.meta.url));
const commands = fileURLToPath(new URL("../node_modules/.bin", import.meta.url));
const nix_lib = readFileSync(new URL("../nix/lib.nix", import.meta.url), "utf8");

// ── The sample packages ──

type Files = Record<string, string | Buffer>;

const app = "lib/sample-desktop";
const store = `/nix/store/${"a".repeat(32)}`;
const other_store = `/nix/store/${"b".repeat(32)}`;
const module_package = (name: string) => JSON.stringify({ name, version: "1.0.0", type: "module", main: "index.js" });
const bundle_name = (preload: string) => `share/wpe-node/preloads/${createHash("sha256").update(preload).digest("hex")}.js`;
const preload = `import { contextBridge } from "electron"; contextBridge.exposeInMainWorld("sample", {});`;

// An app with a needed package, a build tool nothing imports, and an addon its importer does without.
const built: Files = {
  "bin/sample-desktop": "#!/bin/sh\n",
  [bundle_name(preload)]: `(() => { console.log("bundled"); })();\n`,
  [`${app}/package.json`]: JSON.stringify({ name: "sample", type: "module", main: "out/main/index.js" }),
  [`${app}/out/main/index.js`]: `import * as electron from "electron"; import { needed } from "needed"; console.log(electron, needed);`,
  [`${app}/out/main/daemon.js`]: `import { needed } from "needed"; console.log(needed); try { await import("addon"); } catch { console.log("no addon"); }`,
  [`${app}/out/preload/index.js`]: preload,
  [`${app}/node_modules/needed/package.json`]: module_package("needed"),
  [`${app}/node_modules/needed/index.js`]: "export const needed = true;",
  [`${app}/node_modules/addon/package.json`]: module_package("addon"),
  [`${app}/node_modules/addon/index.js`]: "export {};",
  [`${app}/node_modules/addon/addon.node`]: "a native file",
  [`${app}/node_modules/build-tool/package.json`]: module_package("build-tool"),
  [`${app}/node_modules/build-tool/index.js`]: "export {};",
};

function without(files: Files, ...folders: string[]): Files {
  return Object.fromEntries(Object.entries(files).filter(([name]) => !folders.some((folder) => name.startsWith(folder))));
}

const trimmed = without(built, `${app}/node_modules/addon`, `${app}/node_modules/build-tool`);

function folder_of(files: Files): string {
  const folder = mkdtempSync(join(tmpdir(), "sample-"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  if (existsSync(join(folder, "bin/sample-desktop"))) chmodSync(join(folder, "bin/sample-desktop"), 0o755);
  return folder;
}

// ── Running the script ──

function run(options: string[], environment: Record<string, string> = {}) {
  const path = `${commands}${delimiter}${process.env.PATH}`;
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...options], { encoding: "utf8", env: { ...process.env, PATH: path, ...environment } });
  return { status, stdout, stderr };
}

const check = (before: Files, after: Files) => run(["check", folder_of(before), folder_of(after)]);

function finished(files: Files, title = "Sample") {
  const folder = folder_of(files);
  return { folder, result: run(["finish", folder, title]) };
}

describe("the check of the package for X-DE", { timeout: 60_000 }, () => {
  it("passes an app without its build tools, and names the native addon that is left out", () => {
    const result = check(built, trimmed);

    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Imported and left out for their native files: node_modules/addon\n");
    expect(result.status).toBe(0);
  });

  it.each([
    ["an addon", `${app}/node_modules/needed/needed.node`, "any content"],
    ["a versioned library", `${app}/node_modules/needed/lib.so.1`, "any content"],
    ["a Windows program", `${app}/node_modules/needed/tool.exe`, "any content"],
    ["a Linux program under any name", `${app}/node_modules/needed/bin/tool`, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0])],
    ["a macOS program under any name", `${app}/node_modules/needed/bin/tool`, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1])],
    ["a Windows program under any name", `${app}/node_modules/needed/bin/tool`, Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0])],
    ["a program outside the app's folder", "bin/tool", Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0])],
  ])("refuses %s", (_, name, content) => {
    const result = check(built, { ...trimmed, [name]: content });

    expect(result.stderr).toContain(`error: ${name} is a native file`);
    expect(result.status).toBe(1);
  });

  it.each([
    ["the app", `${app}/node_modules/needed/cli.js`, `#!${store}-nodejs/bin/node\n`],
    ["the launcher", "bin/sample-desktop", `#!${store}-bash/bin/sh\n`],
    ["a preload's bundle", bundle_name(preload), `// ..${store}-sample/index.js\n`],
  ])("refuses a store path in %s", (_, name, content) => {
    const result = check(built, { ...trimmed, [name]: content });

    expect(result.stderr).toContain(`error: ${name} names a store path`);
    expect(result.status).toBe(1);
  });

  it("refuses a preload whose bundle is of another version of it", () => {
    const result = check(built, { ...trimmed, [`${app}/out/preload/index.js`]: `${preload}\n` });

    expect(result.stderr).toContain(`error: out/preload/index.js has no bundle, which would be ${bundle_name(`${preload}\n`)}`);
    expect(result.status).toBe(1);
  });

  it("refuses a package without its launcher", () => {
    const result = check(built, without(trimmed, "bin/"));

    expect(result.stderr).toContain("error: bin/sample-desktop is missing");
    expect(result.status).toBe(1);
  });

  it("refuses an app that lacks a package its code imports", () => {
    const result = check(built, without(trimmed, `${app}/node_modules/needed`));

    expect(result.stderr).toContain(`Could not resolve "needed"`);
    expect(result.status).toBe(1);
  });

  it("refuses an app that lacks a package whose failed import its code hides", () => {
    const plain = without(built, `${app}/node_modules/addon/addon.node`);

    const result = check(plain, trimmed);

    expect(result.stderr).toContain("error: node_modules/addon/index.js is imported and left out");
    expect(result.status).toBe(1);
  });

  it("refuses an app that lacks a package its code looks up by name", () => {
    const main = { [`${app}/out/main/index.js`]: `import { createRequire } from "node:module"; console.log(createRequire(import.meta.url).resolve("build-tool"));` };

    const result = check({ ...built, ...main }, { ...trimmed, ...main });

    expect(result.stderr).toContain("error: out/main/index.js looks up build-tool, which is left out");
    expect(result.status).toBe(1);
  });

  it("accepts a package that the built app lacks too", () => {
    const daemon = { [`${app}/out/main/daemon.js`]: `const mail = await import("mail-library"); console.log(mail);` };

    const result = check({ ...built, ...daemon }, { ...trimmed, ...daemon });

    expect(result.stdout).toContain("Not installed in the built app either: mail-library");
    expect(result.status).toBe(0);
  });

  it("lists an import whose name is worked out as the app runs", () => {
    const daemon = { [`${app}/out/main/daemon.js`]: `await import(process.env.PLUGIN);` };

    const result = check({ ...built, ...daemon }, { ...trimmed, ...daemon });

    expect(result.stdout).toContain("out/main/daemon.js:1:6");
    expect(result.status).toBe(0);
  });
});

describe("the launcher", () => {
  const launch = (folder: string, options: string[], environment: Record<string, string>) =>
    spawnSync(join(folder, "bin/sample-desktop"), options, { encoding: "utf8", env: { PATH: process.env.PATH, ...environment } });

  it("says what the package is for and fails when run by hand", () => {
    const { folder } = finished(trimmed, "Sam's $HOME");

    const result = launch(folder, [], {});

    expect(result.stderr).toBe("This package of Sam's $HOME runs inside X-DE. To run Sam's $HOME on its own, install its desktop or wpe-node package.\n");
    expect(result.status).toBe(1);
  });

  it("runs a script with X-DE's Node, as X-App does to start the daemon", () => {
    const { folder } = finished({ ...trimmed, "script.mjs": "console.log(JSON.stringify(process.argv.slice(2)));" });

    const result = launch(folder, [join(folder, "script.mjs"), "two words", "$HOME"], { ELECTRON_RUN_AS_NODE: "1", WPE_NODE_NODE: process.execPath });

    expect(result.stdout).toBe(`["two words","$HOME"]\n`);
    expect(result.status).toBe(0);
  });

  it("opens no app of its own for a login entry, which does not ask for Node", () => {
    const { folder } = finished(trimmed);

    expect(launch(folder, ["--hidden"], { WPE_NODE_NODE: process.execPath }).status).toBe(1);
  });
});

describe("the store paths taken out", () => {
  it.each([
    [`#!${store}-nodejs/bin/node`, "#!/usr/bin/env node"],
    [`#! ${store}-bash/bin/bash -e`, "#!/usr/bin/env bash -e"],
    [`#!${store}-coreutils/bin/env node`, "#!/usr/bin/env node"],
    ["#!/usr/bin/env node", "#!/usr/bin/env node"],
  ])("%s becomes %s", (before, after) => {
    const { folder } = finished({ ...trimmed, [`${app}/node_modules/needed/cli.js`]: `${before}\nrest\n` });

    expect(readFileSync(join(folder, app, "node_modules/needed/cli.js"), "utf8")).toBe(`${after}\nrest\n`);
  });

  it("shortens the names of a bundle's modules, which still finds them", () => {
    const module_name = `..${store}-sample/${app}/node_modules/needed/index.js`;
    const bundle = `var modules = {\n  // ${module_name}\n  "${module_name}"() { return "found"; }\n};\n// ..${other_store}-wpe-node/lib/wpe-node/page.js\nconsole.log(modules["${module_name}"]());\n`;

    const { folder, result } = finished({ ...trimmed, [bundle_name(preload)]: bundle });

    expect(result.stderr).toBe("");
    const cleaned = readFileSync(join(folder, bundle_name(preload)), "utf8");
    expect(cleaned).toContain(`"${app}/node_modules/needed/index.js"()`);
    expect(cleaned).not.toContain("nix/store");
    expect(spawnSync(process.execPath, ["-e", cleaned], { encoding: "utf8" }).stdout).toBe("found\n");
    expect(run(["check", folder_of(built), folder]).status).toBe(0);
  }, 60_000);

  it("refuses to give two modules of a bundle one name", () => {
    const bundle = `var modules = { "..${store}-one/lib/index.js"() {}, "..${other_store}-two/lib/index.js"() {} };\n`;

    const { result } = finished({ ...trimmed, [bundle_name(preload)]: bundle });

    expect(result.stderr).toContain("would name two modules lib/index.js");
    expect(result.status).toBe(1);
  });

  it("leaves a store path a bundle reads from, which the check then refuses", () => {
    const { folder } = finished({ ...trimmed, [bundle_name(preload)]: `fetch("${store}-sample/page.html");\n` });

    expect(run(["check", folder_of(built), folder]).stderr).toContain(`error: ${bundle_name(preload)} names a store path`);
  }, 60_000);
});

describe("the start of the packaged daemon", () => {
  const says_on = { [`${app}/out/main/daemon.js`]: `console.log("sample daemon on /run/daemon.sock"); setInterval(() => {}, 1000);` };

  it("passes a daemon that says it is on, and ends it", () => {
    expect(run(["start", folder_of({ ...trimmed, ...says_on }), process.execPath]).status).toBe(0);
  });

  it("starts the daemon through the launcher too", () => {
    const { folder } = finished({ ...trimmed, ...says_on });

    expect(run(["start", folder, join(folder, "bin/sample-desktop")], { ELECTRON_RUN_AS_NODE: "1", WPE_NODE_NODE: process.execPath }).status).toBe(0);
  });

  it("fails with its output for a daemon that ends first", () => {
    const daemon = { [`${app}/out/main/daemon.js`]: `import "left-out";` };

    const result = run(["start", folder_of({ ...trimmed, ...daemon }), process.execPath]);

    expect(result.stdout).toContain("left-out");
    expect(result.status).toBe(1);
  });

  it("fails for a daemon that never says it is on", () => {
    const daemon = { [`${app}/out/main/daemon.js`]: "setInterval(() => {}, 1000);" };

    const result = run(["start", folder_of({ ...trimmed, ...daemon }), process.execPath], { START_SECONDS: "1" });

    expect(result.stderr).toContain("was stopped after 1 seconds, before it said it is on");
    expect(result.status).toBe(1);
  });
});

// ── The Nix lib's own steps ──

/** The shell text of one of lib.nix's steps, with the step it names put in. */
function step_of(name: string): string {
  const text = new RegExp(`^  ${name} = ''\\n(.*?)^  '';`, "ms").exec(nix_lib)?.[1];
  if (!text) throw new Error(`lib.nix has no step ${name}`);
  return text.replace(/\$\{(\w+)\}/g, (_, inner: string) => step_of(inner));
}

describe("the trimming in the Nix lib", () => {
  it("leaves out build tools, optional packages, source maps and type declarations, and keeps the rest", () => {
    // ── Setup ──
    const manifest = { name: "sample", version: "1.0.0", dependencies: { needed: "1.0.0", linked: "1.0.0" }, devDependencies: { "build-tool": "1.0.0" }, optionalDependencies: { addon: "1.0.0" } };
    const needed = { version: "1.0.0", dependencies: { helper: "1.0.0" }, peerDependencies: { "build-tool": "1.0.0", "needed-peer": "1.0.0" }, peerDependenciesMeta: { "build-tool": { optional: true } } };
    const lock = {
      name: "sample", version: "1.0.0", lockfileVersion: 3, requires: true,
      packages: {
        "": manifest,
        "node_modules/needed": needed,
        "node_modules/helper": { version: "1.0.0" },
        "node_modules/needed-peer": { version: "1.0.0", peer: true },
        "node_modules/linked": { version: "1.0.0" },
        "node_modules/build-tool": { version: "1.0.0", devOptional: true },
        "node_modules/addon": { version: "1.0.0", optional: true },
      },
    };
    const installed = Object.entries(lock.packages).filter(([place]) => place).map(([place, facts]) => [`${place}/package.json`, JSON.stringify({ name: place.replace("node_modules/", ""), ...facts })]);
    const folder = folder_of({
      ...Object.fromEntries(installed),
      "package.json": JSON.stringify({ ...manifest, description: "the app's own" }),
      "node_modules/.package-lock.json": JSON.stringify({ ...lock, packages: Object.fromEntries(Object.entries(lock.packages).filter(([place]) => place)) }),
      "node_modules/needed/index.js": "export {};",
      "node_modules/needed/index.js.map": "{}",
      "node_modules/needed/index.d.ts": "export {};",
      "node_modules/addon/addon.node": "a native file",
    });
    const npm_deps = folder_of({ "package.json": JSON.stringify(manifest), "package-lock.json": JSON.stringify(lock) });

    // ── Action ──
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", step_of("trim_steps")], { cwd: folder, encoding: "utf8", env: { ...process.env, npmDeps: npm_deps, HOME: npm_deps } });

    // ── Checks ──
    expect(result.stderr).not.toContain("npm error");
    expect(result.status).toBe(0);
    expect(readdirSync(join(folder, "node_modules")).sort()).toEqual(["helper", "linked", "needed", "needed-peer"]);
    expect(readdirSync(join(folder, "node_modules/needed")).sort()).toEqual(["index.js", "package.json"]);
    expect(JSON.parse(readFileSync(join(folder, "package.json"), "utf8"))).toMatchObject({ description: "the app's own" });
    expect(existsSync(join(folder, "package-lock.json"))).toBe(false);
  }, 60_000);

  it("copies in a package that is only linked to", () => {
    const source = folder_of({ "package.json": module_package("linked") });
    const folder = folder_of({ "node_modules/needed/package.json": module_package("needed") });
    spawnSync("ln", ["-s", source, join(folder, "node_modules/linked")]);

    spawnSync("bash", ["-euo", "pipefail", "-c", step_of("copy_linked_packages")], { cwd: folder });

    expect(statSync(join(folder, "node_modules/linked")).isDirectory()).toBe(true);
    expect(readdirSync(join(folder, "node_modules"), { withFileTypes: true }).filter((entry) => entry.isSymbolicLink())).toEqual([]);
  });
});

describe("the package for X-DE in the Nix lib", () => {
  it("is an output only of an app that asks for it", () => {
    const outputs = nix_lib.slice(nix_lib.indexOf("  app_flake =\n"), nix_lib.indexOf("── Server ──"));

    expect(outputs).toMatch(/optionalAttrs \(\(app\.x_de or false\)[^{]*\{\s*x-de = x_de_package/);
  });
});
