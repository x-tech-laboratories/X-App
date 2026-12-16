import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { folder_file_store } from "../src/node_file_store.ts";
import { folder_name_of, plugin_installer, read_plugin_package, type AddedPlugins } from "../src/plugin_install.ts";
import { plugin_entries } from "../src/plugin_folder.ts";

function plugin_zip(version = "1.0.0", top = "letterboxd/"): Uint8Array {
  return zipSync({
    [`${top}package.json`]: strToU8(JSON.stringify({ name: "x-media-tracker.letterboxd", display_name: "Letterboxd", version, "x-plugin": { store: "dist/store.js" } })),
    [`${top}dist/store.js`]: strToU8(`export default { id: "x-media-tracker.letterboxd", name: "Letterboxd", version: "${version}", start() {} };`),
  });
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "x-app-plugins-"));
  let added: unknown = {};
  const installer = plugin_installer({
    folder: join(root, "plugins"),
    files: folder_file_store(join(root, "files")),
    read: () => added,
    write: (next) => { added = next; },
    fetch_bytes: async (url) => { if (url === "https://example.org/letterboxd.zip") return plugin_zip("2.0.0"); throw new Error("not found"); },
  });
  return { root, installer, added: () => added as AddedPlugins };
}

describe("plugin packages", () => {
  it("reads a plugin's zip whether its files sit at the top or inside one folder, and refuses what is not a plugin", () => {
    expect(read_plugin_package(plugin_zip("1.0.0", "")).id).toBe("x-media-tracker.letterboxd");
    expect(Object.keys(read_plugin_package(plugin_zip()).files).sort()).toEqual(["dist/store.js", "package.json"]);
    expect(() => read_plugin_package(strToU8("not a zip"))).toThrow("not a zip");
    expect(() => read_plugin_package(zipSync({ "package.json": strToU8(JSON.stringify({ name: "a", version: "1.0.0" })) }))).toThrow("no x-plugin");
  });
});

describe("plugin installer", () => {
  it("adds a plugin from its zip into the plugins folder where the loader finds it, lists it in the synced setting, and removes it", async () => {
    const { root, installer, added } = setup();
    const plugin = await installer.add_bytes(plugin_zip());
    expect(added()["x-media-tracker.letterboxd"]).toEqual(plugin);
    expect(plugin_entries(join(root, "plugins"), "store").entries.map((entry) => entry.name)).toEqual([folder_name_of(plugin.id)]);

    await installer.remove(plugin.id);
    expect(added()).toEqual({});
    expect(existsSync(join(root, "plugins", folder_name_of(plugin.id)))).toBe(false);
  });

  it("fetches a plugin from an https address, and updates the folder when a newer zip replaces it", async () => {
    const { root, installer } = setup();
    await installer.add_bytes(plugin_zip("1.0.0"));
    const plugin = await installer.add_url("https://example.org/letterboxd.zip");
    expect(plugin).toMatchObject({ version: "2.0.0", url: "https://example.org/letterboxd.zip" });
    expect(readFileSync(join(root, "plugins", folder_name_of(plugin.id), "dist/store.js"), "utf8")).toContain('"2.0.0"');
    await expect(installer.add_url("http://example.org/x.zip")).rejects.toThrow("https://");
  });

  it("unpacks on another device once sync brings the setting and the zip, and leaves folders it did not add alone", async () => {
    const first = setup();
    const plugin = await first.installer.add_bytes(plugin_zip());
    const other_root = mkdtempSync(join(tmpdir(), "x-app-plugins-"));
    const own = join(other_root, "plugins", "own-plugin");
    (await import("node:fs")).mkdirSync(own, { recursive: true });
    const other = plugin_installer({ folder: join(other_root, "plugins"), files: folder_file_store(join(first.root, "files")), read: () => first.added(), write: () => {} });
    expect(await other.materialise()).toBe(true);
    expect(existsSync(join(other_root, "plugins", folder_name_of(plugin.id), "package.json"))).toBe(true);
    expect(existsSync(own)).toBe(true);
    expect(await other.materialise()).toBe(false);
  });
});
