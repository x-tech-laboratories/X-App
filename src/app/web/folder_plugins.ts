// The web sides of the plugins in the host's plugins folder, added ones included, loaded into the app's page host:
// the server's in a browser and the profile's on the desktop; a phone has none.

// ── Imports ──────────────────────────────────────────────────────────────────

import * as React from "react";
import * as jsx_runtime from "react/jsx-runtime";

import { create_plugin_host, type PluginApi, type PluginHost } from "../../plugins.ts";
import { bridge_fetch_text, load_plugin_modules, share_modules } from "../../web/plugin_imports.ts";
import type { App } from "../define.ts";
import { plugin_installs_table_name, type PluginInstallMethods } from "../plugin_installs_table.ts";
import type { PageApi } from "../protocol.ts";
import { page_plugin_storage } from "./page.ts";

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

// Lists on the page the added plugins that only have a server side, such as an export format, so they too are turned
// off, set and removed there; they run beside the data, so here they do nothing.
export async function add_server_side_plugins<Api extends PluginApi>(host: PluginHost<Api>, api: Pick<PageApi, "tables">): Promise<void> {
  const installs = api.tables?.[plugin_installs_table_name] as unknown as Partial<PluginInstallMethods> | undefined;
  if (!installs?.list_added_plugins) return;
  try {
    const here = new Set(host.list().map((status) => status.manifest.id));
    for (const { id, name, version, manifest } of await installs.list_added_plugins()) {
      if (!here.has(id)) await host.add({ ...(manifest ?? { id, name, version }), start: () => undefined }, "added");
    }
  } catch (error) {
    console.warn("added plugins:", error);
  }
}

// ── Host ─────────────────────────────────────────────────────────────────────

// The host behind the Plugins page of an app with no plugins of its own: its import and export plugins and added ones.
export async function default_plugin_host(app: Pick<App, "id" | "version" | "plugin_kinds" | "transfer_plugins">): Promise<PluginHost> {
  const host = create_plugin_host({ app: { id: app.id, version: app.version }, kinds: [...app.plugin_kinds], storage: page_plugin_storage() });
  // Their formats run beside the data, so the page only lists them.
  for (const plugin of app.transfer_plugins) await host.add({ ...plugin, start: () => undefined, stop: () => undefined });
  return host;
}

const started = new WeakSet<object>();

// Starts the page's plugins once, those in the host's plugins folder included.
export async function start_page_plugins<Api extends PluginApi>(host: PluginHost<Api>, api: PageApi): Promise<void> {
  if (started.has(host)) return;
  started.add(host);
  await add_folder_plugins(host, api);
  await add_server_side_plugins(host, api);
  await host.start().catch((error: unknown) => console.error("The plugins could not start", error));
}
