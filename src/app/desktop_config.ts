// electron-vite's config for an app that is one manifest: its window, daemon, preload and page from the entries X-App
// wrote, each with its own part of the manifest. electron-vite reads its config from a file alone, so the build writes
// out/entries/electron.vite.config.js, which calls this.

// ── Imports ──────────────────────────────────────────────────────────────────

import { join } from "node:path";

import type { UserConfig } from "electron-vite";

import { desktop_vite_config } from "../config/electron_vite.ts";
import { manifest_split } from "../config/manifest_split.ts";
import { entries_folder, public_folder } from "./build.ts";

// ── Config ───────────────────────────────────────────────────────────────────

export function desktop_manifest_config(app_folder: string = process.cwd()): UserConfig {
  const entry = (name: string): string => join(app_folder, entries_folder, name);
  const { main, preload, renderer } = desktop_vite_config({ daemon: entry("daemon.js"), entries: { main: entry("window.js"), preload: entry("preload.js"), page: entry("page"), public_folder: public_folder(app_folder) } });
  return {
    main: { ...main, plugins: [...(main?.plugins ?? []), manifest_split()] },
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
