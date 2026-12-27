// The plugins the owner adds, as every host answers them: an app that declares plugin_kinds gets the plugin_installs
// host table, its added plugins kept in the synced added_plugins setting with their zips in the synced files, and each
// host unpacking them into its plugins folder at start and whenever sync brings a change.

// ── Imports ──────────────────────────────────────────────────────────────────

import { load_plugin_folder } from "../plugin_folder.ts";
import { plugin_installer } from "../plugin_install.ts";
import type { PluginManifest } from "../plugins.ts";
import type { TransferPlugin, TransferPluginApi } from "../transfer_plugins.ts";
import { read_setting, write_setting } from "../settings.ts";
import type { SqlDatabase } from "../sql.ts";
import type { SyncFileStore } from "../sync_files.ts";
import { added_plugins_key, plugin_installs_table_name, plugins_changed_event, type PluginInstallMethods } from "./plugin_installs_table.ts";
import type { HostServices } from "./services.ts";

// ── Host ─────────────────────────────────────────────────────────────────────

export interface PluginInstallsOptions {
  database: () => SqlDatabase;
  files: SyncFileStore;
  // The host's plugins folder, where the folder loader finds them.
  folder: string;
  // After the setting was written: the features catch up and every page hears of it.
  wrote: () => void;
  emit: (event: string, data: unknown) => void;
  fetch_bytes?: (url: string) => Promise<Uint8Array>;
  // Loads the folder's server sides, afresh after a change, and gives what each says of itself.
  load?: (reload: boolean) => Promise<PluginManifest[]>;
}

function bytes_of(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

// The app's services with the plugin_installs table beside their own, the plugins folder brought level now and after
// every change sync brings, and the services and pages told when it changed.
export async function with_plugin_installs(services: HostServices, options: PluginInstallsOptions): Promise<HostServices> {
  const installer = plugin_installer({
    folder: options.folder,
    files: options.files,
    read: () => read_setting(options.database(), added_plugins_key),
    write: (added) => {
      write_setting(options.database(), added_plugins_key, added);
      options.wrote();
    },
    ...(options.fetch_bytes ? { fetch_bytes: options.fetch_bytes } : {}),
  });
  let manifests = new Map<string, PluginManifest>();
  const load = async (reload: boolean): Promise<void> => {
    manifests = new Map(((await options.load?.(reload)) ?? []).map((manifest) => [manifest.id, manifest]));
  };
  // Loaded before the pages hear of it, so what they ask for next is already there.
  const changed = async (): Promise<void> => {
    await load(true);
    services.plugins_changed?.();
    options.emit(plugins_changed_event, null);
  };
  const level = async (): Promise<void> => {
    try {
      if (await installer.materialise()) await changed();
    } catch (error) {
      console.error(`plugins: ${(error as Error).message}`);
    }
  };
  await load(false);
  await level();
  const methods: PluginInstallMethods = {
    list_added_plugins: async () => Object.values(await installer.list()).map((plugin) => {
      const manifest = manifests.get(plugin.id);
      return manifest ? { ...plugin, manifest } : plugin;
    }),
    add_plugin_from_url: async (url) => {
      const added = await installer.add_url(url);
      await changed();
      return added;
    },
    add_plugin_file: async (_name, base64) => {
      const added = await installer.add_bytes(bytes_of(base64));
      await changed();
      return added;
    },
    remove_added_plugin: async (id) => {
      await installer.remove(id);
      await changed();
    },
  };
  return {
    ...services,
    tables: { ...services.tables, [plugin_installs_table_name]: { methods } },
    after_remote_change: () => {
      services.after_remote_change?.();
      void level();
    },
    after_restore: async () => {
      await services.after_restore?.();
      await level();
    },
  };
}

// Gives the app the import and export plugins in the host's plugins folder, their server side, and answers what every
// plugin there says of itself; a broken one is left out.
export async function add_folder_transfer_plugins(app: { set_added_transfer_plugins: (plugins: readonly TransferPlugin[]) => Promise<void> }, folder: string | null, options: { reload?: boolean } = {}): Promise<PluginManifest[]> {
  if (!folder) return [];
  const loaded = await load_plugin_folder<TransferPluginApi>(folder, "server", options);
  for (const problem of loaded.problems) console.error(`plugin ${problem.name}: ${problem.problem}`);
  await app.set_added_transfer_plugins(loaded.plugins.filter((plugin) => plugin.kind === "import" || plugin.kind === "export"));
  return loaded.plugins.map(({ start: _start, stop: _stop, ...manifest }) => manifest);
}
