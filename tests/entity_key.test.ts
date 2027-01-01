// An entity whose records are named by a key of its own fields in place of a generated id: its table, calls, published parameters, Drizzle table and sync.

import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { getTableConfig } from "../src/drizzle.ts";
import { define_entity, entity_migration, type EntityField } from "../src/entity.ts";
import { drizzle_table } from "../src/entity_drizzle.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { create_sync_engine } from "../src/sync_engine.ts";

// ── The entities ─────────────────────────────────────────────────────────────

const hint = "What it is.";

const source = define_entity({
  name: "source",
  plural: "sources",
  label: "Source",
  table: "sources",
  fields: { source_id: { type: "text", required: true, hint }, title: { type: "text", hint } },
  key: ["source_id"],
  add_with: ["title"],
  order: "source_id",
  must_exist: true,
});

const link = define_entity({
  name: "entry_link",
  plural: "entry_links",
  label: "Entry link",
  table: "entry_links",
  fields: {
    child_id: { type: "link", to: "entries", on_delete: "cascade", must_exist: true, hint },
    parent_id: { type: "link", to: "entries", hint },
    note: { type: "text", hint },
    updated_at: { type: "text", required: true, changed: true, hint },
  },
  key: ["child_id", "parent_id"],
  add_with: ["note"],
  order: "child_id, parent_id",
});

const mark = define_entity({
  name: "mark",
  plural: "marks",
  label: "Mark",
  table: "marks",
  fields: { kind: { type: "choice", options: ["entry", "item"], required: true, hint }, id: { type: "text", required: true, hint }, rank: { type: "integer", required: true, hint }, score: { type: "number", hint } },
  key: ["kind", "id", "rank"],
  add_with: [],
  order: "kind, id, rank",
});

function open(): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  database.exec(`CREATE TABLE entries (id TEXT PRIMARY KEY); INSERT INTO entries VALUES ('a'), ('b'), ('c'); ${source.create_sql}; ${link.create_sql}; ${mark.create_sql}`);
  return database;
}

type Declared = Parameters<typeof define_entity>[0];
const declare = (more: Record<string, unknown>, fields: Record<string, EntityField> = {}) =>
  define_entity({ name: "pair", plural: "pairs", label: "Pair", table: "pairs", fields: { one: { type: "text", required: true, hint }, two: { type: "integer", required: true, hint }, ...fields }, add_with: [], order: "one", key: ["one", "two"], ...more } as unknown as Declared);

// ── Tests ────────────────────────────────────────────────────────────────────

