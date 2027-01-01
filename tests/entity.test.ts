import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { column_sql, define_entity, entity_migration, plural_of, type EntityField } from "../src/entity.ts";
import { migrate, type SqlDatabase } from "../src/sql.ts";
import { create_sync_engine } from "../src/sync_engine.ts";

const fields = {
  list_id: { type: "link", to: "lists", must_exist: true, writable: false, hint: "The list it is on." },
  day: { type: "date", hint: "When it is due." },
  title: { type: "text", title: true, hint: "What to do." },
  cost: { type: "money", places: 2, hint: "What it costs." },
  size: { type: "choice", options: ["small", "large"], hint: "How big it is." },
  done: { type: "boolean", hint: "Whether it is done." },
  parent_id: { type: "link", to: "items", nullable: true, hint: "The item it sits under." },
} satisfies Record<string, EntityField>;

const item = define_entity({ name: "item", plural: "items", label: "Item", table: "items", fields, add_with: ["list_id", "day"], order: "day, rowid", history: true, aliases: { delete_item: "remove" } });

const engine = create_sync_engine({ tables: [{ name: "lists", key_columns: ["id"] }, item.synced_table] });

function open_device(): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  migrate(database, [`CREATE TABLE lists (id TEXT PRIMARY KEY); INSERT INTO lists VALUES ('l1'); ${item.create_sql}`]);
  engine.install(database);
  return database;
}

function push(from: SqlDatabase, to: SqlDatabase): void {
  const receiver = engine.read_state(to).site;
  const outgoing = engine.collect_changes_since(from, engine.read_peer(from, receiver).sent_seq, receiver);
  engine.write_peer(from, receiver, { site: receiver, sent_seq: outgoing.up_to_seq });
  engine.apply_changes(to, outgoing.changes);
}

type Call = (database: SqlDatabase, ...args: unknown[]) => unknown;
const call = (name: string) => (item.methods as unknown as Record<string, Call>)[name]!;

