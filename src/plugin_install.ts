// Plugins the owner adds: a .zip of a plugin folder, picked as a file or fetched from a web address. The zip itself is
// kept as a synced file, named by its hash, and a synced setting lists what was added, so every device the owner uses
// gets the same plugins; each device unpacks them into its plugins folder, where the folder loader finds them.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

import { folder_name_of, is_added_plugins, read_plugin_package, type AddedPlugin, type AddedPlugins } from "./plugin_package.ts";
import { put_file, type SyncFileStore } from "./sync_files.ts";

export { folder_name_of, is_added_plugins, read_plugin_package, type AddedPlugin, type AddedPlugins, type PluginPackage } from "./plugin_package.ts";

// ── Installer ────────────────────────────────────────────────────────────────

export interface PluginInstallerOptions {
  // The plugins folder the loader reads; added plugins are unpacked into subfolders of it marked as added.
  folder: string;
  // The synced files the zips are kept in.
  files: SyncFileStore;
  read: () => unknown | Promise<unknown>;
  write: (added: AddedPlugins) => void | Promise<void>;
  // Fetches a web address's bytes; the global fetch unless given.
  fetch_bytes?: (url: string) => Promise<Uint8Array>;
}

export interface PluginInstaller {
  add_bytes(bytes: Uint8Array, url?: string): Promise<AddedPlugin>;
  add_url(url: string): Promise<AddedPlugin>;
  remove(id: string): Promise<void>;
  // Unpacks every added plugin this device lacks and removes the folders of ones no longer added; true when it changed any.
  materialise(): Promise<boolean>;
  list(): Promise<AddedPlugins>;
}

// The file in an added plugin's folder saying which zip it came from, so only added folders are ever removed.
const added_marker = ".x-added";

async function default_fetch(url: string): Promise<Uint8Array> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} answered ${answer.status}.`);
  return new Uint8Array(await answer.arrayBuffer());
}

export function plugin_installer({ folder, files, read, write, fetch_bytes = default_fetch }: PluginInstallerOptions): PluginInstaller {
  const list = async (): Promise<AddedPlugins> => {
    const value = await read();
    return is_added_plugins(value) ? value : {};
  };

  async function materialise(): Promise<boolean> {
    const added = await list();
    let changed = false;
    mkdirSync(folder, { recursive: true });
    for (const plugin of Object.values(added)) {
      const target = join(folder, folder_name_of(plugin.id));
      const marker = join(target, added_marker);
      if (existsSync(marker) && readFileSync(marker, "utf8") === plugin.file) continue;
      const bytes = await files.read(plugin.file);
      // Its zip has not reached this device yet; sync brings it, and the next pass unpacks it.
      if (!bytes) continue;
      const unpacked = read_plugin_package(bytes);
      rmSync(target, { recursive: true, force: true });
      const root = resolve(target);
      for (const [path, content] of Object.entries(unpacked.files)) {
        const file = resolve(target, path);
        if (!file.startsWith(root + sep)) continue;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
      writeFileSync(marker, plugin.file);
      changed = true;
    }
    const wanted = new Set(Object.values(added).map((plugin) => folder_name_of(plugin.id)));
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      if (!item.isDirectory() || wanted.has(item.name) || !existsSync(join(folder, item.name, added_marker))) continue;
      rmSync(join(folder, item.name), { recursive: true, force: true });
      changed = true;
    }
    return changed;
  }

  async function add_bytes(bytes: Uint8Array, url?: string): Promise<AddedPlugin> {
    const unpacked = read_plugin_package(bytes);
    const file = await put_file(files, bytes);
    const plugin: AddedPlugin = { id: unpacked.id, name: unpacked.name, version: unpacked.version, file, ...(url ? { url } : {}) };
    await write({ ...(await list()), [plugin.id]: plugin });
    await materialise();
    return plugin;
  }

  return {
    add_bytes,
    add_url: async (url) => {
      if (!/^https:\/\//i.test(url)) throw new Error("A plugin's web address must start with https://.");
      return add_bytes(await fetch_bytes(url), url);
    },
    remove: async (id) => {
      const { [id]: _gone, ...rest } = await list();
      await write(rest);
      await materialise();
    },
    materialise,
    list,
  };
}
