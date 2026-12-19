// Settings' "Import and export" rows: one per format the host offers, JSON and CSV and then whatever its plugins add,
// each with Export and Import…; an import shows what it would do and asks which side to keep where rows differ before
// anything is written. An app with several catalogues picks which one the rows carry.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";

import type { DifferingRow, ImportPreview, ImportReport, KeepChoice, TransferFile } from "../../catalogues.ts";
import { save_bytes, save_text } from "../../web/files.ts";
import { Segmented } from "../../web/react/controls.tsx";
import { Dialog, open_dialog } from "../../web/react/dialog.tsx";
import { SettingRow } from "../../web/react/layout.tsx";
import { attempt_value, show_error, toast } from "../../web/react/toasts.tsx";
import { is_zip } from "../../zip.ts";
import type { CatalogueFormats, TransferFormat } from "../define.ts";
import { calls } from "./page.ts";

// ── Calls ────────────────────────────────────────────────────────────────────

interface TransferCalls {
  list_transfer_formats?: () => Promise<CatalogueFormats[]>;
  export_catalogue: (catalogue: string, format: string) => Promise<TransferFile>;
  get_import_preview: (catalogue: string, format: string, file: TransferFile) => Promise<ImportPreview>;
  import_catalogue: (catalogue: string, format: string, file: TransferFile, keep?: KeepChoice) => Promise<ImportReport>;
}

const transfer_calls = (): TransferCalls => calls() as unknown as TransferCalls;

// The catalogues of the host the page works on with their formats; none from a host too old to have them.
export function use_transfer_formats(): CatalogueFormats[] {
  const [formats, set_formats] = useState<CatalogueFormats[]>([]);
  useEffect(() => {
    let current = true;
    void Promise.resolve()
      .then(() => transfer_calls().list_transfer_formats?.() ?? [])
      .then((listed) => void (current && set_formats(listed)), () => undefined);
    return () => void (current = false);
  }, []);
  return formats;
}

// ── Files ────────────────────────────────────────────────────────────────────

