import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { define_app } from "../src/app/define.ts";
import { add_folder_transfer_plugins, with_plugin_installs } from "../src/app/plugin_installs.ts";
import { added_plugins_key, plugin_installs_table_name, plugins_changed_event, type PluginInstallMethods } from "../src/app/plugin_installs_table.ts";
import { no_services } from "../src/app/services.ts";
import { folder_file_store } from "../src/node_file_store.ts";
import { folder_name_of } from "../src/plugin_install.ts";
import { read_setting, settings_migration, write_setting } from "../src/settings.ts";
import { put_file } from "../src/sync_files.ts";
import { sample_app_options } from "./app/sample_app.ts";

function plugin_zip(): Uint8Array {
  return zipSync({
    "package.json": strToU8(JSON.stringify({ name: "x-sample.extra", version: "1.0.0", "x-plugin": { server: "dist/server.js" } })),
    "dist/server.js": strToU8("export default {};"),
  });
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "x-app-plugin-installs-"));
  const database = new DatabaseSync(":memory:");
  database.exec(settings_migration);
  const events: string[] = [];
  let reloads = 0;
  let writes = 0;
  const files = folder_file_store(join(root, "files"));
  const start = () => with_plugin_installs({ ...no_services, plugins_changed: () => void reloads++ }, {
    database: () => database, files, folder: join(root, "plugins"),
    wrote: () => void writes++,
    emit: (event) => void events.push(event),
  });
  return { root, database, files, events, start, reloads: () => reloads, writes: () => writes };
}

describe("an app that takes plugins", () => {
  it("gets the plugin_installs host table, the plugin settings, and synced files naming the added plugins' zips", () => {
    const app = define_app({ ...sample_app_options, plugin_kinds: [{ id: "importer", label: "Importers" }] });
    expect(app.host_tables[plugin_installs_table_name]?.hosts).toEqual(["server", "desktop"]);
    expect(app.bridges.host_tables[plugin_installs_table_name]).toBeDefined();
    expect(app.setting_defaults).toMatchObject({ plugins: {}, added_plugins: {} });
    const database = new DatabaseSync(":memory:");
    database.exec(settings_migration);
    write_setting(database, added_plugins_key, { a: { id: "a", name: "A", version: "1.0.0", file: "f".repeat(64) } });
    expect(app.synced_files?.folder).toBe("files");
    expect(app.synced_files?.referenced(database)).toEqual([{ name: "f".repeat(64), table: "settings", key: added_plugins_key }]);
  });

  it("hides the secrets of the plugins it ships in the plugins setting, and keeps them when written back hidden", () => {
    const manifests = [{ id: "x-sample.tmdb", name: "TMDB", version: "1.0.0", settings: [{ key: "key", label: "API key", type: "text" as const, default: "", secret: true }] }];
    const app = define_app({ ...sample_app_options, plugin_kinds: [{ id: "catalog", label: "Catalogues" }], plugin_manifests: manifests });
    const database = new DatabaseSync(":memory:");
    database.exec(settings_migration);
    const methods = app.settings_store.methods;
    methods.set_setting(database, "plugins", { "x-sample.tmdb": { enabled: true, settings: { key: "abc" } } });
    const shown = methods.get_settings(database).plugins as Record<string, { settings: Record<string, unknown> }>;
    expect(shown["x-sample.tmdb"]!.settings.key).not.toBe("abc");
    methods.set_setting(database, "plugins", shown);
    expect((read_setting(database, "plugins") as typeof shown)["x-sample.tmdb"]!.settings.key).toBe("abc");
  });

  it("keeps an app's own plugins setting", () => {
    expect(() => define_app({ ...sample_app_options, plugin_kinds: [{ id: "catalog", label: "Catalogues" }], settings: { plugins: { default: { a: {} } } } })).not.toThrow();
  });

  it("gives an app that declares no plugin kinds added plugins too, for its import and export plugins", () => {
    const app = define_app(sample_app_options);
    expect(app.host_tables[plugin_installs_table_name]).toBeDefined();
    expect(app.synced_files?.folder).toBe("files");
  });
});

describe("plugin installs on a host", () => {
  it("adds a plugin from its zip, tells the services and pages, and removes it", async () => {
    const { root, database, events, start, reloads, writes } = setup();
    const services = await start();
    const methods = services.tables![plugin_installs_table_name]!.methods as PluginInstallMethods;
    const added = await methods.add_plugin_file("extra.zip", Buffer.from(plugin_zip()).toString("base64"));
    expect(added.id).toBe("x-sample.extra");
    expect(await methods.list_added_plugins()).toEqual([added]);
    expect(Object.keys(read_setting(database, added_plugins_key) as object)).toEqual(["x-sample.extra"]);
    expect(existsSync(join(root, "plugins", folder_name_of(added.id), "dist/server.js"))).toBe(true);
    expect(events).toEqual([plugins_changed_event]);
    expect(reloads()).toBe(1);
    expect(writes()).toBe(1);
    await methods.remove_added_plugin(added.id);
    expect(existsSync(join(root, "plugins", folder_name_of(added.id)))).toBe(false);
    expect(await methods.list_added_plugins()).toEqual([]);
  });

  it("puts an added export plugin to use at once, says what it is, and drops its format once removed", async () => {
    const { root, files } = setup();
    const database = new DatabaseSync(":memory:");
    const app = define_app(sample_app_options);
    app.open_store(database);
    const api = app.bind_methods(() => database, () => undefined);
    const formats = async () => (await api.list_transfer_formats())[0]!.exports.map((format) => format.id);
    const folder = join(root, "plugins");
    const services = await with_plugin_installs(no_services, { database: () => database, files, folder, wrote: () => undefined, emit: () => undefined, load: (reload) => add_folder_transfer_plugins(app, folder, { reload }) });
    const methods = services.tables![plugin_installs_table_name]!.methods as PluginInstallMethods;
    const zip = (version: string, format: string) => Buffer.from(zipSync({
      "package.json": strToU8(JSON.stringify({ name: "x-sample.upper", version, type: "module", "x-plugin": { server: "server.js" } })),
      "server.js": strToU8(`export default { id: "x-sample.upper", name: "Upper case", version: "${version}", kind: "export", start(context) { context.provide("export_format", "${format}", { catalogue: "notes", label: "Upper", extension: "txt", media_type: "text/plain", write: () => "" }); } };`),
    })).toString("base64");

    await methods.add_plugin_file("upper.zip", zip("1.0.0", "upper"));
    expect(await formats()).toEqual(["json", "csv", "upper"]);
    expect((await methods.list_added_plugins())[0]!.manifest).toEqual({ id: "x-sample.upper", name: "Upper case", version: "1.0.0", kind: "export" });

    await methods.add_plugin_file("upper.zip", zip("1.0.10", "upper_two"));
    expect(await formats()).toEqual(["json", "csv", "upper_two"]);

    await methods.remove_added_plugin("x-sample.upper");
    expect(await formats()).toEqual(["json", "csv"]);
  });

  it("unpacks a plugin another device added once sync brings its setting and zip", async () => {
    const { root, database, files, events, start } = setup();
    const services = await start();
    const bytes = plugin_zip();
    const file = await put_file(files, bytes);
    write_setting(database, added_plugins_key, { "x-sample.extra": { id: "x-sample.extra", name: "x-sample.extra", version: "1.0.0", file } });
    services.after_remote_change!();
    await new Promise((done) => setTimeout(done, 20));
    expect(existsSync(join(root, "plugins", folder_name_of("x-sample.extra"), "package.json"))).toBe(true);
    expect(events).toEqual([plugins_changed_event]);
  });
});