describe("define_entity", () => {
  it("stores each type as frozen SQL", () => {
    const sql = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, column_sql(field)]));
    expect(sql).toEqual({
      list_id: "TEXT NOT NULL",
      day: "TEXT NOT NULL",
      title: "TEXT NOT NULL DEFAULT ''",
      cost: "REAL NOT NULL DEFAULT 0",
      size: "TEXT NOT NULL DEFAULT 'small'",
      done: "INTEGER NOT NULL DEFAULT 0",
      parent_id: "TEXT",
    });
    expect(column_sql({ type: "markdown", hint: "" })).toBe("TEXT NOT NULL DEFAULT ''");
    expect(column_sql({ type: "number", hint: "" })).toBe("REAL NOT NULL DEFAULT 0");
    expect(column_sql({ type: "text", nullable: true, hint: "" })).toBe("TEXT");
    expect(column_sql({ type: "markdown", nullable: true, hint: "" })).toBe("TEXT");
    expect(column_sql({ type: "json", nullable: true, hint: "" })).toBe("TEXT");
    expect(column_sql({ type: "number", nullable: true, hint: "" })).toBe("REAL");
    expect(column_sql({ type: "integer", nullable: true, hint: "" })).toBe("INTEGER");
    expect(column_sql({ type: "boolean", nullable: true, hint: "" })).toBe("INTEGER");
    expect(column_sql({ type: "choice", nullable: true, options: ["a", "b"], hint: "" })).toBe("TEXT");
  });

  it("adopts a table that matches it and names what differs in one that does not", () => {
    expect(item.schema_problems(open_device())).toEqual([]);
    const other = new DatabaseSync(":memory:");
    other.exec("CREATE TABLE items (id TEXT PRIMARY KEY, list_id TEXT NOT NULL, day TEXT NOT NULL, title TEXT, cost REAL NOT NULL DEFAULT 0, size TEXT NOT NULL DEFAULT 'small', done INTEGER NOT NULL DEFAULT 0)");
    expect(item.schema_problems(other)).toEqual(["items.title is TEXT, not TEXT NOT NULL DEFAULT ''", "items has no column parent_id"]);
  });

  it("adds, changes, lists, reads and removes records, taking only values each field takes", () => {
    const database = open_device();
    const late = call("add_item")(database, "l1", "2026-08-31") as string;
    const early = call("add_item")(database, "l1", "2026-08-01") as string;
    call("update_item")(database, late, { day: "", title: "Groceries", cost: 54.321, done: true, parent_id: "" });
    expect(() => call("update_item")(database, late, { size: "huge" })).toThrow('Size must be one of small, large, not "huge"');
    call("update_item")(database, early, { parent_id: late, size: "large" });

    expect((call("list_items")(database) as { id: string }[]).map((row) => row.id)).toEqual([early, late]);
    expect(call("get_item")(database, late)).toEqual({ id: late, list_id: "l1", day: "2026-08-31", title: "Groceries", cost: 54.32, size: "small", done: 1, parent_id: null });
    expect(call("list_items")(database, { parent_id: late })).toHaveLength(1);
    expect(() => call("add_item")(database, "l1", "2026-02-30")).toThrow("Not a day: 2026-02-30");
    expect(() => call("add_item")(database, "nowhere", "2026-02-03")).toThrow("No list nowhere");
    expect(() => call("update_item")(database, late, { list_id: "l2" })).toThrow("List id is not changed this way");

    call("delete_item")(database, late);
    expect(() => call("get_item")(database, late)).toThrow(`No item ${late}`);
  });

  it("adds a record with a value for every required field", () => {
    const required = { ...fields, amount: { type: "number", required: true, hint: "" } } satisfies Record<string, EntityField>;
    expect(column_sql(required.amount)).toBe("REAL NOT NULL");
    expect(() => define_entity({ name: "item", plural: "items", label: "Item", table: "items", fields: required, add_with: ["list_id", "day"], order: "day" })).toThrow("add_item must take amount, which every item needs");
    expect(() => define_entity({ name: "item", plural: "items", label: "Item", table: "items", fields: required, add_with: ["list_id", "day"], order: "day", calls: ["get"] })).not.toThrow();
  });

  it("names its records in the plural by the usual endings, unless given one", () => {
    expect(["Exercise", "Grocery item", "Category", "Box", "Day", "Match"].map(plural_of)).toEqual(["Exercises", "Grocery items", "Categories", "Boxes", "Days", "Matches"]);
    expect(item.plural_label).toBe("Items");
    expect(define_entity({ name: "person", plural: "people", label: "Person", plural_label: "People", table: "people", fields: {}, add_with: [], order: "rowid" }).plural_label).toBe("People");
  });

  it("names the column of the device a record is about for sync, by its field", () => {
    const device_field = { device: { type: "text", column: "device_id", hint: "The device it is about." } } satisfies Record<string, EntityField>;
    expect(define_entity({ name: "token", plural: "tokens", label: "Token", table: "tokens", fields: device_field, add_with: ["device"], order: "rowid", device_column: "device" }).synced_table.device_column).toBe("device_id");
    expect(item.synced_table.device_column).toBeUndefined();
    expect(() => define_entity({ name: "token", plural: "tokens", label: "Token", table: "tokens", fields: device_field, add_with: [], order: "rowid", device_column: "missing" as "device" })).toThrow("token's device_column missing is not one of its fields.");
  });

  it("describes its calls for programs, aliases included", () => {
    expect(Object.keys(item.api)).toEqual(["list_items", "get_item", "add_item", "update_item", "remove_item", "delete_item"]);
    expect(item.api.add_item!.params.map((param) => param.name)).toEqual(["list_id", "day"]);
    const changes = item.api.update_item!.params[1]!.schema as { properties: Record<string, unknown> };
    expect(Object.keys(changes.properties)).not.toContain("list_id");
    expect(changes.properties.parent_id).toEqual({ type: ["string", "null"], description: "The item it sits under." });
    expect(item.api.remove_item!.destructive).toBe(true);
    expect(item.api.delete_item!.description).toContain("The older name of remove_item.");
  });

  it("offers only the calls named, with their aliases", () => {
    const narrow = define_entity({ name: "item", plural: "items", label: "Item", table: "items", fields, add_with: [], order: "day", calls: ["get", "remove"], aliases: { delete_item: "remove" } });
    expect(Object.keys(narrow.methods)).toEqual(["get_item", "remove_item", "delete_item"]);
    expect(Object.keys(narrow.api)).toEqual(["get_item", "remove_item", "delete_item"]);
  });

  it("keeps versions of each record and restores one", () => {
    const database = open_device();
    item.history!.install(database);
    const id = call("add_item")(database, "l1", "2026-08-01") as string;
    item.history!.record(database);
    call("update_item")(database, id, { title: "Bread" });
    item.history!.record(database);
    const versions = item.history!.read_versions(database, id);
    item.history!.restore(database, versions.at(-1)!.id);
    expect((call("get_item")(database, id) as { title: string }).title).toBe("");
  });
});