function bytes_of(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

function base64_of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function save_file(file: TransferFile): void {
  if (file.text !== undefined) save_text(file.name, file.text, file.media_type);
  else save_bytes(file.name, bytes_of(file.base64 ?? ""), file.media_type);
}

// A picked file as the calls carry it: its text, or base64 for a zip and anything else that is not text.
export function picked_file(name: string, bytes: Uint8Array): TransferFile {
  const is_text = !is_zip(bytes) && !bytes.includes(0);
  return is_text ? { name, media_type: "", text: new TextDecoder().decode(bytes) } : { name, media_type: "", base64: base64_of(bytes) };
}

const rows_of = (count: number): string => (count === 1 ? "1 row" : `${count} rows`);

// What an import did, in a sentence.
export function report_text(report: ImportReport): string {
  const parts = [
    report.added > 0 && `${rows_of(report.added)} added`,
    report.updated > 0 && `${rows_of(report.updated)} updated`,
    report.kept > 0 && `${rows_of(report.kept)} kept as they were`,
  ].filter(Boolean);
  if (parts.length === 0) return `Nothing new: ${rows_of(report.unchanged)} already kept.`;
  return `${parts.join(", ")}. A backup was made first.`.replace(/^./, (first) => first.toUpperCase());
}

// ── Choosing ─────────────────────────────────────────────────────────────────

// More differing rows than this are settled by the choice for all, since nobody reads through thousands.
const rows_shown = 100;

const shown = (value: unknown): string => (value === null || value === undefined || value === "" ? "—" : String(value));

type Side = "mine" | "theirs";

// The rows a file holds differently from what is kept, each with the side to keep.
export function DifferingRowsDialog({ label, preview, on_import, on_close }: { label: string; preview: ImportPreview; on_import: (keep: KeepChoice) => void; on_close: () => void }) {
  const [every, set_every] = useState<Side>("mine");
  const [sides, set_sides] = useState<Record<string, Side>>({});
  const rows = preview.differing.slice(0, rows_shown);
  const id_of = (row: DifferingRow): string => `${row.table}/${row.key}`;
  const keep = (): KeepChoice => (Object.keys(sides).length === 0 ? every : Object.fromEntries(preview.differing.map((row) => [id_of(row), sides[id_of(row)] ?? every])));
  const side_choices = [{ value: "mine" as const, label: "Keep mine" }, { value: "theirs" as const, label: "Take the file's" }];

  return (
    <Dialog
      title={`Import ${label.toLowerCase()}`}
      subtitle={`${rows_of(preview.differing.length)} in the file differ from what is kept here. ${rows_of(preview.added)} are new and ${rows_of(preview.unchanged)} are the same.`}
      on_close={on_close}
      wide
      buttons={<button type="button" onClick={on_close}>Cancel</button>}
      form={{ on_submit: (event) => { event.preventDefault(); on_import(keep()); }, submit_label: "Import" }}
    >
      <SettingRow label="For every row" hint="Each row below follows this until you choose for it.">
        <Segmented label="For every row" choices={side_choices} value={every} on_change={(side) => { set_every(side); set_sides({}); }} />
      </SettingRow>
      <div className="table-wrap">
        <table>
          <caption className="visually-hidden">Rows that differ</caption>
          <thead>
            <tr><th scope="col">Row</th><th scope="col">Field</th><th scope="col">Kept here</th><th scope="col">In the file</th><th scope="col">Keep</th></tr>
          </thead>
          <tbody>
            {rows.flatMap((row) => row.fields.map((field, index) => (
              <tr key={`${id_of(row)}/${field.column}`}>
                {index === 0 && <th scope="row" rowSpan={row.fields.length}>{row.title}</th>}
                <td>{field.column}</td>
                <td>{shown(field.mine)}</td>
                <td>{shown(field.theirs)}</td>
                {index === 0 && (
                  <td rowSpan={row.fields.length}>
                    <Segmented label={`Keep for ${row.title}`} choices={side_choices} value={sides[id_of(row)] ?? every} on_change={(side) => set_sides({ ...sides, [id_of(row)]: side })} />
                  </td>
                )}
              </tr>
            )))}
          </tbody>
        </table>
      </div>
      {preview.differing.length > rows.length && <p className="setting-hint">{`And ${rows_of(preview.differing.length - rows.length)} more, which follow the choice for every row.`}</p>}
    </Dialog>
  );
}

// ── Rows ─────────────────────────────────────────────────────────────────────

// One format of a catalogue as its row shows it: what it exports as, what it imports from, or both.
export interface FormatRowSpec {
  id: string;
  label: string;
  description?: string;
  exports?: TransferFormat;
  imports?: TransferFormat;
}

// A catalogue's formats in the order the host lists them, a format that both exports and imports as one row.
export function format_rows(formats: CatalogueFormats): FormatRowSpec[] {
  const rows = new Map<string, FormatRowSpec>();
  for (const format of formats.exports) rows.set(format.id, { id: format.id, label: format.label, ...(format.description ? { description: format.description } : {}), exports: format });
  for (const format of formats.imports) rows.set(format.id, { ...(rows.get(format.id) ?? { id: format.id, label: format.label, ...(format.description ? { description: format.description } : {}) }), imports: format });
  return [...rows.values()];
}

// One format's row: Export saves the catalogue as its file, Import… takes one of its files.
export function FormatRow({ catalogue, catalogue_label, row }: { catalogue: string; catalogue_label: string; row: FormatRowSpec }) {
  const picker = useRef<HTMLInputElement>(null);

  const export_file = async (): Promise<void> => {
    const file = await attempt_value(() => transfer_calls().export_catalogue(catalogue, row.id));
    if (file) save_file(file);
  };

  const run_import = async (file: TransferFile, keep?: KeepChoice): Promise<void> => {
    const report = await attempt_value(() => transfer_calls().import_catalogue(catalogue, row.id, file, keep));
    if (report) toast(report_text(report), { tone: "good" });
  };

  const picked = async (name: string, bytes: Uint8Array): Promise<void> => {
    const file = picked_file(name, bytes);
    const preview = await attempt_value(() => transfer_calls().get_import_preview(catalogue, row.id, file));
    if (!preview) return;
    if (preview.differing.length === 0) return run_import(file);
    open_dialog((close) => <DifferingRowsDialog label={catalogue_label} preview={preview} on_close={close} on_import={(keep) => { close(); void run_import(file, keep); }} />);
  };

  return (
    <SettingRow label={row.label} {...(row.description ? { hint: row.description } : {})}>
      <div className="setting-actions">
        {row.exports && <button type="button" aria-label={`Export ${row.label}`} onClick={() => void export_file()}>Export</button>}
        {row.imports && (
          <>
            <input
              ref={picker}
              type="file"
              accept={row.imports.extensions.map((ending) => `.${ending}`).join(",")}
              hidden
              aria-label={`${row.label} file to import`}
              onChange={(event) => {
                const input = event.currentTarget;
                const file = input.files?.[0];
                if (!file) return;
                void file.arrayBuffer().then((buffer) => picked(file.name, new Uint8Array(buffer)), show_error).finally(() => void (input.value = ""));
              }}
            />
            <button type="button" aria-label={`Import ${row.label}`} onClick={() => picker.current?.click()}>Import…</button>
          </>
        )}
      </div>
    </SettingRow>
  );
}

// The format rows of the app's catalogues; with more than one catalogue, a choice of which the rows carry comes first.
export function TransferRows({ catalogues }: { catalogues: readonly CatalogueFormats[] }) {
  const [chosen, set_chosen] = useState<string | null>(null);
  const current = catalogues.find((each) => each.catalogue === chosen) ?? catalogues[0];
  if (!current) return null;
  return (
    <>
      {catalogues.length > 1 && (
        <SettingRow label="Data" hint="Which data the formats below carry.">
          <Segmented label="Data" choices={catalogues.map((each) => ({ value: each.catalogue, label: each.label }))} value={current.catalogue} on_change={set_chosen} />
        </SettingRow>
      )}
      {format_rows(current).map((row) => <FormatRow key={`${current.catalogue}/${row.id}`} catalogue={current.catalogue} catalogue_label={current.label} row={row} />)}
    </>
  );
}
