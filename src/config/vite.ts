// The base app's Vite configs: the page for a browser, and the page for the phone app, built from src/web.

// ── Imports ──────────────────────────────────────────────────────────────────

import react from "@vitejs/plugin-react";
import type { Plugin, UserConfig } from "vite";

import { min_webview_version, webview_error_file, webview_error_page } from "./android_webview.ts";
import { build_stamp_plugin } from "./build_stamp.ts";
import { capacitor_stand_in } from "./capacitor.ts";

// ── Web ──────────────────────────────────────────────────────────────────────

export interface WebViteOptions {
  // The server's port, which the dev page's API calls go to; PORT overrides it.
  port: number;
}

// Where a page is built from, for one whose files X-App wrote; the app's own src/web unless set.
export interface PageFolders {
  root: string;
  public_folder: string;
  out_folder: string;
}

// React in a chunk of its own, which changes far less often than the app and so stays cached across its releases.
export const react_chunk = { name: "react", test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/ };

// semver's CommonJS files do nothing on load, so a page whose plugin host never runs leaves its 18 kB out.
export function has_side_effects(id: string): boolean {
  return !/[\\/]node_modules[\\/]semver[\\/]/.test(id);
}

// Added plugins' web sides are imported from data: URLs, so every app's page allows them, whatever its own policy says.
export function with_plugin_scripts(policy: string): string {
  const directives = policy.split(";").map((each) => each.trim()).filter(Boolean);
  const at = directives.findIndex((each) => each.split(/\s+/)[0] === "script-src");
  if (at < 0) return [...directives, "script-src 'self' data:"].join("; ");
  if (!directives[at]!.split(/\s+/).includes("data:")) directives[at] += " data:";
  return directives.join("; ");
}

export function allow_plugin_scripts(): Plugin {
  return {
    name: "x-app-plugin-scripts",
    transformIndexHtml: (html) => html.replace(/(http-equiv="Content-Security-Policy" content=")([^"]*)/, (_all, start: string, policy: string) => start + with_plugin_scripts(policy)),
  };
}

// The page for a browser, with relative paths so a proxy can serve it under a folder; the dev page reaches the API
// through the separately running server.
export function web_vite_config({ port }: WebViteOptions, folders?: PageFolders): UserConfig {
  const server = `http://127.0.0.1:${Number(process.env.PORT ?? port)}`;
  return {
    root: folders?.root ?? "src/web",
    ...(folders ? { publicDir: folders.public_folder } : {}),
    base: "./",
    plugins: [react(), capacitor_stand_in(), allow_plugin_scripts(), build_stamp_plugin()],
    build: {
      outDir: folders?.out_folder ?? "../../out/web",
      emptyOutDir: true,
      rolldownOptions: { output: { codeSplitting: { groups: [react_chunk] } }, treeshake: { moduleSideEffects: has_side_effects } },
    },
    // With the slash, so the page's own src/web/api.ts is served by Vite rather than sent to the server.
    server: { proxy: { "/api/": server, "/login": server } },
  };
}

// ── Android ──────────────────────────────────────────────────────────────────

// The phone runs SQLite as WebAssembly and syncs with a server elsewhere, which the browser page's policy forbids.
export const android_content_policy =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' data:; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https: http:";

function set_content_policy(): Plugin {
  return {
    name: "x-app-android-content-policy",
    transformIndexHtml: (html) => html.replace(/(http-equiv="Content-Security-Policy" content=")[^"]*/, `$1${android_content_policy}`),
  };
}

function add_webview_error_page(): Plugin {
  return {
    name: "x-app-webview-error-page",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: webview_error_file, source: webview_error_page() });
    },
  };
}

// The page for the Capacitor app, built into out/android with its own content policy.
export function android_vite_config(folders?: PageFolders): UserConfig {
  return {
    root: folders?.root ?? "src/web",
    ...(folders ? { publicDir: folders.public_folder } : {}),
    base: "./",
    mode: "android",
    plugins: [react(), set_content_policy(), build_stamp_plugin(), add_webview_error_page()],
    optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
    build: { target: `chrome${min_webview_version}`, outDir: folders?.out_folder ?? "../../out/android", emptyOutDir: true, rolldownOptions: { treeshake: { moduleSideEffects: has_side_effects } } },
  };
}
