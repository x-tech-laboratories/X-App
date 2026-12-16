// Plugins the owner adds: a .zip of a plugin folder, picked as a file or fetched from a web address. The zip itself is
// kept as a synced file, named by its hash, and a synced setting lists what was added, so every device the owner uses
// gets the same plugins; each device unpacks them into its plugins folder, where the folder loader finds them.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { strFromU8, unzipSync } from "fflate";

import { put_file, type SyncFileStore } from "./sync_files.ts";

// ── Records ──────────────────────────────────────────────────────────────────

// One added plugin as the synced setting keeps it.
export interface AddedPlugin {
  id: string;
  name: string;
  version: string;
  // The zip's synced file name, the sha256 of its bytes.
  file: string;
  // Where it was fetched from, when it came from a web address.
  url?: string;
}

export type AddedPlugins = Record<string, AddedPlugin>;

export function is_added_plugins(value: unknown): value is AddedPlugins {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.values(value).every((each) => {
    const plugin = each as AddedPlugin;
    return typeof plugin === "object" && plugin !== null && typeof plugin.id === "string" && typeof plugin.version === "string" && typeof plugin.file === "string";
  });
}

// ── Packages ─────────────────────────────────────────────────────────────────

export interface PluginPackage {
  id: string;
  name: string;
  version: string;
  // Every file by its path inside the plugin's folder.
  files: Record<string, Uint8Array>;
}

const largest_package = 50 * 1024 * 1024;

// Reads a plugin's zip: a package.json naming the plugin, with its x-plugin entries, at the top or inside one folder.
// Paths that would leave the folder are refused.
export function read_plugin_package(bytes: Uint8Array): PluginPackage {
  if (bytes.byteLength > largest_package) throw new Error("The plugin is larger than 50 MB.");
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new Error("That file is not a zip.");
  }
  const names = Object.keys(entries).filter((name) => !name.endsWith("/"));
  const manifest_path = names.filter((name) => name.endsWith("package.json")).sort((a, b) => a.length - b.length)[0];
  if (!manifest_path || manifest_path.split("/").length > 2) throw new Error("The zip has no package.json at its top.");
  const prefix = manifest_path.slice(0, manifest_path.length - "package.json".length);
  let manifest: { name?: unknown; version?: unknown; "x-plugin"?: unknown; display_name?: unknown };
  try {
    manifest = JSON.parse(strFromU8(entries[manifest_path]!)) as typeof manifest;
  } catch {
    throw new Error("Its package.json is not JSON.");
  }
  if (typeof manifest.name !== "string" || !/^[@a-z0-9][\w.@/-]*$/i.test(manifest.name)) throw new Error("Its package.json has no name.");
  if (typeof manifest.version !== "string") throw new Error("Its package.json has no version.");
  if (typeof manifest["x-plugin"] !== "object" || manifest["x-plugin"] === null) throw new Error("Its package.json names no x-plugin entries, so it is not a plugin.");
  const files: Record<string, Uint8Array> = {};
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const inner = name.slice(prefix.length);
    if (inner.startsWith("/") || inner.split("/").includes("..")) throw new Error(`It holds a path that leaves its folder: ${name}`);
    files[inner] = entries[name]!;
  }
  const display = typeof manifest.display_name === "string" ? manifest.display_name : manifest.name;
  return { id: manifest.name, name: display, version: manifest.version, files };
}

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

export function folder_name_of(id: string): string {
  return `added-${id.replace(/[^\w.-]+/g, "_")}`;
}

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
