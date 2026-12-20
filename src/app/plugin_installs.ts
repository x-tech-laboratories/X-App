// The plugins the owner adds, as every host answers them: an app that declares plugin_kinds gets the plugin_installs
// host table, its added plugins kept in the synced added_plugins setting with their zips in the synced files, and each
// host unpacking them into its plugins folder at start and whenever sync brings a change.

// ── Imports ──────────────────────────────────────────────────────────────────

import { load_plugin_folder } from "../plugin_folder.ts";
import { plugin_installer } from "../plugin_install.ts";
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
  const changed = (): void => {
    services.plugins_changed?.();
    options.emit(plugins_changed_event, null);
  };
  const level = async (): Promise<void> => {
    try {
      if (await installer.materialise()) changed();
    } catch (error) {
      console.error(`plugins: ${(error as Error).message}`);
    }
  };
  await level();
  const methods: PluginInstallMethods = {
    list_added_plugins: async () => Object.values(await installer.list()),
    add_plugin_from_url: async (url) => {
      const added = await installer.add_url(url);
      changed();
      return added;
    },
    add_plugin_file: async (_name, base64) => {
      const added = await installer.add_bytes(bytes_of(base64));
      changed();
      return added;
    },
    remove_added_plugin: async (id) => {
      await installer.remove(id);
      changed();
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

// The import and export plugins in the host's plugins folder, their server side, added to the app's; a broken one is left out.
export async function add_folder_transfer_plugins(app: { add_transfer_plugins: (plugins: readonly TransferPlugin[]) => Promise<void> }, folder: string | null): Promise<void> {
  if (!folder) return;
  const loaded = await load_plugin_folder<TransferPluginApi>(folder, "server");
  for (const problem of loaded.problems) console.error(`plugin ${problem.name}: ${problem.problem}`);
  await app.add_transfer_plugins(loaded.plugins.filter((plugin) => plugin.kind === "import" || plugin.kind === "export"));
}
