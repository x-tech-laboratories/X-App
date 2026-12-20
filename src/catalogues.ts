// An app's catalogues carried in and out as files. A catalogue is one feature's synced tables, rows by column name, so
// an app has them without declaring anything. A format turns a catalogue's tables into a file or a file into tables
// and never touches the database: JSON and CSV are the two every app has, and a plugin adds another by the same
// contract. Whatever the format, an import runs the same steps here: the file is read into rows, each row is matched
// to the one already kept by its table's key, the rows that differ are shown before anything is written, and the
// caller says which side to keep.

// ── Imports ──────────────────────────────────────────────────────────────────

import { csv_records, write_csv_records, type CsvValue } from "./csv.ts";
import { in_transaction, type SqlDatabase, type SqlValue } from "./sql.ts";
import type { SyncedTable } from "./sync_engine.ts";
import { is_zip, unzip_text_files, zip_text_files } from "./zip.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// One row by column name, as SQLite keeps it: text, a number or null, and bytes as "base64:" text.
export type CatalogueRow = Record<string, unknown>;

// A catalogue's tables by name, each a list of rows: what an export format is handed and an import format returns.
export type CatalogueTables = Record<string, CatalogueRow[]>;

export interface Catalogue {
  // The feature's id, such as "tasks".
  id: string;
  // As Settings names it, such as "Tasks".
  label: string;
  // Parents before children, as the feature lists them.
  tables: readonly SyncedTable[];
}

// A feature's own name for its catalogue, or false to keep its tables out, such as a cache, which its README then says.
export type CatalogueOption = { label?: string } | false;

// What a format is told beside the tables or the file.
export interface FormatContext {
  app: { id: string; name: string; version: string };
  catalogue: { id: string; label: string; tables: { name: string; key_columns: string[]; columns: string[] }[] };
  // The picked file's name, such as "tasks.csv", where it is known.
  file_name?: string;
  now: Date;
  // An import's read-only copy of the rows kept now, to match another program's records by name and reuse their ids.
  kept?: () => Readonly<CatalogueTables>;
}

// A file as a format wrote it, where its extension and type depend on what it holds, such as one CSV or a zip of several.
export interface WrittenFile {
  content: string | Uint8Array;
  extension: string;
  media_type: string;
}

export interface ExportFormat {
  // The catalogue it writes, by id.
  catalogue: string;
  // As its row in Settings names it, such as "iCalendar".
  label: string;
  // One line under the name, such as which programs read it.
  description?: string;
  // Without the dot, such as "ics".
  extension: string;
  media_type: string;
  write: (tables: CatalogueTables, context: FormatContext) => string | Uint8Array | WrittenFile | Promise<string | Uint8Array | WrittenFile>;
}

export interface ImportFormat {
  catalogue: string;
  label: string;
  description?: string;
  // Without the dot, such as ["ics", "ical"]; the file picker offers them and a picked file's format is told by them.
  extensions: string[];
  media_type: string;
  // Rows for the catalogue's tables by column name; a table or a column it leaves out is left as it is.
  read: (file: string | Uint8Array, context: FormatContext) => CatalogueTables | Promise<CatalogueTables>;
}

// A file as the calls carry it: text, or bytes as base64.
export interface TransferFile {
  name: string;
  media_type: string;
  text?: string;
  base64?: string;
}

// The standard's JSON export: every table of one catalogue.
export interface CatalogueFile {
  app: string;
  kind: string;
  version: number;
  exported_at: string;
  tables: CatalogueTables;
}

export const catalogue_file_version = 1;

export interface DifferingField {
  column: string;
  mine: unknown;
  theirs: unknown;
}

// A row the file and the database both hold with different values.
export interface DifferingRow {
  table: string;
  // The row's key columns' values joined with "/".
  key: string;
  // What names the row to a reader: its title or name where it has one, otherwise its key.
  title: string;
  fields: DifferingField[];
}

export interface ImportPreview {
  added: number;
  unchanged: number;
  differing: DifferingRow[];
}