describe("an entity with a key", () => {
  it("has a table with no id column, whose primary key is the key's fields in their order", () => {
    expect(source.create_sql).toBe("CREATE TABLE sources (\n  source_id TEXT NOT NULL PRIMARY KEY,\n  title TEXT NOT NULL DEFAULT ''\n)");
    expect(link.create_sql).toBe(
      "CREATE TABLE entry_links (\n  child_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,\n  parent_id TEXT NOT NULL,\n  note TEXT NOT NULL DEFAULT '',\n  updated_at TEXT NOT NULL,\n  PRIMARY KEY (child_id, parent_id)\n)",
    );
    expect(mark.create_sql).toContain("  id TEXT NOT NULL,\n");
    expect(mark.create_sql).toContain("PRIMARY KEY (kind, id, rank)");
    const database = open();
    expect([source, link, mark].flatMap((each) => each.schema_problems(database))).toEqual([]);
    expect(link.key).toEqual(["child_id", "parent_id"]);
    expect(link.synced_table.key_columns).toEqual(["child_id", "parent_id"]);
  });

  it("adopts a table made by hand with the same primary key, and says how another differs", () => {
    const database = new DatabaseSync(":memory:");
    database.exec("CREATE TABLE entry_links (child_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE, parent_id TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL, PRIMARY KEY (child_id, parent_id))");
    database.exec("CREATE TABLE sources (source_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '')");
    expect(link.schema_problems(database)).toEqual([]);
    expect(source.schema_problems(database)).toEqual([]);

    const other = new DatabaseSync(":memory:");
    other.exec("CREATE TABLE entry_links (child_id TEXT NOT NULL, parent_id TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL, PRIMARY KEY (parent_id, child_id))");
    other.exec("CREATE TABLE sources (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '')");
    other.exec("CREATE TABLE marks (kind TEXT NOT NULL, id TEXT NOT NULL, rank INTEGER NOT NULL, score REAL NOT NULL DEFAULT 0)");
    expect(link.schema_problems(other)).toEqual(["entry_links's primary key is parent_id, child_id, not child_id, parent_id"]);
    expect(source.schema_problems(other)).toEqual(["sources's primary key is id, not source_id"]);
    expect(mark.schema_problems(other)).toEqual(["marks's primary key is not set, not kind, id, rank"]);
  });

  it("reads, changes and removes a record by a key of one field", () => {
    const database = open();
    expect(source.methods.add_source(database, "feed", "Feed")).toBeUndefined();
    source.methods.add_source(database, "mail", "Mail");

    expect(source.methods.get_source(database, "feed")).toEqual({ source_id: "feed", title: "Feed" });
    source.methods.update_source(database, "feed", { title: "News" });
    expect(source.methods.list_sources(database)).toEqual([{ source_id: "feed", title: "News" }, { source_id: "mail", title: "Mail" }]);
    source.methods.remove_source(database, "feed");
    expect(source.methods.list_sources(database, { source_id: "mail" })).toEqual([{ source_id: "mail", title: "Mail" }]);
    expect(() => source.methods.get_source(database, "feed")).toThrow("No source feed");
    expect(() => source.methods.update_source(database, "feed", { title: "x" })).toThrow("No source feed");
    expect(() => source.methods.remove_source(database, "feed")).toThrow("No source feed");
    // @ts-expect-error -- a record with a key has no id
    expect(source.methods.list_sources(database)[0]!.id).toBeUndefined();
  });

  it("takes a key of two fields in their order, before what add_ is added with", () => {
    const database = open();
    link.methods.add_entry_link(database, "a", "b", "first");
    link.methods.add_entry_link(database, "a", "c", "second");
    link.methods.add_entry_link(database, "b", "a", "third");

    expect(link.methods.get_entry_link(database, "a", "c")).toMatchObject({ child_id: "a", parent_id: "c", note: "second" });
    link.methods.update_entry_link(database, "a", "c", { note: "changed" });
    expect(link.methods.list_entry_links(database).map((each) => [each.child_id, each.parent_id, each.note])).toEqual([["a", "b", "first"], ["a", "c", "changed"], ["b", "a", "third"]]);
    link.methods.remove_entry_link(database, "a", "b");
    expect(link.methods.list_entry_links(database, { child_id: "a" }).map((each) => each.parent_id)).toEqual(["c"]);
    expect(() => link.methods.get_entry_link(database, "a", "b")).toThrow("No entry link a/b");
    // @ts-expect-error -- every field of the key is given
    expect(() => link.methods.get_entry_link(database, "a")).toThrow();
  });

  it("refuses a blank key value, a key a record has and a link that names nothing, and writes over nothing", () => {
    const database = open();
    link.methods.add_entry_link(database, "a", "b", "first");

    expect(() => link.methods.add_entry_link(database, "a", "b", "again")).toThrow("There is already an entry link a/b");
    expect(() => link.methods.add_entry_link(database, "a", "  ", "blank")).toThrow("Entry link needs its parent id");
    // @ts-expect-error -- a key value is not null
    expect(() => link.methods.add_entry_link(database, null, "b", "none")).toThrow("Entry link needs its child id");
    expect(() => link.methods.add_entry_link(database, "nobody", "b", "lost")).toThrow("No child nobody");
    expect(link.methods.list_entry_links(database).map((each) => each.note)).toEqual(["first"]);
  });

  it("refuses to change a field of the key", () => {
    const database = open();
    link.methods.add_entry_link(database, "a", "b", "first");
    // @ts-expect-error -- update_ takes no field of the key
    expect(() => link.methods.update_entry_link(database, "a", "b", { parent_id: "c" })).toThrow("Parent id is not changed this way");
    expect(link.methods.get_entry_link(database, "a", "b").note).toBe("first");
  });

  it("takes a key of three fields, one of them named id and one a number", () => {
    const database = open();
    mark.methods.add_mark(database, "entry", "a", 1);
    mark.methods.add_mark(database, "item", "a", 1);
    mark.methods.add_mark(database, "entry", "a", 2);
    mark.methods.update_mark(database, "entry", "a", 2, { score: 0.5 });

    expect(mark.methods.get_mark(database, "entry", "a", 2)).toEqual({ kind: "entry", id: "a", rank: 2, score: 0.5 });
    expect(mark.methods.list_marks(database, { id: "a", kind: "entry" }).map((each) => each.rank)).toEqual([1, 2]);
    mark.methods.remove_mark(database, "entry", "a", 1);
    expect(mark.methods.list_marks(database).map((each) => [each.kind, each.id, each.rank])).toEqual([["entry", "a", 2], ["item", "a", 1]]);
    expect(() => mark.methods.add_mark(database, "entry", "a", 2)).toThrow("There is already a mark entry/a/2");
    // @ts-expect-error -- a choice in a key takes only its options
    expect(() => mark.methods.add_mark(database, "page", "a", 1)).toThrow("Kind must be one of entry, item");
    // @ts-expect-error -- a number in a key is a number
    expect(() => mark.methods.add_mark(database, "entry", "a", "1")).toThrow("Not a rank: 1");
  });

  it("names the key's fields to programs, each needed, in the key's order", () => {
    const names = (spec: { params?: readonly { name: string; optional?: boolean }[] }) => (spec.params ?? []).map((param) => (param.optional ? `${param.name}?` : param.name));
    expect(names(link.api.get_entry_link)).toEqual(["child_id", "parent_id"]);
    expect(names(link.api.add_entry_link)).toEqual(["child_id", "parent_id", "note"]);
    expect(names(link.api.update_entry_link)).toEqual(["child_id", "parent_id", "changes"]);
    expect(names(link.api.remove_entry_link)).toEqual(["child_id", "parent_id"]);
    expect(names(mark.api.get_mark)).toEqual(["kind", "id", "rank"]);
    expect(link.api.get_entry_link.params![0]!.schema).toEqual({ type: "string", description: hint, minLength: 1 });
    expect(mark.api.get_mark.params![2]!.schema).toEqual({ type: "integer", description: hint });
    expect(Object.keys((link.api.update_entry_link.params![2]!.schema as { properties: object }).properties)).toEqual(["note"]);
    expect(link.api.add_entry_link.description).toContain("Its child id and parent id together are its key, which is refused when blank or when an entry link has it already.");
    expect(source.api.remove_source.description).toBe('Deletes a source. The call is refused with "No source <source_id>" when there is no such source.');
  });

  it("refuses at declaration a key that cannot name a record, and what does not work with one yet", () => {
    expect(() => declare({ key: [] })).toThrow("pair's key is empty");
    expect(() => declare({ key: ["one", "three"] })).toThrow("pair's key names three, which is not one of its fields.");
    expect(() => declare({ key: ["one", "one"] })).toThrow("pair's key names one twice.");
    expect(() => declare({ key: ["one", "maybe"] }, { maybe: { type: "text", nullable: true, hint } })).toThrow("pair's maybe is part of its key, so it cannot be nullable.");
    expect(() => declare({ key: ["one", "day"] }, { day: { type: "date", hint } })).toThrow("pair's day is part of its key, so it must be text, an integer, a link or a choice.");
    expect(() => declare({ key: ["one", "at"] }, { at: { type: "text", required: true, created: true, hint } })).toThrow("pair's at is part of its key, so it cannot be created: true, changed: true or writable: false.");
    expect(() => declare({ add_with: ["two"] })).toThrow("add_pair takes two first, as part of the key, so add_with cannot name it");
    expect(() => declare({ history: true })).toThrow("pair has a key, so it cannot keep history");
    expect(() => declare({ given_id: true })).toThrow("pair has a key, which add_pair takes, so it cannot be given_id: true.");
    expect(() => declare({}, { under: { type: "link", to: "pairs", nullable: true, tree: true, hint } })).toThrow("pair has a key, so under cannot be tree: true");
    expect(() => declare({}, { other: { type: "link", to: "pairs", nullable: true, hint } })).toThrow("pair's other links to pairs, whose records have a key and no id, so no link can name one.");
    expect(() => declare({ order: "place" }, { place: { type: "integer", writable: false, hint } })).toThrow("pair has a key, so its order cannot be a field holding each record's place");
    expect(() => declare({ calls: ["list", "move"] })).toThrow("pair has no move_pair");
  });

  it("refuses a / in a text value of a key of several fields, which sync would take for another record", () => {
    const database = open();
    expect(() => link.methods.add_entry_link(database, "a/b", "c", "")).toThrow("Child id cannot contain /, which separates the values of an entry link's key");
    expect(() => link.methods.add_entry_link(database, "a", "b/c", "")).toThrow("Parent id cannot contain /");
    expect(link.methods.list_entry_links(database)).toEqual([]);
    expect(link.api.add_entry_link.description).toContain("A text value of the key that contains / is refused.");
    source.methods.add_source(database, "feeds/news", "News");
    expect(source.methods.get_source(database, "feeds/news").title).toBe("News");
    expect(source.api.add_source.description).not.toContain("/");
  });

  it("has no update_ when every field is part of the key, in its calls, its types and what it publishes", () => {
    const pair = define_entity({ name: "pair", plural: "pairs", label: "Pair", table: "pairs", fields: { one: { type: "text", required: true, hint }, two: { type: "integer", required: true, hint } }, add_with: [], order: "one", key: ["one", "two"] });
    expect(Object.keys(pair.methods)).toEqual(["list_pairs", "get_pair", "add_pair", "remove_pair"]);
    expect(Object.keys(pair.api)).toEqual(["list_pairs", "get_pair", "add_pair", "remove_pair"]);
    expect(pair.api.add_pair.description).toBe("Adds a pair. Its one and two together are its key, which is refused when blank or when a pair has it already. A text value of the key that contains / is refused.");
    // @ts-expect-error -- nothing is left to change
    expect(pair.methods.update_pair).toBeUndefined();
    expect(() => declare({ calls: ["list", "update"] })).toThrow("pair has no update_pair: every one of its fields is part of its key");
    expect(Object.keys(link.methods)).toContain("update_entry_link");
  });

  it("leaves a migration that gives an entity a key, or another key, to be written by hand", () => {
    const unkeyed = define_entity({ name: "source", plural: "sources", label: "Source", table: "sources", fields: source.fields, add_with: ["source_id", "title"], order: "source_id" });
    expect(() => entity_migration(unkeyed, source)).toThrow("sources's key changed: write that migration by hand");
    expect(() => entity_migration(source, unkeyed)).toThrow("sources's key changed: write that migration by hand");
    expect(() => entity_migration(link, { ...link, key: ["parent_id", "child_id"] })).toThrow("entry_links's key changed: write that migration by hand");
    expect(entity_migration(link, link)).toBe("");
  });

  it("gives Drizzle the same table: no id column and the key as its primary key", () => {
    const links = getTableConfig(drizzle_table(link, { references: { child_id: () => drizzle_table({ table: "entries", fields: {} }).id } }));
    expect(links.columns.map((column) => [column.name, column.primary])).toEqual([["child_id", false], ["parent_id", false], ["note", false], ["updated_at", false]]);
    expect(links.primaryKeys.map((primary) => primary.columns.map((column) => column.name))).toEqual([["child_id", "parent_id"]]);

    const sources = drizzle_table(source);
    expect(getTableConfig(sources).columns.map((column) => [column.name, column.primary, column.notNull])).toEqual([["source_id", true, true], ["title", false, true]]);
    expect(getTableConfig(sources).primaryKeys).toEqual([]);
    // @ts-expect-error -- a table with a key has no id column
    expect(sources.id).toBeUndefined();
    expect(getTableConfig(drizzle_table(mark)).primaryKeys[0]!.columns.map((column) => column.name)).toEqual(["kind", "id", "rank"]);
  });

  it("syncs a record by its key between two devices", () => {
    const engine = create_sync_engine({ tables: [{ name: "entries", key_columns: ["id"] }, link.synced_table] });
    const push = (from: SqlDatabase, to: SqlDatabase): void => {
      const receiver = engine.read_state(to).site;
      const outgoing = engine.collect_changes_since(from, engine.read_peer(from, receiver).sent_seq, receiver);
      engine.write_peer(from, receiver, { site: receiver, sent_seq: outgoing.up_to_seq });
      engine.apply_changes(to, outgoing.changes);
    };
    const [phone, desktop] = [open(), open()];
    engine.install(phone);
    engine.install(desktop);

    link.methods.add_entry_link(phone, "a", "b", "from the phone");
    link.methods.add_entry_link(phone, "a", "c", "to go");
    push(phone, desktop);
    expect(link.methods.list_entry_links(desktop).map((each) => [each.child_id, each.parent_id, each.note])).toEqual([["a", "b", "from the phone"], ["a", "c", "to go"]]);

    link.methods.update_entry_link(desktop, "a", "b", { note: "from the desktop" });
    link.methods.remove_entry_link(desktop, "a", "c");
    push(desktop, phone);
    expect(link.methods.list_entry_links(phone).map((each) => [each.child_id, each.parent_id, each.note])).toEqual([["a", "b", "from the desktop"]]);
  });
});

describe("an entity without a key", () => {
  const plain = define_entity({ name: "item", plural: "items", label: "Item", table: "items", fields: { title: { type: "text", hint } }, add_with: ["title"], order: "title" });

  it("lists the one record whose id is asked for", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(plain.create_sql);
    const first = plain.methods.add_item(database, "First");
    plain.methods.add_item(database, "Second");

    expect(plain.methods.list_items(database, { id: first }).map((each) => each.title)).toEqual(["First"]);
    expect(plain.methods.list_items(database, { id: "none" })).toEqual([]);
    expect("key" in plain).toBe(false);
    expect(plain.synced_table.key_columns).toEqual(["id"]);
  });
});
