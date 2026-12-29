// Pure-JS reader for plugin .zip packages and the synced added_plugins setting, usable on both Node hosts and phones.

import { strFromU8, unzipSync } from "fflate";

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

export function folder_name_of(id: string): string {
  return `added-${id.replace(/[^\w.-]+/g, "_")}`;
}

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

// The plugin's web entry path inside its package, normalised without a leading "./", or undefined when it has none.
export function web_entry_of(pkg: PluginPackage): string | undefined {
  const raw = pkg.files["package.json"];
  if (!raw) return undefined;
  let manifest: { "x-plugin"?: { web?: unknown } };
  try {
    manifest = JSON.parse(strFromU8(raw)) as typeof manifest;
  } catch {
    return undefined;
  }
  const web = manifest["x-plugin"]?.web;
  if (typeof web !== "string" || !web) return undefined;
  const normalised = web.replace(/^\.\//, "");
  if (normalised.startsWith("/") || normalised.split("/").includes("..")) return undefined;
  return normalised;
}
