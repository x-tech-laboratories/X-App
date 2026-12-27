// The two plugin kinds every app takes, with nothing declared: an export plugin writes one of the app's catalogues in a
// format of its own, such as iCalendar for tasks, and an import plugin reads one into rows. Each provides an
// ExportFormat or ImportFormat, so it never touches the database: X-App runs it beside the data, lists its format in
// Settings' Import and export section and in list_transfer_formats, and puts its import through the same steps as JSON's.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { ExportFormat, ImportFormat } from "./catalogues.ts";
import { create_plugin_host, define_plugin, type Plugin, type PluginKind, type PluginRecords } from "./plugins.ts";

// ── Kinds ────────────────────────────────────────────────────────────────────

export const transfer_plugin_kinds: readonly PluginKind[] = [
  { id: "export", label: "Export formats", description: "Write the app's data in another format, for another program to read." },
  { id: "import", label: "Import formats", description: "Read another program's files into the app's data." },
];

// What an import or export plugin reaches: the two provider points, one format each under an id of its own.
export interface TransferPluginApi {
  providers: { export_format: ExportFormat; import_format: ImportFormat };
}

export type TransferPlugin = Plugin<TransferPluginApi>;

// Types an import or export plugin, such as define_transfer_plugin({ kind: "export", start: (context) => context.provide("export_format", "icalendar", …) }).
export function define_transfer_plugin(plugin: TransferPlugin): TransferPlugin {
  return define_plugin<TransferPluginApi>(plugin);
}

// ── Host ─────────────────────────────────────────────────────────────────────

export interface TransferFormats {
  exports: Record<string, ExportFormat>;
  imports: Record<string, ImportFormat>;
}

export interface TransferPluginHost {
  // Every running plugin's formats for the catalogue, those the records turn off left out, by format id.
  formats: (catalogue: string, records: PluginRecords) => Promise<TransferFormats>;
  // Takes these as the added plugins, such as those loaded from the host's plugins folder, in place of the ones before.
  set_added: (plugins: readonly TransferPlugin[]) => Promise<void>;
}

// A host of the app's built-in import and export plugins, started at once; reserved ids such as json are refused.
export function transfer_plugin_host(app: { id: string; version: string }, built_in: readonly TransferPlugin[], reserved: readonly string[], on_error: (plugin_id: string, error: unknown) => void = (id, error) => console.error(`plugin ${id}:`, error)): TransferPluginHost {
  const host = create_plugin_host<TransferPluginApi>({ app, kinds: [...transfer_plugin_kinds], on_error });
  let ready = (async () => {
    for (const plugin of built_in) await host.add(plugin);
    await host.start();
  })().catch((error: unknown) => on_error("transfer plugins", error));

  const pick = <Format extends { catalogue: string }>(point: "export_format" | "import_format", catalogue: string, records: PluginRecords): Record<string, Format> =>
    Object.fromEntries(host.providers(point)
      .filter((item) => item.value.catalogue === catalogue && records[item.plugin_id]?.enabled !== false && !reserved.includes(item.id))
      .map((item) => [item.id, item.value as unknown as Format]));

  return {
    formats: async (catalogue, records) => {
      await ready;
      return { exports: pick<ExportFormat>("export_format", catalogue, records), imports: pick<ImportFormat>("import_format", catalogue, records) };
    },
    set_added: (plugins) => (ready = ready.then(async () => {
      for (const { manifest, source } of host.list()) if (source === "added") await host.remove(manifest.id);
      for (const plugin of plugins) await host.add(plugin, "added").catch((error: unknown) => on_error(plugin.id, error));
    })),
  };
}
