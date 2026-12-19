import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { apply_import, base_formats, catalogues_of, file_content, format_context, preview_import, read_catalogue_tables, transfer_file, type Catalogue } from "../src/catalogues.ts";
import { unzip_text_files } from "../src/zip.ts";

// ============================================================================
// Helpers
// ============================================================================

const app = { id: "x-sample", name: "X-Sample", version: "1.0.0" };

const library: Catalogue = {
  id: "library",
  label: "Library",
  tables: [
    { name: "shelves", key_columns: ["id"] },
    { name: "books", key_columns: ["id"], local_columns: ["row_number"] },
  ],
};

const notes: Catalogue = { id: "notes", label: "Notes", tables: [{ name: "notes", key_columns: ["id"], local_keys: ["device"] }] };

function open(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("CREATE TABLE shelves (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
  database.exec("CREATE TABLE books (id TEXT PRIMARY KEY, shelf_id TEXT REFERENCES shelves (id), title TEXT NOT NULL, pages INTEGER, rating REAL, cover BLOB, note TEXT, row_number INTEGER)");
  database.exec("CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)");
  database.prepare("INSERT INTO shelves VALUES ('s1', 'Fiction')").run();
  database.prepare("INSERT INTO books VALUES ('b1', 's1', 'Dune, \"the\" book', 612, 4.5, ?, NULL, 7)").run(new Uint8Array([1, 2, 255]));
  database.prepare("INSERT INTO books VALUES ('b2', NULL, 'Emma', NULL, NULL, NULL, NULL, 8)").run();
  database.prepare("INSERT INTO notes VALUES ('n1', 'First'), ('device', 'Only here')").run();
  return database;
}

const context_of = (database: DatabaseSync, catalogue: Catalogue, file_name?: string) => format_context(database, app, catalogue, { now: new Date("2026-12-19T10:00:00Z"), ...(file_name ? { file_name } : {}) });

async function round_trip(format: "json" | "csv", catalogue: Catalogue): Promise<void> {
  const from = open();
  const formats = base_formats(catalogue);
  const written = await formats.exports[format]!.write(read_catalogue_tables(from, catalogue), context_of(from, catalogue));
  const content = typeof written === "string" || written instanceof Uint8Array ? written : written.content;

  const into = open();
  for (const table of [...catalogue.tables].reverse()) into.exec(`DELETE FROM ${table.name} WHERE id <> 'device'`);
  const tables = await formats.imports[format]!.read(content, context_of(into, catalogue));
  const report = apply_import(into, catalogue, tables);
  expect(report.added).toBeGreaterThan(0);
  expect(read_catalogue_tables(into, catalogue)).toEqual(read_catalogue_tables(from, catalogue));
  // Read again, every row is already kept alike.
  expect(preview_import(into, catalogue, tables)).toEqual({ added: 0, unchanged: report.added, differing: [] });
}

// ============================================================================
// Catalogues
// ============================================================================

describe("catalogues_of", () => {
  it("makes each feature with synced tables a catalogue, named for its id unless it says", () => {
    const tables = [{ name: "notes", key_columns: ["id"] }];
    expect(catalogues_of([
      { id: "time_entries", tables },
      { id: "tasks", tables, catalogue: { label: "To-dos" } },
      { id: "cache", tables, catalogue: false },
      { id: "calculators", tables: [] },
    ])).toEqual([{ id: "time_entries", label: "Time entries", tables }, { id: "tasks", label: "To-dos", tables }]);
  });
});

describe("read_catalogue_tables", () => {
  it("gives every row by column name, without this device's columns and rows, bytes as base64", () => {
    const database = open();
    expect(read_catalogue_tables(database, library)).toEqual({
      shelves: [{ id: "s1", name: "Fiction" }],
      books: [
        { id: "b1", shelf_id: "s1", title: 'Dune, "the" book', pages: 612, rating: 4.5, cover: "base64:AQL/", note: null },
        { id: "b2", shelf_id: null, title: "Emma", pages: null, rating: null, cover: null, note: null },
      ],
    });
    expect(read_catalogue_tables(database, notes)).toEqual({ notes: [{ id: "n1", title: "First" }] });
  });
});

// ============================================================================
// Formats
// ============================================================================

describe("the JSON format", () => {
  it("writes the standard's file and reads it back into equal rows", async () => {
    const database = open();
    const text = (await base_formats(notes).exports.json!.write(read_catalogue_tables(database, notes), context_of(database, notes))) as string;
    expect(JSON.parse(text)).toEqual({ app: "x-sample", kind: "notes", version: 1, exported_at: "2026-12-19T10:00:00.000Z", tables: { notes: [{ id: "n1", title: "First" }] } });
    await round_trip("json", library);
  });

  it("refuses a file of another app, another catalogue or a newer version, and one that is not JSON", () => {
    const database = open();
    const read = (file: unknown) => base_formats(notes).imports.json!.read(typeof file === "string" ? file : JSON.stringify(file), context_of(database, notes));
    const file = { app: "x-sample", kind: "notes", version: 1, exported_at: "", tables: {} };
    expect(() => read("{")).toThrow("That file is not JSON.");
    expect(() => read({ ...file, app: "x-other" })).toThrow("That file was not made by X-Sample.");
    expect(() => read({ ...file, kind: "library" })).toThrow("That file holds no notes.");
    expect(() => read({ ...file, version: 2 })).toThrow("made by a newer X-Sample");
    expect(() => read({ ...file, tables: [] })).toThrow("That file holds no tables.");
    expect(read(file)).toEqual({});
  });
});

describe("the CSV format", () => {
  it("is the one file for a catalogue of one table", async () => {
    const database = open();
    const format = base_formats(notes).exports.csv!;
    expect([format.extension, format.media_type]).toEqual(["csv", "text/csv"]);
    expect(await format.write(read_catalogue_tables(database, notes), context_of(database, notes))).toBe("id,title\r\nn1,First\r\n");
    await round_trip("csv", notes);
  });

  it("is a zip of one file per table for more, read back into equal rows", async () => {
    const database = open();
    const format = base_formats(library).exports.csv!;
    expect([format.extension, format.media_type]).toEqual(["zip", "application/zip"]);
    const files = unzip_text_files((await format.write(read_catalogue_tables(database, library), context_of(database, library))) as Uint8Array);
    expect(Object.keys(files)).toEqual(["shelves.csv", "books.csv"]);
    expect(files["books.csv"]).toContain('b1,s1,"Dune, ""the"" book",612,4.5,base64:AQL/,\r\n');
    await round_trip("csv", library);
  });

  it("reads a lone file as the table it is named for", async () => {
    const database = open();
    const read = (name?: string) => base_formats(library).imports.csv!.read("id,name\r\ns2,Poetry\r\n", context_of(database, library, name));
    expect(await read("exports/shelves.csv")).toEqual({ shelves: [{ id: "s2", name: "Poetry" }] });
    expect(() => read("mine.csv")).toThrow("Name the file for its table: shelves.csv, books.csv.");
    expect(() => read()).toThrow("Name the file for its table");
  });

  it("refuses a zip holding none of the tables", () => {
    const database = open();
    const other = base_formats(library).imports.csv!;
    const bytes = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...Array.from({ length: 18 }, () => 0)]);
    expect(() => other.read(bytes, context_of(database, library))).toThrow();
  });
});

