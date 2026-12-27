// The x-app command run as an app runs it, on a stand-in for the installed package: `test` with the conformance checks it
// adds, the coverage floor it holds and raises, and an app's own config; `dev server`'s config; the desktop build's icon;
// which of React's builds the page carries; and the NODE_ENV the scripts it starts run with.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { narrowed_by, raised_floor, write_conformance_test } from "../src/app/test_run.ts";

let folder = "";

function write(file: string, text: string): void {
  mkdirSync(join(folder, file, ".."), { recursive: true });
  writeFileSync(join(folder, file), text);
}

const read = (file: string): string => readFileSync(join(folder, file), "utf8");

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "x-app-test-run-"));
  write("src/app.ts", "export const half = (value: number) => value / 2;\n");
});

describe("the conformance checks", () => {
  it("are written as a test of the app's manifest, unless the app has one of its own", () => {
    const file = write_conformance_test(folder)!;
    expect(read(file)).toContain('import app from "../../src/app.ts";');
    write("tests/conformance.test.ts", "");
    expect(write_conformance_test(folder)).toBeNull();
  });
});

describe("the coverage floor", () => {
  const reached = { lines: 80.4, statements: 80, functions: 90, branches: 60.9 };
  const floor_of = (text: string | null) => (text === null ? null : (JSON.parse(text) as { "x-app-check": { coverage_floor: unknown } })["x-app-check"].coverage_floor);

  it("follows the lowest measure where it is one number, starting from none", () => {
    expect(floor_of(raised_floor("{}", reached))).toBe(59);
    expect(raised_floor('{ "x-app-check": { "coverage_floor": 59 } }', reached)).toBeNull();
    expect(raised_floor('{ "x-app-check": { "coverage_floor": 70 } }', reached)).toBeNull();
  });

  it("follows each measure where each has its own, and keeps the rest of package.json as it was", () => {
    const text = '{\n\t"name": "x-one",\n\t"x-app-check": {\n\t\t"commit_trailer": null,\n\t\t"coverage_floor": {\n\t\t\t"lines": 79,\n\t\t\t"statements": 70,\n\t\t\t"functions": 95,\n\t\t\t"branches": 60\n\t\t}\n\t}\n}\n';
    expect(raised_floor(text, reached)).toBe(text.replace("70", "79"));
  });
});

describe("a narrowed run", () => {
  it("is one that leaves out tests or code", () => {
    expect(narrowed_by([], { run: true, maxWorkers: 2, bail: 1, coverage: { enabled: true, reporter: ["text"] } })).toEqual([]);
    expect(narrowed_by(["tests/a.test.ts"], { testNamePattern: "x", coverage: { enabled: true, exclude: ["src/b.ts"] } })).toEqual(["tests/a.test.ts", "--testNamePattern", "--coverage.exclude"]);
  });
});

// ── The command ──────────────────────────────────────────────────────────────

const command = join(process.cwd(), "src/app/cli.ts");
// electron-vite asks for the Electron installed, which X-App has none of.
const environment = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:VITEST|TEST|NODE_ENV|NODE_V8_COVERAGE)/.test(name))), ELECTRON_MAJOR_VER: "45" };

function x_app_with(env: Record<string, string>, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [command, ...args], { cwd: folder, env: { ...environment, ...env }, encoding: "utf8" });
  return { status, output: stdout + stderr };
}

const x_app = (...args: string[]) => x_app_with({}, ...args);

