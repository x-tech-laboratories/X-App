import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { define_app } from "../src/app/define.ts";
import { add_folder_transfer_plugins } from "../src/app/plugin_installs.ts";
import { define_transfer_plugin } from "../src/transfer_plugins.ts";
import { sample_app_options } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

// Notes as plain lines, "id: title", out and in.
const lines = define_transfer_plugin({
  id: "x-sample.lines", name: "Lines", version: "1.0.0", kind: "export",
  start(context) {
    context.provide("export_format", "lines", {
      catalogue: "notes", label: "Lines", description: "One note a line.", extension: "txt", media_type: "text/plain",
      write: (tables) => (tables.notes ?? []).map((note) => `${String(note.id)}: ${String(note.title)}`).join("\n"),
    });
    context.provide("import_format", "lines", {
      catalogue: "notes", label: "Lines", extensions: ["txt"], media_type: "text/plain",
      read: (file) => ({ notes: String(file).split("\n").filter(Boolean).map((line) => ({ id: line.split(": ")[0], title: line.split(": ")[1] })) }),
    });
    // A plugin may not take a built-in format's id.
    context.provide("export_format", "json", { catalogue: "notes", label: "Not JSON", extension: "x", media_type: "text/plain", write: () => "" });
  },
});

const app = define_app({ ...sample_app_options, transfer_plugins: [lines] });

function calls() {
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  return app.bind_methods(() => database, () => undefined);
}

// ============================================================================
// Plugins
// ============================================================================

describe("import and export plugins", () => {
  it("are kinds every app takes, with the Plugins section's setting and table", () => {
    expect(app.plugin_kinds.map((kind) => kind.id)).toEqual(["export", "import"]);
    expect(app.host_tables).toHaveProperty("plugin_installs");
    expect(app.settings_store.specs).toHaveProperty("plugins");
  });

  it("list their formats after JSON and CSV, a built-in id kept for the built-in format", async () => {
    const formats = (await calls().list_transfer_formats())[0]!;
    expect(formats.exports.map((format) => format.id)).toEqual(["json", "csv", "lines"]);
    expect(formats.exports[0]!.label).toBe("JSON");
    expect(formats.imports.map((format) => format.id)).toEqual(["json", "csv", "lines"]);
  });

  it("export a catalogue in their format", async () => {
    const api = calls();
    const id = api.add_note("Milk");
    expect(await api.export_catalogue("notes", "lines")).toEqual({ name: expect.stringMatching(/^x-sample-notes-.*\.txt$/), media_type: "text/plain", text: `${id}: Milk` });
  });

  it("import through the same steps as JSON: a preview, and a refusal while rows differ", async () => {
    const api = calls();
    const id = api.add_note("Milk");
    const file = `${id}: Oat milk\nn-2: Eggs`;
    expect(await api.get_import_preview("notes", "lines", file)).toMatchObject({ added: 1, unchanged: 0, differing: [{ key: id }] });
    await expect(api.import_catalogue("notes", "lines", file)).rejects.toThrow("1 row differs");
    expect(await api.import_catalogue("notes", "lines", file, "theirs")).toEqual({ added: 1, updated: 1, unchanged: 0, kept: 0 });
    expect(api.list_notes().map((note) => note.title)).toEqual(["Eggs", "Oat milk"]);
  });

  it("leave their formats out once turned off in the Plugins section", async () => {
    const api = calls();
    api.set_setting("plugins", { "x-sample.lines": { enabled: false } });
    expect((await api.list_transfer_formats())[0]!.exports.map((format) => format.id)).toEqual(["json", "csv"]);
    await expect(api.export_catalogue("notes", "lines")).rejects.toThrow("Notes has no format lines; it has json, csv.");
  });

  it("load from the plugins folder, only the import and export kinds", async () => {
    const folder = mkdtempSync(join(tmpdir(), "x-app-transfer-plugins-"));
    const plugin = (id: string, kind: string) => {
      mkdirSync(join(folder, id));
      writeFileSync(join(folder, id, "package.json"), JSON.stringify({ type: "module", "x-plugin": { server: "server.js" } }));
      writeFileSync(join(folder, id, "server.js"), `export default { id: "${id}", name: "${id}", version: "1.0.0", kind: "${kind}", start(context) { context.provide("export_format", "${id}", { catalogue: "notes", label: "${id}", extension: "txt", media_type: "text/plain", write: () => "${id}" }); } };`);
    };
    plugin("upper", "export");
    plugin("other", "title_source");
    const added = define_app({ ...sample_app_options });
    await add_folder_transfer_plugins(added, folder);
    const database = new DatabaseSync(":memory:");
    added.open_store(database);
    expect((await added.bind_methods(() => database, () => undefined).list_transfer_formats())[0]!.exports.map((format) => format.id)).toEqual(["json", "csv", "upper"]);
  });
});

describe("an import plugin's view of what is kept", () => {
  it("matches another program's records by name, reusing the kept ids, and changes nothing by itself", async () => {
    const by_name = define_transfer_plugin({
      id: "x-sample.titles", name: "Titles", version: "1.0.0", kind: "import",
      start(context) {
        context.provide("import_format", "titles", {
          catalogue: "notes", label: "Titles", extensions: ["txt"], media_type: "text/plain",
          read: (file, format_context) => {
            const kept = format_context.kept!().notes ?? [];
            (kept as { title: unknown }[]).push({ title: "tampered" });
            const id_of = (title: string) => (format_context.kept!().notes ?? []).find((note) => String(note.title).toLowerCase() === title.toLowerCase())?.id ?? `t-${title}`;
            return { notes: String(file).split("\n").filter(Boolean).map((title) => ({ id: id_of(title), title })) };
          },
        });
      },
    });
    const titled = define_app({ ...sample_app_options, transfer_plugins: [by_name] });
    const database = new DatabaseSync(":memory:");
    titled.open_store(database);
    const api = titled.bind_methods(() => database, () => undefined);
    const id = api.add_note("Milk");
    expect(await api.get_import_preview("notes", "titles", "MILK\nEggs")).toMatchObject({ added: 1, differing: [{ key: id, fields: [{ column: "title", mine: "Milk", theirs: "MILK" }] }] });
    expect(await api.import_catalogue("notes", "titles", "Milk\nEggs")).toEqual({ added: 1, updated: 0, unchanged: 1, kept: 0 });
    expect(api.list_notes()).toEqual([{ id: "t-Eggs", title: "Eggs" }, { id, title: "Milk" }]);
  });
});