describe("transfer_file and file_content", () => {
  it("names the file for the app, the catalogue and the day, and carries bytes as base64", () => {
    const database = open();
    const context = context_of(database, notes);
    expect(transfer_file("a,b", { extension: "csv", media_type: "text/csv" }, context)).toEqual({ name: "x-sample-notes-2026-12-19.csv", media_type: "text/csv", text: "a,b" });
    expect(transfer_file({ content: new Uint8Array([1, 2]), extension: "zip", media_type: "application/zip" }, { extension: "csv", media_type: "text/csv" }, context)).toEqual({ name: "x-sample-notes-2026-12-19.zip", media_type: "application/zip", base64: "AQI=" });
  });

  it("takes text, or a file's text or base64 with its name", () => {
    expect(file_content("abc")).toEqual({ content: "abc" });
    expect(file_content({ name: "notes.csv", text: "abc" })).toEqual({ content: "abc", name: "notes.csv" });
    expect(file_content({ base64: "AQI=" })).toEqual({ content: new Uint8Array([1, 2]) });
    expect(() => file_content({ name: "x" })).toThrow("An import needs the file's text");
    expect(() => file_content({ base64: "***" })).toThrow("not base64");
  });
});

// ============================================================================
// Import
// ============================================================================

describe("preview_import", () => {
  it("counts new rows and rows kept alike, and lists rows that differ field by field, writing nothing", () => {
    const database = open();
    const before = read_catalogue_tables(database, library);
    const preview = preview_import(database, library, {
      shelves: [{ id: "s1", name: "Fiction" }, { id: "s2", name: "Poetry" }],
      // CSV's text: pages is read as a number, and an empty cell agrees with nothing kept.
      books: [{ id: "b1", title: "Dune", pages: "612", note: "" }, { id: "b2", title: "Emma", unknown_column: "x" }],
    });
    expect(preview).toEqual({ added: 1, unchanged: 2, differing: [{ table: "books", key: "b1", title: 'Dune, "the" book', fields: [{ column: "title", mine: 'Dune, "the" book', theirs: "Dune" }] }] });
    expect(read_catalogue_tables(database, library)).toEqual(before);
  });

  it("refuses a table the catalogue lacks, a row without its key, a key twice, and rows that are not rows", () => {
    const database = open();
    expect(() => preview_import(database, notes, { books: [] })).toThrow("Notes has no table books.");
    expect(() => preview_import(database, notes, { notes: [{ title: "No id" }] })).toThrow("Row 1 of notes has no id.");
    expect(() => preview_import(database, notes, { notes: [{ id: "a", title: "A" }, { id: "a", title: "B" }] })).toThrow("The file holds notes a twice.");
    expect(() => preview_import(database, notes, { notes: ["text"] as never })).toThrow("Row 1 of notes is not a row.");
    expect(() => preview_import(database, notes, { notes: {} as never })).toThrow("is not a list of rows");
    expect(() => preview_import(database, notes, [] as never)).toThrow("That file holds no tables.");
  });

  it("leaves a row of this device alone", () => {
    const database = open();
    expect(preview_import(database, notes, { notes: [{ id: "device", title: "From elsewhere" }] })).toEqual({ added: 0, unchanged: 0, differing: [] });
  });
});