// Which side wins where a row differs: every row alike, or row by row under "<table>/<key>", a row left out keeping mine.
export type KeepChoice = "mine" | "theirs" | Record<string, "mine" | "theirs">;

export interface ImportReport {
  added: number;
  updated: number;
  unchanged: number;
  // Differing rows left as they were.
  kept: number;
}

// ── Catalogues ───────────────────────────────────────────────────────────────

function label_of(id: string): string {
  const words = id.replaceAll(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// Every feature with synced tables as a catalogue, but those that say false.
export function catalogues_of(features: readonly { id: string; tables: readonly SyncedTable[]; catalogue?: CatalogueOption }[]): Catalogue[] {
  return features
    .filter((feature) => feature.catalogue !== false && feature.tables.length > 0)
    .map((feature) => ({ id: feature.id, label: (feature.catalogue || {}).label ?? label_of(feature.id), tables: feature.tables }));
}

// ── Tables ───────────────────────────────────────────────────────────────────

interface Column {
  name: string;
  type: string;
  nullable: boolean;
}

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

const bytes_prefix = "base64:";

function to_base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function from_base64(text: string): Uint8Array {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw new Error("That file's bytes are not base64.");
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

// The columns a table carries in and out: all but those kept on this device alone.
function columns_of(database: SqlDatabase, table: SyncedTable): Column[] {
  const local = new Set(table.local_columns ?? []);
  const info = database.prepare(`PRAGMA table_info(${quoted(table.name)})`).all() as { name: string; type: string; notnull: number | bigint; pk: number | bigint }[];
  return info.filter((column) => !local.has(column.name)).map((column) => ({ name: column.name, type: column.type.toUpperCase(), nullable: Number(column.notnull) === 0 && Number(column.pk) === 0 }));
}

function key_of(table: SyncedTable, row: CatalogueRow): string {
  return table.key_columns.map((column) => String(row[column])).join("/");
}

// A value as a file carries it.
function carried(value: unknown): unknown {
  if (value instanceof Uint8Array) return bytes_prefix + to_base64(value);
  return typeof value === "bigint" ? Number(value) : value;
}

// A file's value as SQLite stores it in the column: CSV's text read as a number where the column holds numbers.
function stored(column: Column, value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (column.type.includes("BLOB") && typeof value === "string" && value.startsWith(bytes_prefix)) return from_base64(value.slice(bytes_prefix.length));
  if (typeof value === "number") return value;
  if (typeof value === "object") return JSON.stringify(value);
  const text = String(value);
  if (text === "" && column.nullable) return null;
  if (/INT|REAL|FLOA|DOUB|NUM|DEC/.test(column.type) && text.trim() !== "" && Number.isFinite(Number(text))) return Number(text);
  return text;
}

// Whether two stored values agree; nothing and empty text count as the same, since CSV cannot tell them apart.
function agree(mine: unknown, theirs: unknown): boolean {
  const plain = (value: unknown): unknown => {
    const shown = carried(value);
    return shown === null || shown === undefined ? "" : shown;
  };
  return plain(mine) === plain(theirs);
}

// What a format is told of the catalogue: each table's key and the columns it carries.
export function format_context(database: SqlDatabase, app: FormatContext["app"], catalogue: Catalogue, more: { file_name?: string; now?: Date; kept?: boolean } = {}): FormatContext {
  let kept: CatalogueTables | null = null;
  return {
    app,
    catalogue: { id: catalogue.id, label: catalogue.label, tables: catalogue.tables.map((table) => ({ name: table.name, key_columns: [...table.key_columns], columns: columns_of(database, table).map((column) => column.name) })) },
    ...(more.file_name ? { file_name: more.file_name } : {}),
    now: more.now ?? new Date(),
    ...(more.kept ? { kept: () => (kept ??= structuredClone(read_catalogue_tables(database, catalogue))) } : {}),
  };
}

// Every row of the catalogue's tables, in key order, without the rows and columns kept on this device alone.
export function read_catalogue_tables(database: SqlDatabase, catalogue: Catalogue): CatalogueTables {
  const tables: CatalogueTables = {};
  for (const table of catalogue.tables) {
    const columns = columns_of(database, table);
    const local_keys = new Set(table.local_keys ?? []);
    const rows = database.prepare(`SELECT ${columns.map((column) => quoted(column.name)).join(", ")} FROM ${quoted(table.name)} ORDER BY ${table.key_columns.map(quoted).join(", ")}`).all() as CatalogueRow[];
    tables[table.name] = rows
      .map((row) => Object.fromEntries(columns.map((column) => [column.name, carried(row[column.name])])))
      .filter((row) => !local_keys.has(key_of(table, row)));
  }
  return tables;
}

// ── JSON and CSV ─────────────────────────────────────────────────────────────

const json_description = "One file holding everything, which an import reads back exactly.";

const csv_description = (tables: number): string => (tables === 1 ? "One file a spreadsheet opens." : "One file per table that a spreadsheet opens, together in a zip.");

function text_of(file: string | Uint8Array): string {
  return typeof file === "string" ? file : new TextDecoder().decode(file);
}

// One file holding every table, refused on reading when another app, another catalogue or a newer version made it.
export function json_formats(catalogue: Catalogue): { export: ExportFormat; import: ImportFormat } {
  return {
    export: {
      catalogue: catalogue.id,
      label: "JSON",
      description: json_description,
      extension: "json",
      media_type: "application/json",
      write: (tables, context) => {
        const file: CatalogueFile = { app: context.app.id, kind: catalogue.id, version: catalogue_file_version, exported_at: context.now.toISOString(), tables };
        return JSON.stringify(file, null, 2);
      },
    },
    import: {
      catalogue: catalogue.id,
      label: "JSON",
      description: json_description,
      extensions: ["json"],
      media_type: "application/json",
      read: (file, context) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text_of(file));
        } catch {
          throw new Error("That file is not JSON.");
        }
        const envelope = (parsed ?? {}) as Partial<CatalogueFile>;
        if (envelope.app !== context.app.id) throw new Error(`That file was not made by ${context.app.name}.`);
        if (envelope.kind !== catalogue.id) throw new Error(`That file holds no ${catalogue.label.toLowerCase()}.`);
        if (typeof envelope.version !== "number" || envelope.version > catalogue_file_version) throw new Error(`That file was made by a newer ${context.app.name}; update this one first.`);
        if (!envelope.tables || typeof envelope.tables !== "object" || Array.isArray(envelope.tables)) throw new Error("That file holds no tables.");
        return envelope.tables;
      },
    },
  };
}

