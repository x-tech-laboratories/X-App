// The base app's electron-vite config: the desktop app's main process and daemon, its preload, and the page.

// ── Imports ──────────────────────────────────────────────────────────────────

import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { externalizeDepsPlugin, type UserConfig } from "electron-vite";

import { build_stamp_plugin } from "./build_stamp.ts";
import { capacitor_stand_in } from "./capacitor.ts";
import { allow_plugin_scripts } from "./vite.ts";

// ── Desktop ──────────────────────────────────────────────────────────────────

export interface DesktopViteOptions {
  // The daemon's entry, out/main/daemon.js beside the main process; src/daemon/main.ts unless set, null for none.
  daemon?: string | null;
  // The other entries, for an app whose entries X-App wrote; the app's own under src/ unless set.
  entries?: { main: string; preload: string; page: string; public_folder: string };
}

export function desktop_vite_config(options: DesktopViteOptions = {}): UserConfig {
  const { entries } = options;
  const page = resolve(entries?.page ?? "src/web");
  const daemon = options.daemon === undefined ? "src/daemon/main.ts" : options.daemon;
  return {
    main: {
      plugins: [externalizeDepsPlugin(), build_stamp_plugin()],
      build: { rollupOptions: { input: { index: resolve(entries?.main ?? "src/main/index.ts"), ...(daemon ? { daemon: resolve(daemon) } : {}) } } },
    },
    preload: {
      plugins: [externalizeDepsPlugin()],
      build: { rollupOptions: { input: { index: resolve(entries?.preload ?? "src/preload/index.ts") } } },
    },
    renderer: {
      root: page,
      ...(entries ? { publicDir: resolve(entries.public_folder) } : {}),
      plugins: [react(), capacitor_stand_in(), allow_plugin_scripts(), build_stamp_plugin()],
      build: { rollupOptions: { input: { index: resolve(page, "index.html") } } },
    },
  };
}