describe("apply_import", () => {
  const file = { shelves: [{ id: "s2", name: "Poetry" }], books: [{ id: "b1", title: "Dune" }, { id: "b2", title: "Emma!" }, { id: "b3", shelf_id: "s2", title: "Odes", pages: true }] };

  it("is refused while rows differ and no side was chosen, writing nothing", () => {
    const database = open();
    expect(() => apply_import(database, library, file)).toThrow('2 rows differ from what is kept. Say which to keep: "mine", "theirs", or one of them for each row.');
    expect(() => apply_import(database, library, { books: [{ id: "b1", title: "Dune" }] })).toThrow("1 row differs");
    expect(read_catalogue_tables(database, library).books).toHaveLength(2);
  });

  it("keeps mine: new rows are added and differing rows stay", () => {
    const database = open();
    expect(apply_import(database, library, file, "mine")).toEqual({ added: 2, updated: 0, unchanged: 0, kept: 2 });
    const books = read_catalogue_tables(database, library).books!;
    expect(books.map((book) => book.title)).toEqual(['Dune, "the" book', "Emma", "Odes"]);
    expect(books[2]).toMatchObject({ shelf_id: "s2", pages: 1 });
  });

  it("takes theirs: only the columns the file gave change", () => {
    const database = open();
    expect(apply_import(database, library, file, "theirs")).toEqual({ added: 2, updated: 2, unchanged: 0, kept: 0 });
    expect(read_catalogue_tables(database, library).books![0]).toMatchObject({ title: "Dune", pages: 612, rating: 4.5, cover: "base64:AQL/" });
    // The column this device alone keeps is untouched.
    expect(database.prepare("SELECT row_number FROM books WHERE id = 'b1'").get()).toEqual({ row_number: 7 });
  });

  it("takes a side row by row, a row left out keeping mine", () => {
    const database = open();
    expect(apply_import(database, library, file, { "books/b2": "theirs" })).toEqual({ added: 2, updated: 1, unchanged: 0, kept: 1 });
    expect(read_catalogue_tables(database, library).books!.map((book) => book.title)).toEqual(['Dune, "the" book', "Emma!", "Odes"]);
    expect(() => apply_import(database, library, file, 3 as never)).toThrow('keep is "mine", "theirs"');
  });

  it("writes nothing when a row cannot be written", () => {
    const database = open();
    expect(() => apply_import(database, library, { shelves: [{ id: "s2", name: "Poetry" }], books: [{ id: "b3", shelf_id: "missing", title: "Odes" }] })).toThrow();
    expect(read_catalogue_tables(database, library).shelves).toHaveLength(1);
  });
});