// One file per table under a header row: the file itself for one table, a zip for more; a lone CSV is the table it is named for.
export function csv_formats(catalogue: Catalogue): { export: ExportFormat; import: ImportFormat } {
  const names = catalogue.tables.map((table) => table.name);
  return {
    export: {
      catalogue: catalogue.id,
      label: "CSV",
      description: csv_description(names.length),
      extension: names.length === 1 ? "csv" : "zip",
      media_type: names.length === 1 ? "text/csv" : "application/zip",
      write: (tables, context) => {
        const files = Object.fromEntries(context.catalogue.tables.map((table) => [`${table.name}.csv`, write_csv_records(table.columns, (tables[table.name] ?? []) as Record<string, CsvValue>[])]));
        return names.length === 1 ? files[`${names[0]}.csv`]! : zip_text_files(files);
      },
    },
    import: {
      catalogue: catalogue.id,
      label: "CSV",
      description: csv_description(names.length),
      extensions: ["csv", "zip"],
      media_type: "text/csv",
      read: (file, context) => {
        if (typeof file !== "string" && is_zip(file)) {
          const tables: CatalogueTables = {};
          for (const [name, text] of Object.entries(unzip_text_files(file))) {
            const table = name.replace(/^.*\//, "").replace(/\.csv$/i, "");
            if (names.includes(table)) tables[table] = csv_records(text);
          }
          if (Object.keys(tables).length === 0) throw new Error(`That zip holds none of ${catalogue.label}' tables: ${names.map((name) => `${name}.csv`).join(", ")}.`);
          return tables;
        }
        const named = (context.file_name ?? "").replace(/^.*[\\/]/, "").replace(/\.csv$/i, "");
        const table = names.length === 1 ? names[0]! : names.find((name) => name === named);
        if (!table) throw new Error(`Name the file for its table: ${names.map((name) => `${name}.csv`).join(", ")}.`);
        return { [table]: csv_records(text_of(file)) };
      },
    },
  };
}

// The formats every catalogue has with no plugin.
export function base_formats(catalogue: Catalogue): { exports: Record<string, ExportFormat>; imports: Record<string, ImportFormat> } {
  const json = json_formats(catalogue);
  const csv = csv_formats(catalogue);
  return { exports: { json: json.export, csv: csv.export }, imports: { json: json.import, csv: csv.import } };
}

// What a format wrote as the calls carry it, named for the app, the catalogue and the day.
export function transfer_file(written: string | Uint8Array | WrittenFile, format: Pick<ExportFormat, "extension" | "media_type">, context: FormatContext): TransferFile {
  const file: WrittenFile = typeof written === "string" || written instanceof Uint8Array ? { content: written, extension: format.extension, media_type: format.media_type } : written;
  const name = `${context.app.id}-${context.catalogue.id}-${context.now.toISOString().slice(0, 10)}.${file.extension}`;
  return typeof file.content === "string" ? { name, media_type: file.media_type, text: file.content } : { name, media_type: file.media_type, base64: to_base64(file.content) };
}

// A file the calls were handed as a format reads it: its text, or its bytes.
export function file_content(file: unknown): { content: string | Uint8Array; name?: string } {
  if (typeof file === "string") return { content: file };
  const given = (file ?? {}) as Partial<TransferFile>;
  const name = typeof given.name === "string" && given.name !== "" ? { name: given.name } : {};
  if (typeof given.text === "string") return { content: given.text, ...name };
  if (typeof given.base64 === "string") return { content: from_base64(given.base64), ...name };
  throw new Error("An import needs the file's text, or its bytes as base64.");
}

// ── Import ───────────────────────────────────────────────────────────────────

interface MetRow {
  table: SyncedTable;
  columns: Column[];
  key: string;
  // The file's row as SQLite would store it, only the columns the file gave.
  theirs: Record<string, SqlValue>;
  mine: CatalogueRow | null;
  fields: DifferingField[];
}

const title_columns = ["title", "name", "label"];

// Each row a file holds beside the row already kept under its key, parents before children.
function meet_rows(database: SqlDatabase, catalogue: Catalogue, tables: CatalogueTables): MetRow[] {
  if (!tables || typeof tables !== "object" || Array.isArray(tables)) throw new Error("That file holds no tables.");
  const known = new Set(catalogue.tables.map((table) => table.name));
  const unknown = Object.keys(tables).filter((name) => !known.has(name));
  if (unknown.length > 0) throw new Error(`${catalogue.label} has no table ${unknown.join(", ")}.`);

  const met: MetRow[] = [];
  for (const table of catalogue.tables) {
    const rows = tables[table.name];
    if (rows === undefined) continue;
    if (!Array.isArray(rows)) throw new Error(`The file's ${table.name} is not a list of rows.`);
    const columns = columns_of(database, table);
    const local_keys = new Set(table.local_keys ?? []);
    const find = database.prepare(`SELECT ${columns.map((column) => quoted(column.name)).join(", ")} FROM ${quoted(table.name)} WHERE ${table.key_columns.map((column) => `${quoted(column)} = ?`).join(" AND ")}`);
    const seen = new Set<string>();
    for (const [index, row] of rows.entries()) {
      if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`Row ${index + 1} of ${table.name} is not a row.`);
      // A column this version does not know is left out, as an import of settings leaves out an unknown key.
      const theirs = Object.fromEntries(columns.filter((column) => Object.hasOwn(row, column.name) && row[column.name] !== undefined).map((column) => [column.name, stored(column, row[column.name])]));
      const missing = table.key_columns.filter((column) => theirs[column] === null || theirs[column] === undefined || theirs[column] === "");
      if (missing.length > 0) throw new Error(`Row ${index + 1} of ${table.name} has no ${missing.join(", ")}.`);
      const key = key_of(table, theirs);
      if (local_keys.has(key)) continue;
      if (seen.has(key)) throw new Error(`The file holds ${table.name} ${key} twice.`);
      seen.add(key);
      const mine = (find.get(...table.key_columns.map((column) => theirs[column]!)) as CatalogueRow | undefined) ?? null;
      const fields = mine ? Object.entries(theirs).filter(([column, value]) => !agree(mine[column], value)).map(([column, value]) => ({ column, mine: carried(mine[column]), theirs: carried(value) })) : [];
      met.push({ table, columns, key, theirs, mine, fields });
    }
  }
  return met;
}

