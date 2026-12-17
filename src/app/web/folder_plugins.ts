// The web sides of the plugins in the host's plugins folder, added ones included, loaded into the app's page host:
// the server's in a browser and the profile's on the desktop; a phone has none.

// ── Imports ──────────────────────────────────────────────────────────────────

import * as React from "react";
import * as jsx_runtime from "react/jsx-runtime";

import type { PluginApi, PluginHost } from "../../plugins.ts";
import { bridge_fetch_text, load_plugin_modules, share_modules } from "../../web/plugin_imports.ts";
import type { PageApi } from "../protocol.ts";

// ── Loading ──────────────────────────────────────────────────────────────────

// Adds each folder plugin's web side to the host as an added plugin; a plugin that fails to load is reported and left out.
export async function add_folder_plugins<Api extends PluginApi>(host: PluginHost<Api>, api: Pick<PageApi, "plugin_base" | "read_plugin_file">): Promise<number> {
  const { plugin_base, read_plugin_file } = api;
  if (!plugin_base) return 0;
  share_modules({ react: React, "react/jsx-runtime": jsx_runtime });
  try {
    const index = `${plugin_base}index.json`;
    const loaded = read_plugin_file ? await load_plugin_modules<Api>(index, bridge_fetch_text(plugin_base, read_plugin_file)) : await load_plugin_modules<Api>(index);
    for (const problem of loaded.problems) console.warn(`plugin ${problem.name}: ${problem.problem}`);
    for (const plugin of loaded.plugins) await host.add(plugin, "added");
    return loaded.plugins.length;
  } catch (error) {
    console.warn("plugins folder:", error);
    return 0;
  }
}
