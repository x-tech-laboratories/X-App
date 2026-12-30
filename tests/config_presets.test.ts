import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build, type Plugin } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { min_webview_version, webview_error_file } from "../src/config/android_webview.ts";
import { capacitor_stand_in, has_package } from "../src/config/capacitor.ts";
import { desktop_vite_config } from "../src/config/electron_vite.ts";
import { allow_plugin_scripts, android_content_policy, android_vite_config, has_side_effects, react_chunk, web_vite_config, with_plugin_scripts } from "../src/config/vite.ts";
import { coverage_ratchet, vitest_config } from "../src/config/vitest.ts";

afterEach(() => vi.unstubAllEnvs());

// ============================================================================
// Vite
// ============================================================================

describe("vite presets", () => {
  it("builds the browser's page from src/web into out/web, its dev API sent to the server's port", () => {
    const config = web_vite_config({ port: 7740 });

    expect(config).toMatchObject({ root: "src/web", base: "./", build: { outDir: "../../out/web" } });
    expect(config.server?.proxy).toEqual({ "/api/": "http://127.0.0.1:7740", "/login": "http://127.0.0.1:7740" });
  });

  it("puts React in a chunk of its own", () => {
    expect(web_vite_config({ port: 7740 }).build?.rolldownOptions).toMatchObject({ output: { codeSplitting: { groups: [react_chunk] } } });
    expect(["/a/node_modules/react/index.js", "C:\\a\\node_modules\\react-dom\\client.js", "/a/node_modules/scheduler/index.js"].every((path) => react_chunk.test.test(path))).toBe(true);
    expect(["/a/node_modules/react-router/index.js", "/a/src/web/react/table.tsx"].some((path) => react_chunk.test.test(path))).toBe(false);
  });

  it("lets an unused semver fall out of the page", () => {
    expect(web_vite_config({ port: 7740 }).build?.rolldownOptions?.treeshake).toEqual({ moduleSideEffects: has_side_effects });
    expect(has_side_effects("/a/node_modules/semver/functions/satisfies.js")).toBe(false);
    expect(has_side_effects("/a/node_modules/semver-utils/index.js")).toBe(true);
    expect(has_side_effects("/a/src/web/main.tsx")).toBe(true);
  });

  it("sends the dev API to the port PORT names", () => {
    vi.stubEnv("PORT", "9000");
    expect(web_vite_config({ port: 7740 }).server?.proxy).toMatchObject({ "/api/": "http://127.0.0.1:9000" });
  });

  it("stands in for Capacitor in an app that lacks it, and leaves an app that has it to the real one", () => {
    const without = mkdtempSync(join(tmpdir(), "x-app-no-capacitor-"));
    writeFileSync(join(without, "package.json"), "{}");
    const stand_in = capacitor_stand_in(without);
    const resolve_id = stand_in.resolveId as (source: string) => string | null;
    const load = stand_in.load as (id: string) => string | null;

    const core = resolve_id("@capacitor/core")!;

    expect(core).toContain("@capacitor/core");
    expect(load(core)).toContain("export function registerPlugin");
    expect(load(resolve_id("@capacitor/app")!)).toContain("export const App");
    expect(resolve_id("react")).toBeNull();
    expect(load("react")).toBeNull();
    expect((capacitor_stand_in().resolveId as (source: string) => string | null)("@capacitor/core")).toBeNull();
    expect(has_package(process.cwd(), "@capacitor/core")).toBe(true);
    expect((capacitor_stand_in(process.cwd()).resolveId as (source: string) => string | null)("@capacitor/core")).toBeNull();
    expect((web_vite_config({ port: 7740 }).plugins as Plugin[]).map((plugin) => plugin.name)).toContain("x-app-capacitor-stand-in");
  });

  it("lets every page import the plugins its owner adds, keeping the rest of its policy", () => {
    expect(with_plugin_scripts("default-src 'self'; img-src https:")).toBe("default-src 'self'; img-src https:; script-src 'self' data:");
    expect(with_plugin_scripts("script-src 'self' 'unsafe-eval'; img-src data:")).toBe("script-src 'self' 'unsafe-eval' data:; img-src data:");
    expect(with_plugin_scripts("script-src 'self' data:")).toBe("script-src 'self' data:");
    const page = '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'" />';
    expect((allow_plugin_scripts().transformIndexHtml as (html: string) => string)(page)).toBe('<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\' data:" />');
    for (const plugins of [web_vite_config({ port: 7740 }).plugins, desktop_vite_config().renderer?.plugins]) expect((plugins as Plugin[]).map((plugin) => plugin.name)).toContain("x-app-plugin-scripts");
  });

  it("builds the phone's page into out/android with a content policy that lets SQLite and sync run", () => {
    const config = android_vite_config();
    const policy = (config.plugins as Plugin[]).find((plugin) => plugin.name === "x-app-android-content-policy")!;
    const page = '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'" />';

    const rewritten = (policy.transformIndexHtml as (html: string) => string)(page);

    expect(config).toMatchObject({ mode: "android", build: { outDir: "../../out/android" } });
    expect(rewritten).toContain(android_content_policy);
    expect(android_content_policy).toContain("'wasm-unsafe-eval'");
  });

  it("builds the phone's page for the oldest WebView it opens on, with the error page beside it and beside no other", async () => {
    const root = mkdtempSync(join(tmpdir(), "x-app-page-"));
    writeFileSync(join(root, "index.html"), "<!doctype html><title>One</title>");
    const folders = (out: string) => ({ root, public_folder: join(root, "public"), out_folder: join(root, out) });
    const phone_config = android_vite_config(folders("android"));

    await build({ ...phone_config, configFile: false, logLevel: "warn" });
    await build({ ...web_vite_config({ port: 7740 }, folders("web")), configFile: false, logLevel: "warn" });

    expect(phone_config.build?.target).toBe(`chrome${min_webview_version}`);
    expect(readdirSync(join(root, "android"))).toEqual(expect.arrayContaining(["index.html", webview_error_file]));
    expect(readdirSync(join(root, "web"))).not.toContain(webview_error_file);
    const page = readFileSync(join(root, "android", webview_error_file), "utf8");
    expect(page).toContain(`Android System WebView ${min_webview_version} or newer`);
    expect(page).not.toContain("<script");
    rmSync(root, { recursive: true });
  });
});