function title_of(row: MetRow): string {
  const column = title_columns.find((name) => typeof row.mine?.[name] === "string" && row.mine[name] !== "");
  return column ? String(row.mine![column]) : row.key;
}

// What importing the tables would do, writing nothing.
export function preview_import(database: SqlDatabase, catalogue: Catalogue, tables: CatalogueTables): ImportPreview {
  const met = meet_rows(database, catalogue, tables);
  return {
    added: met.filter((row) => !row.mine).length,
    unchanged: met.filter((row) => row.mine && row.fields.length === 0).length,
    differing: met.filter((row) => row.fields.length > 0).map((row) => ({ table: row.table.name, key: row.key, title: title_of(row), fields: row.fields })),
  };
}

// The words an import is refused with while rows differ and nobody said which side to keep.
export function differing_refusal(count: number): string {
  return `${count === 1 ? "1 row differs" : `${count} rows differ`} from what is kept. Say which to keep: "mine", "theirs", or one of them for each row.`;
}

// Adds new rows and takes differing ones where keep says theirs, in one transaction; refused while rows differ with no keep.
export function apply_import(database: SqlDatabase, catalogue: Catalogue, tables: CatalogueTables, keep?: KeepChoice): ImportReport {
  const met = meet_rows(database, catalogue, tables);
  const differing = met.filter((row) => row.fields.length > 0);
  if (differing.length > 0 && keep === undefined) throw new Error(differing_refusal(differing.length));
  const side = (row: MetRow): "mine" | "theirs" => (typeof keep === "string" ? keep : (keep?.[`${row.table.name}/${row.key}`] ?? "mine"));
  if (keep !== undefined && typeof keep !== "string" && (typeof keep !== "object" || keep === null)) throw new Error('keep is "mine", "theirs", or one of them for each row.');

  return in_transaction(database, () => {
    const report: ImportReport = { added: 0, updated: 0, unchanged: 0, kept: 0 };
    for (const row of met) {
      const name = quoted(row.table.name);
      if (!row.mine) {
        const columns = Object.keys(row.theirs);
        database.prepare(`INSERT INTO ${name} (${columns.map(quoted).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((column) => row.theirs[column]!));
        report.added += 1;
      } else if (row.fields.length === 0) report.unchanged += 1;
      else if (side(row) === "mine") report.kept += 1;
      else {
        const changed = row.fields.map((field) => field.column);
        database
          .prepare(`UPDATE ${name} SET ${changed.map((column) => `${quoted(column)} = ?`).join(", ")} WHERE ${row.table.key_columns.map((column) => `${quoted(column)} = ?`).join(" AND ")}`)
          .run(...changed.map((column) => row.theirs[column]!), ...row.table.key_columns.map((column) => row.theirs[column]!));
        report.updated += 1;
      }
    }
    return report;
  });
}