// An app with the tools it installs, and a package in X-App's place whose modules do only what a test looks at.
function install(): void {
  const modules: Record<string, string> = {
    "index.js": "export const define_app = (manifest) => manifest;",
    "app/manifest_checks.js": 'import { existsSync } from "node:fs";\nexport const manifest_findings = async (app) => (existsSync("broken") ? [{ rule: "a/rule", message: app.id }] : []);',
    "app/manifest_app.js": "export const build_app = () => ({});\nexport const host_services = () => ({});\nexport const host_routes = () => ({});\nexport const call_tools = () => ({});",
    "app/server.js": 'export const run_server = async () => console.log("config:" + process.env.X_ONE_CONFIG + ": node_env:" + process.env.NODE_ENV + ":");',
    "app/daemon.js": "export const run_daemon = async () => {};",
    "app/seed.js": 'export const run_seed = () => console.log("node_env:" + process.env.NODE_ENV + ":");',
    "app/desktop.js": "export const run_desktop = () => {};",
    "app/preload.js": "export const run_preload = () => {};",
    "app/web/app_page.js": "export const render_app = () => {};",
    "app/web/manifest_page.js": "export const manifest_pages = () => ({});",
    "server/hash_password.js": "export const hash_password_command = async () => {};",
  };
  const x_app_folder = "node_modules/@x-tech-laboratories/x-app";
  for (const [file, text] of Object.entries(modules)) write(`${x_app_folder}/${file}`, text);
  write(`${x_app_folder}/app/desktop_config.js`, `export * from ${JSON.stringify(join(process.cwd(), "src/app/desktop_config.ts"))};`);
  write(`${x_app_folder}/package.json`, '{ "name": "@x-tech-laboratories/x-app", "version": "0.0.0", "type": "module", "exports": { ".": "./index.js", "./*": "./*.js" } }');
  for (const name of ["vitest", "@vitest", "vite", "electron-vite"]) symlinkSync(join(process.cwd(), "node_modules", name), join(folder, "node_modules", name));
  write("package.json", '{\n  "version": "1.0.0",\n  "type": "module"\n}\n');
  write("src/app.ts", `import { define_app } from "@x-tech-laboratories/x-app";
export default define_app({ id: "x-one", name: "X-One", description: "One", summary: "One.", instructions: "One.", data_name: "things", ports: { server: 7990, sync: 27991 }, server_example: "https://one.example.org", pages: {} });
`);
}

describe("x-app test", () => {
  beforeEach(install);

  it("runs the conformance checks of an app that has no test, and fails on a finding", () => {
    expect(x_app("test")).toMatchObject({ status: 0, output: expect.stringContaining("1 passed") });
    write("broken", "");
    expect(x_app("test")).toMatchObject({ status: 1, output: expect.stringContaining("a/rule") });
  }, 60_000);

  it("raises the floor after a whole run, whatever else it was given, and fails below it", () => {
    write("tests/conformance.test.ts", 'import { expect, it } from "vitest";\nimport app from "../src/app.ts";\nit("is named", () => expect(app.id).toBe("x-one"));\n');
    expect(x_app("test", "--coverage", "-t", "is named")).toMatchObject({ status: 0, output: expect.stringContaining("The coverage floor was not raised, since the run was narrowed by --testNamePattern.") });
    expect(x_app("test", "--coverage", "tests/conformance.test.ts").output).toContain("narrowed by tests/conformance.test.ts");
    expect(read("package.json")).not.toContain("coverage_floor");
    expect(x_app("test", "--coverage", "--maxWorkers=2")).toMatchObject({ status: 0, output: expect.stringContaining("Raised coverage_floor in package.json") });
    expect(read("package.json")).toContain('"coverage_floor": 99');

    write("src/more.ts", "export const more = (value: number) => (value > 1 ? 1 : 2);\n");
    expect(x_app("test", "--coverage")).toMatchObject({ status: 1, output: expect.stringContaining("does not meet global threshold (99%)") });
  }, 60_000);

  it("takes the app's own config, whose floor stays in it, and adds the conformance checks", () => {
    write("tests/own.test.ts", 'import { it } from "vitest";\nit("runs", () => {});\n');
    write("config/vitest.config.ts", 'export default { test: { include: ["tests/*.test.ts"], coverage: { include: ["src/**"], reporter: ["text"], thresholds: { autoUpdate: true, lines: 10 } } } };\n');
    expect(x_app("test", "--coverage")).toMatchObject({ status: 0, output: expect.stringContaining("2 passed") });
    expect(read("config/vitest.config.ts")).toContain("lines: 100");
    expect(read("package.json")).not.toContain("coverage_floor");
    expect(existsSync(join(folder, "coverage"))).toBe(false);
  }, 60_000);
});