// ============================================================================
// electron-vite
// ============================================================================

describe("electron-vite preset", () => {
  it("builds the window, the daemon beside it, the preload and the page", () => {
    const config = desktop_vite_config();

    expect(config.main?.build?.rollupOptions?.input).toEqual({ index: resolve("src/main/index.ts"), daemon: resolve("src/daemon/main.ts") });
    expect(config.preload?.build?.rollupOptions?.input).toEqual({ index: resolve("src/preload/index.ts") });
    expect(config.renderer?.root).toBe(resolve("src/web"));
  });

  it("leaves the daemon out of an app that has none", () => {
    expect(desktop_vite_config({ daemon: null }).main?.build?.rollupOptions?.input).toEqual({ index: resolve("src/main/index.ts") });
  });
});

// ============================================================================
// Vitest and TypeScript
// ============================================================================

describe("vitest preset", () => {
  it("runs tests/ in UTC and reports coverage of src/ to the terminal only", () => {
    const config = vitest_config();

    expect(process.env.TZ).toBe("UTC");
    expect(config.test?.include).toEqual(["tests/**/*.test.ts", "tests/**/*.test.tsx"]);
    expect(config.test?.coverage).toMatchObject({ provider: "v8", include: ["src/**/*.{ts,tsx}"], reporter: ["text"] });
  });

  it("raises the coverage floor only once a run beats it by two points, to one below the run, and never lowers it", () => {
    expect(vitest_config().test?.coverage?.thresholds?.autoUpdate).toBe(coverage_ratchet);
    expect(coverage_ratchet(81.9, 81)).toBe(81);
    expect(coverage_ratchet(82.1, 81)).toBe(81);
    expect(coverage_ratchet(83, 81)).toBe(82);
    expect(coverage_ratchet(90.4, 0)).toBe(89);
    expect(coverage_ratchet(100, 99.5)).toBe(99.5);
  });

  it("runs the base app's page through Vite, since it imports Halon's stylesheets", () => {
    const inline = vitest_config().test?.server?.deps?.inline as RegExp[];

    expect(inline.some((pattern) => pattern.test("node_modules/@x-tech-laboratories/x-app/dist/app/web/app_page.js"))).toBe(true);
    expect(inline.some((pattern) => pattern.test("node_modules/@x-tech-laboratories/x-app/dist/units.js"))).toBe(false);
  });
});

describe("tsconfig presets", () => {
  const read = (name: string) => JSON.parse(readFileSync(resolve("config/tsconfig", name), "utf8")) as { extends?: string; compilerOptions: Record<string, unknown> };

  it("hold the standard's strict flags once, which every target extends", () => {
    expect(read("base.json").compilerOptions).toMatchObject({ strict: true, allowImportingTsExtensions: true, verbatimModuleSyntax: true, erasableSyntaxOnly: true, noEmit: true });
    for (const target of ["node.json", "web.json", "tests.json"]) expect(read(target).extends).toBe("./base.json");
    expect(read("web.json").compilerOptions).toMatchObject({ jsx: "react-jsx", types: ["vite/client"] });
    expect(read("node.json").compilerOptions).toMatchObject({ types: ["node"] });
  });
});
