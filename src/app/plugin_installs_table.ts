// The plugin_installs host table an app that declares plugin_kinds answers, and the synced settings it keeps, apart
// from the host's own work so the page can import them.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { AddedPlugin } from "../plugin_install.ts";
import type { PluginManifest } from "../plugins.ts";
import { read_setting } from "../settings.ts";
import type { SqlDatabase } from "../sql.ts";
import type { FileReference } from "../sync_files.ts";
import type { HostTable } from "./define.ts";

// ── Table ────────────────────────────────────────────────────────────────────

// The synced setting the plugins' on/off and settings are kept in, and the one listing the added plugins.
export const plugins_key = "plugins";
export const added_plugins_key = "added_plugins";
export const plugin_installs_table_name = "plugin_installs";
// The event every page hears once a host's plugins folder changed, so it loads its plugins again.
export const plugins_changed_event = "plugins_changed";

// An added plugin as a host lists it, with what its server side says of itself once loaded there.
export interface ListedPlugin extends AddedPlugin {
  manifest?: PluginManifest;
}

export interface PluginInstallMethods {
  list_added_plugins: () => Promise<ListedPlugin[]>;
  add_plugin_from_url: (url: string) => Promise<AddedPlugin>;
  add_plugin_file: (name: string, base64: string) => Promise<AddedPlugin>;
  remove_added_plugin: (id: string) => Promise<void>;
}

const text = { type: "string" } as const;

export const plugin_installs_table: HostTable<PluginInstallMethods> = {
  hosts: ["server", "desktop"],
  network: "admin",
  api: {
    list_added_plugins: { description: "Lists the plugins the owner added, each with its id, name, version and where it came from.", params: [] },
    add_plugin_from_url: { description: "Adds a plugin from the .zip at an https web address, on every device the owner uses.", params: [{ name: "url", schema: text }], page_only: true },
    add_plugin_file: { description: "Adds a plugin from a .zip sent in base64, on every device the owner uses.", params: [{ name: "name", schema: text }, { name: "base64", schema: text }], page_only: true },
    remove_added_plugin: { description: "Removes an added plugin from every device the owner uses.", params: [{ name: "id", schema: text }], destructive: true, page_only: true },
  },
};

// The synced files the added plugins' zips are kept in, so sync carries them to peers allowed the settings row naming them.
export function added_plugin_files(database: SqlDatabase): FileReference[] {
  const added = read_setting(database, added_plugins_key);
  if (typeof added !== "object" || added === null) return [];
  return Object.values(added as Record<string, Partial<AddedPlugin>>).flatMap((plugin) => (typeof plugin?.file === "string" ? [{ name: plugin.file, table: "settings", key: added_plugins_key }] : []));
}