describe("x-app dev server", () => {
  beforeEach(install);

  const start_in = (output: string) => /config:(?<config>.*?): node_env:(?<node_env>.*?):/.exec(output)?.groups as { config: string; node_env: string } | undefined;

  // The config file's name and the NODE_ENV the server was started with.
  const started_with = (env: Record<string, string> = {}) =>
    new Promise<{ config: string; node_env: string }>((found, failed) => {
      const child = spawn(process.execPath, [command, "dev", "server"], { cwd: folder, env: { ...environment, ...env } });
      let output = "";
      const heard = (text: Buffer) => {
        output += String(text);
        if (start_in(output)) child.kill("SIGTERM");
      };
      child.stdout.on("data", heard);
      child.stderr.on("data", heard);
      child.once("exit", () => {
        const start = start_in(output);
        if (start) found(start);
        else failed(new Error(output));
      });
    });

  it("starts on the config from the manifest, then the app's own file, then the one the variable names", async () => {
    expect((await started_with()).config).toBe("out/dev/server_config.json");
    expect(JSON.parse(read("out/dev/server_config.json"))).toMatchObject({ database: "dev-data/server/one.db" });
    write("config.example.json", "{}");
    expect((await started_with()).config).toBe("config.example.json");
    expect((await started_with({ X_ONE_CONFIG: "mine.json" })).config).toBe("mine.json");
  }, 60_000);

  it("runs the server with the NODE_ENV it was given, not the one its build used", async () => {
    expect((await started_with()).node_env).toBe("undefined");
    expect((await started_with({ NODE_ENV: "development" })).node_env).toBe("development");
  }, 60_000);
});

describe("x-app seed", () => {
  beforeEach(install);

  it("runs the seed with the NODE_ENV it was given, not the one its build used", () => {
    write("src/app.ts", read("src/app.ts").replace("pages: {}", "pages: {}, dev: { seed: () => {} }"));
    expect(x_app("seed", "one.db")).toMatchObject({ status: 0, output: expect.stringContaining("node_env:undefined:") });
    expect(x_app_with({ NODE_ENV: "development" }, "seed", "one.db")).toMatchObject({ status: 0, output: expect.stringContaining("node_env:development:") });
  }, 60_000);
});

describe("x-app build desktop", () => {
  beforeEach(install);

  it("draws the icon beside the window's code", () => {
    write("resources/icon.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"></svg>');
    expect(x_app("facts").status).toBe(0);
    expect(x_app("build", "desktop")).toMatchObject({ status: 0, output: expect.stringContaining("built in") });
    expect(existsSync(join(folder, "out/main/icon.png"))).toBe(true);
  }, 60_000);
});

describe("x-app build web", () => {
  beforeEach(install);

  // Text that only one of React's two builds has.
  const production_text = "Minified React error";
  const development_text = "Download the React DevTools";

  const built_page = () => readdirSync(join(folder, "out/web/assets")).filter((file) => file.endsWith(".js")).map((file) => read(`out/web/assets/${file}`)).join("\n");

  it("ships React's production build, unless NODE_ENV asks for the development one", () => {
    for (const name of ["react", "react-dom", "scheduler"]) symlinkSync(join(process.cwd(), "node_modules", name), join(folder, "node_modules", name));
    write("node_modules/@x-tech-laboratories/x-app/app/web/app_page.js", 'import { createRoot } from "react-dom/client";\nexport const render_app = () => createRoot(document.body).render("Hello");');
    expect(x_app("facts").status).toBe(0);

    expect(x_app("build", "web")).toMatchObject({ status: 0 });
    expect(built_page()).toContain(production_text);
    expect(built_page()).not.toContain(development_text);

    expect(x_app_with({ NODE_ENV: "development" }, "build", "web")).toMatchObject({ status: 0 });
    expect(built_page()).toContain(development_text);
  }, 60_000);
});