describe("two devices", () => {
  it("converge: different fields both kept, one value for the same field, a removal against an edit removed", () => {
    const phone = open_device();
    const desktop = open_device();
    const id = call("add_item")(phone, "l1", "2026-08-01") as string;
    push(phone, desktop);

    call("update_item")(phone, id, { title: "Bread" });
    call("update_item")(desktop, id, { cost: 3 });
    call("update_item")(desktop, id, { size: "large" });
    call("update_item")(phone, id, { size: "small" });
    push(phone, desktop);
    push(desktop, phone);
    expect(call("get_item")(phone, id)).toEqual(call("get_item")(desktop, id));
    expect(call("get_item")(phone, id)).toMatchObject({ title: "Bread", cost: 3 });

    call("remove_item")(phone, id);
    call("update_item")(desktop, id, { title: "Rye" });
    push(phone, desktop);
    push(desktop, phone);
    expect(call("list_items")(phone)).toEqual(call("list_items")(desktop));
  });

  it("restore a version saved before a field was added, the field taking its default", () => {
    const database = open_device();
    item.history!.install(database);
    const id = call("add_item")(database, "l1", "2026-08-01") as string;
    item.history!.record(database);
    call("update_item")(database, id, { title: "Bread" });
    item.history!.record(database);

    const later = define_entity({ name: "item", plural: "items", label: "Item", table: "items", fields: { ...fields, notes: { type: "markdown", hint: "" } }, add_with: ["list_id", "day"], order: "day", history: true });
    database.exec(entity_migration(item, later));
    later.history!.install(database);
    later.history!.restore(database, later.history!.read_versions(database, id).at(-1)!.id);
    expect(later.methods.get_item(database, id)).toMatchObject({ title: "", notes: "" });
  });

  it("carry a field added by a generated migration", () => {
    const later = define_entity({ name: "item", plural: "items", label: "Item", table: "items", fields: { ...fields, notes: { type: "markdown", hint: "More about it." } }, add_with: ["list_id", "day"], order: "day, rowid" });
    const step = entity_migration(item, later);
    expect(step).toBe("ALTER TABLE items ADD COLUMN notes TEXT NOT NULL DEFAULT '';");
    expect(() => entity_migration(later, item)).toThrow("notes was removed");
    expect(() => entity_migration(item, { ...later, fields: { ...later.fields, due: { type: "date", hint: "" } } })).toThrow("due needs a value");
    expect(() => entity_migration(item, { ...later, fields: { ...later.fields, weight: { type: "number", required: true, hint: "" } } })).toThrow("weight needs a value");

    const phone = open_device();
    const desktop = open_device();
    for (const database of [phone, desktop]) {
      database.exec(step);
      engine.install(database);
      expect(later.schema_problems(database)).toEqual([]);
    }
    const id = later.methods.add_item(phone, "l1", "2026-08-01");
    (later.methods.update_item as unknown as Call)(phone, id, { notes: "Rye, sliced." });
    push(phone, desktop);
    expect((later.methods.get_item as unknown as Call)(desktop, id)).toMatchObject({ notes: "Rye, sliced." });
  });
});
