// electron-vite's config for an app that is one manifest: its window, daemon, preload and page from the entries X-App
// wrote, each with its own part of the manifest. electron-vite reads its config from a file alone, so the build writes
// out/entries/electron.vite.config.js, which calls this.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { UserConfig } from "electron-vite";
import type { Plugin } from "vite";

import { render_png } from "../app_icons.ts";
import { built_icon } from "../config/built_icon.ts";
import { desktop_vite_config } from "../config/electron_vite.ts";
import { manifest_split } from "../config/manifest_split.ts";
import { entries_folder, own_desktop_icon, public_folder } from "./build.ts";

// ── The icon ─────────────────────────────────────────────────────────────────

// Draws resources/icon.svg beside the window's code, for the tray, the notices and the packages.
export function desktop_icon(app_folder: string): Plugin {
  return {
    name: "x-app-desktop-icon",
    generateBundle() {
      const drawing = join(app_folder, "resources/icon.svg");
      if (existsSync(join(app_folder, own_desktop_icon)) || !existsSync(drawing)) return;
      this.emitFile({ type: "asset", fileName: built_icon, source: render_png(readFileSync(drawing, "utf8"), 512) });
    },
  };
}

// ── Config ───────────────────────────────────────────────────────────────────

export function desktop_manifest_config(app_folder: string = process.cwd()): UserConfig {
  const entry = (name: string): string => join(app_folder, entries_folder, name);
  const { main, preload, renderer } = desktop_vite_config({ daemon: entry("daemon.js"), entries: { main: entry("window.js"), preload: entry("preload.js"), page: entry("page"), public_folder: public_folder(app_folder) } });
  return {
    main: { ...main, plugins: [...(main?.plugins ?? []), manifest_split(), desktop_icon(app_folder)] },
    preload: { ...preload, plugins: [...(preload?.plugins ?? []), manifest_split()] },
    renderer: {
      ...renderer,
      plugins: [...(renderer?.plugins ?? []), manifest_split({ is_page: true })],
      // Vite would keep its cache in the entries' folder, which every build empties.
      cacheDir: join(app_folder, "node_modules/.vite"),
      server: { fs: { allow: [app_folder] } },
      build: { ...renderer?.build, outDir: join(app_folder, "out/renderer"), emptyOutDir: true },
    },
  };
}
