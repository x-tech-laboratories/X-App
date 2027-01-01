// An entity kept in an order, and one that is a tree: where a record is put, how move_ renumbers, and what is refused.

import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { define_entity, order_field, type EntityField } from "../src/entity.ts";
import { migrate, type SqlDatabase } from "../src/sql.ts";
import { create_sync_engine } from "../src/sync_engine.ts";

// ── Setup ────────────────────────────────────────────────────────────────────

const fields = {
  list_id: { type: "link", to: "lists", must_exist: true, on_delete: "cascade", hint: "The list it is on." },
  title: { type: "text", title: true, hint: "What to do." },
  parent_id: { type: "link", to: "tasks", nullable: true, tree: true, hint: "The task it sits under." },
  position: { type: "integer", writable: false, hint: "Its place among the tasks beside it." },
} satisfies Record<string, EntityField>;

const shape = { name: "task", plural: "tasks", label: "Task", table: "tasks", fields, add_with: ["list_id", "title"] } as const;
const task = define_entity({ ...shape, order: "position" });
const { add_task, update_task, move_task, remove_task, list_tasks } = task.methods;

function open_device(): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  migrate(database, [`CREATE TABLE lists (id TEXT PRIMARY KEY); INSERT INTO lists VALUES ('l1'), ('l2'); ${task.create_sql}`]);
  return database;
}

// The titles under one task of one list, each with its place.
function placed(database: SqlDatabase, parent_id: string | null = null, list_id = "l1"): string[] {
  return list_tasks(database, { list_id, parent_id }).map((row) => `${row.title}:${row.position}`);
}

// A list's tasks a, b, c and d at the top level, by title.
function four(database: SqlDatabase): Record<"a" | "b" | "c" | "d", string> {
  return { a: add_task(database, "l1", "a"), b: add_task(database, "l1", "b"), c: add_task(database, "l1", "c"), d: add_task(database, "l1", "d") };
}

const cycle = "A task cannot go under itself or one under it";
const other_scope = "A task can only go under one with the same list id";

// ── Order ────────────────────────────────────────────────────────────────────

describe("an entity kept in an order", () => {
  it("finds the field holding each record's place, a number only move_ writes", () => {
    expect(order_field({ fields, order: "position" })).toBe("position");
    expect(order_field({ fields, order: "position, id" })).toBeUndefined();
    expect(order_field({ fields, order: "title" })).toBeUndefined();
    expect(order_field({ fields: { position: { type: "integer", hint: "" } }, order: "position" })).toBeUndefined();
    expect(order_field({ fields })).toBeUndefined();
  });

  it("puts a new record last among those of its scope", () => {
    const database = open_device();
    four(database);
    add_task(database, "l2", "other");

    expect(placed(database)).toEqual(["a:0", "b:1", "c:2", "d:3"]);
    expect(placed(database, null, "l2")).toEqual(["other:0"]);
  });

  it("lists by place, then by id where two records have the same place", () => {
    const database = open_device();
    const ids = Object.values(four(database));

    database.exec("UPDATE tasks SET position = 0");

    expect(list_tasks(database).map((row) => row.id)).toEqual(ids.toSorted());
  });

  it("moves a record within its scope and numbers the places from 0 with no gaps", () => {
    const database = open_device();
    const { a, c } = four(database);
    add_task(database, "l2", "other");

    move_task(database, c, 0);
    expect(placed(database)).toEqual(["c:0", "a:1", "b:2", "d:3"]);

    move_task(database, a, 2);
    expect(placed(database)).toEqual(["c:0", "b:1", "a:2", "d:3"]);

    database.exec("UPDATE tasks SET position = position * 7 + 3 WHERE list_id = 'l1'");
    move_task(database, a, 1);
    expect(placed(database)).toEqual(["c:0", "a:1", "b:2", "d:3"]);
    expect(placed(database, null, "l2")).toEqual(["other:0"]);
  });

  it("moves a record last when no place is given, or one past the end", () => {
    const database = open_device();
    const { a, b } = four(database);

    move_task(database, a);
    expect(placed(database)).toEqual(["b:0", "c:1", "d:2", "a:3"]);

    move_task(database, b, null);
    expect(placed(database)).toEqual(["c:0", "d:1", "a:2", "b:3"]);

    move_task(database, a, 99);
    expect(placed(database)).toEqual(["c:0", "d:1", "b:2", "a:3"]);
    expect(() => move_task(database, a, -1)).toThrow("Not a place: -1");
    expect(() => move_task(database, a, 1.5)).toThrow("Not a place: 1.5");
    expect(() => move_task(database, "nobody", 0)).toThrow("No task nobody");
  });

  it("places a record again when update_ changes a link of its scope", () => {
    const database = open_device();
    const { a, b, d } = four(database);
    add_task(database, "l2", "other");

    update_task(database, b, { parent_id: d });
    expect(placed(database)).toEqual(["a:0", "c:1", "d:2"]);
    expect(placed(database, d)).toEqual(["b:0"]);

    update_task(database, a, { list_id: "l2", title: "moved" });
    expect(placed(database)).toEqual(["c:0", "d:1"]);
    expect(placed(database, null, "l2")).toEqual(["other:0", "moved:1"]);

    update_task(database, a, { title: "renamed" });
    expect(placed(database, null, "l2")).toEqual(["other:0", "renamed:1"]);
    expect(() => update_task(database, a, { position: 0 } as object)).toThrow("Position is not changed this way");
  });

  it("leaves every place as it was when a move fails part-way", () => {
    const database = open_device();
    const { a, b } = four(database);
    database.exec("CREATE TRIGGER stop_d BEFORE UPDATE OF position ON tasks WHEN new.title = 'd' BEGIN SELECT RAISE(ABORT, 'stopped'); END");

    expect(() => move_task(database, a)).toThrow("stopped");
    expect(placed(database)).toEqual(["a:0", "b:1", "c:2", "d:3"]);

    database.exec("BEGIN");
    update_task(database, b, { title: "kept" });
    expect(() => move_task(database, a)).toThrow("stopped");
    database.exec("COMMIT");

    expect(placed(database)).toEqual(["a:0", "kept:1", "c:2", "d:3"]);
  });

  it("puts a record last after remove_ left a gap, and closes the gap at the next move", () => {
    const database = open_device();
    const { b } = four(database);

    remove_task(database, b);
    expect(placed(database)).toEqual(["a:0", "c:2", "d:3"]);

    const e = add_task(database, "l1", "e");
    expect(placed(database)).toEqual(["a:0", "c:2", "d:3", "e:4"]);

    move_task(database, e, 1);
    expect(placed(database)).toEqual(["a:0", "e:1", "c:2", "d:3"]);
  });

  it("carries a move to another device, every record that took another place", () => {
    const engine = create_sync_engine({ tables: [{ name: "lists", key_columns: ["id"] }, task.synced_table] });
    const [here, there] = [open_device(), open_device()];
    engine.install(here);
    engine.install(there);
    const push = (): void => {
      const receiver = engine.read_state(there).site;
      const outgoing = engine.collect_changes_since(here, engine.read_peer(here, receiver).sent_seq, receiver);
      engine.write_peer(here, receiver, { site: receiver, sent_seq: outgoing.up_to_seq });
      engine.apply_changes(there, outgoing.changes);
    };
    const { c, d } = four(here);
    push();

    move_task(here, c, 0);
    move_task(here, d, 0, c);
    push();

    expect(placed(there)).toEqual(["c:0", "a:1", "b:2"]);
    expect(placed(there, c)).toEqual(["d:0"]);
  });
});

// ── Tree ─────────────────────────────────────────────────────────────────────

describe("an entity that is a tree", () => {
  it("moves a record under another and renumbers the scope it left and the one it joined", () => {
    const database = open_device();
    const { a, b, c, d } = four(database);

    move_task(database, b, undefined, d);
    expect(placed(database)).toEqual(["a:0", "c:1", "d:2"]);
    expect(placed(database, d)).toEqual(["b:0"]);

    move_task(database, a, 0, d);
    expect(placed(database)).toEqual(["c:0", "d:1"]);
    expect(placed(database, d)).toEqual(["a:0", "b:1"]);

    move_task(database, b, 0, null);
    expect(placed(database)).toEqual(["b:0", "c:1", "d:2"]);
    expect(placed(database, d)).toEqual(["a:0"]);

    move_task(database, c, 0);
    expect(placed(database)).toEqual(["c:0", "b:1", "d:2"]);
  });

  it("refuses a record under itself or under one below it, in move_ and in update_", () => {
    const database = open_device();
    const { a, b, c } = four(database);
    move_task(database, b, 0, a);
    move_task(database, c, 0, b);

    expect(() => move_task(database, a, 0, a)).toThrow(cycle);
    expect(() => move_task(database, a, 0, c)).toThrow(cycle);
    expect(() => update_task(database, a, { parent_id: a })).toThrow(cycle);
    expect(() => update_task(database, a, { parent_id: c })).toThrow(cycle);

    expect(placed(database)).toEqual(["a:0", "d:1"]);
    expect(placed(database, a)).toEqual(["b:0"]);
    expect(placed(database, b)).toEqual(["c:0"]);
  });

  it("refuses a parent that is not there", () => {
    const database = open_device();
    const { a } = four(database);

    expect(() => move_task(database, a, 0, "nobody")).toThrow("No parent nobody");
    expect(() => update_task(database, a, { parent_id: "nobody" })).toThrow("No parent nobody");
    expect(placed(database)).toEqual(["a:0", "b:1", "c:2", "d:3"]);
  });

  it("refuses a parent of another scope, in add_, move_ and update_", () => {
    const database = open_device();
    const { a, b } = four(database);
    const other = add_task(database, "l2", "other");
    const nested = define_entity({ ...shape, add_with: ["list_id", "title", "parent_id"], order: "position" });

    expect(() => nested.methods.add_task(database, "l1", "e", other)).toThrow(other_scope);
    expect(() => move_task(database, a, 0, other)).toThrow(other_scope);
    expect(() => update_task(database, a, { parent_id: other })).toThrow(other_scope);
    expect(() => update_task(database, a, { list_id: "l2", parent_id: b })).toThrow(other_scope);

    expect(placed(database)).toEqual(["a:0", "b:1", "c:2", "d:3"]);
    expect(placed(database, null, "l2")).toEqual(["other:0"]);

    nested.methods.add_task(database, "l2", "under", other);
    update_task(database, a, { list_id: "l2", parent_id: other });

    expect(placed(database, other, "l2")).toEqual(["under:0", "a:1"]);
    expect(placed(database)).toEqual(["b:0", "c:1", "d:2"]);
  });

  it("takes the records under a record along when update_ gives it another scope", () => {
    const database = open_device();
    const { a, b, c, d } = four(database);
    add_task(database, "l2", "other");
    move_task(database, b, 0, a);
    move_task(database, c, 1, a);
    move_task(database, d, 0, c);

    update_task(database, a, { list_id: "l2" });

    expect(placed(database)).toEqual([]);
    expect(placed(database, null, "l2")).toEqual(["other:0", "a:1"]);
    expect(placed(database, a, "l2")).toEqual(["b:0", "c:1"]);
    expect(placed(database, c, "l2")).toEqual(["d:0"]);
    expect(list_tasks(database, { list_id: "l1" })).toEqual([]);

    update_task(database, c, { list_id: "l1" });

    expect(placed(database)).toEqual(["c:0"]);
    expect(placed(database, c)).toEqual(["d:0"]);
    expect(placed(database, a, "l2")).toEqual(["b:0"]);
    expect(list_tasks(database, { list_id: "l1" })).toHaveLength(2);
  });

  it("keeps a tree with no order free of cycles and in one scope", () => {
    const loose = define_entity({ ...shape, fields: { ...fields, position: { type: "integer", hint: "Its place." } }, order: "title" });
    const database = open_device();
    const a = loose.methods.add_task(database, "l1", "a");
    const b = loose.methods.add_task(database, "l1", "b");
    const other = loose.methods.add_task(database, "l2", "other");
    loose.methods.update_task(database, b, { parent_id: a });

    expect(() => loose.methods.update_task(database, a, { parent_id: b })).toThrow(cycle);
    expect(() => loose.methods.update_task(database, a, { parent_id: a })).toThrow(cycle);
    expect(() => loose.methods.update_task(database, a, { parent_id: other })).toThrow(other_scope);
    loose.methods.update_task(database, a, { list_id: "l2" });

    expect(loose.methods.list_tasks(database, { list_id: "l2" }).map((row) => [row.title, row.parent_id])).toEqual([["a", null], ["b", a], ["other", null]]);
    expect("move_task" in loose.methods).toBe(false);
  });

  it("takes only a nullable link to its own table as the tree link, and only one", () => {
    const elsewhere = { ...fields, parent_id: { type: "link", to: "lists", nullable: true, tree: true, hint: "" } } satisfies Record<string, EntityField>;
    const second = { ...fields, other_id: { type: "link", to: "tasks", nullable: true, tree: true, hint: "" } } satisfies Record<string, EntityField>;

    expect(() => define_entity({ ...shape, fields: elsewhere, order: "position" })).toThrow("task's parent_id is tree: true, so it must be a nullable link to tasks.");
    expect(() => define_entity({ ...shape, fields: second, order: "position" })).toThrow("task has more than one tree: true link: parent_id, other_id.");
  });
});

// ── Calls ────────────────────────────────────────────────────────────────────

describe("move_ among an entity's calls", () => {
  it("is offered and described for programs, with the tree link as its last argument", () => {
    expect(Object.keys(task.methods)).toEqual(["list_tasks", "get_task", "add_task", "update_task", "remove_task", "move_task"]);
    expect(Object.keys(task.api)).toEqual(["list_tasks", "get_task", "add_task", "update_task", "remove_task", "move_task"]);
    expect(task.call_names.move).toBe("move_task");
    expect(task.api.move_task.params.map((param) => [param.name, param.optional ?? false])).toEqual([["id", false], ["position", true], ["parent_id", true]]);
    expect(task.api.move_task.description).toContain("Places count from 0");
    expect(task.api.add_task.description).toContain("It goes last among the tasks with the same list id and parent id.");
    const changes = task.api.update_task.params[1]!.schema as { properties: Record<string, unknown> };
    expect(Object.keys(changes.properties)).toEqual(["list_id", "title", "parent_id"]);
  });

  it("is offered alone or under an older name when the entity says so", () => {
    const narrow = define_entity({ ...shape, order: "position", calls: ["list", "move"], aliases: { reorder_task: "move" } });

    expect(Object.keys(narrow.api)).toEqual(["list_tasks", "move_task", "reorder_task"]);
    expect(narrow.api.reorder_task.description).toContain("The older name of move_task.");
  });

  it("takes no tree argument where the entity is not a tree", () => {
    const flat_fields = { title: fields.title, position: fields.position } satisfies Record<string, EntityField>;
    const flat = define_entity({ name: "row", plural: "rows", label: "Row", table: "rows", fields: flat_fields, add_with: ["title"], order: "position" });
    const database = new DatabaseSync(":memory:");
    migrate(database, [flat.create_sql]);
    const first = flat.methods.add_row(database, "first");
    flat.methods.add_row(database, "second");

    flat.methods.move_row(database, first);

    expect(flat.api.move_row.params.map((param) => param.name)).toEqual(["id", "position"]);
    expect(flat.api.move_row.description).toContain("among all the rows");
    expect(flat.methods.list_rows(database).map((row) => `${row.title}:${row.position}`)).toEqual(["second:0", "first:1"]);
  });

  it("is refused at definition for an entity with no order, and so is a place given to add_", () => {
    const refusal = "task has no move_task: its order names no field that holds each task's place, a number with writable: false";

    expect(() => define_entity({ ...shape, order: "title", calls: ["list", "move"] })).toThrow(refusal);
    expect(() => define_entity({ ...shape, order: "title", aliases: { reorder_task: "move" } })).toThrow(refusal);
    expect(() => define_entity({ ...shape, add_with: ["list_id", "position"], order: "position" })).toThrow("add_task puts a task last itself, so it cannot take position");
  });

  it("leaves an entity whose place field anyone may write as it was", () => {
    const loose_fields = { ...fields, position: { type: "integer", hint: "Its place among the tasks beside it." } } satisfies Record<string, EntityField>;
    const loose = define_entity({ ...shape, fields: loose_fields, order: "position" });
    const by_sql = define_entity({ ...shape, fields: loose_fields, order: "rowid" });
    const database = open_device();

    const first = loose.methods.add_task(database, "l1", "first");
    const second = loose.methods.add_task(database, "l1", "second");
    loose.methods.update_task(database, first, { position: 5 });

    expect(Object.keys(loose.methods)).toEqual(["list_tasks", "get_task", "add_task", "update_task", "remove_task"]);
    expect(loose.call_names).toEqual(by_sql.call_names);
    expect(loose.api).toEqual(by_sql.api);
    expect(loose.create_sql).toBe(task.create_sql);
    expect(loose.create_sql).toBe(by_sql.create_sql);
    expect(loose.methods.list_tasks(database).map((row) => [row.id, row.position])).toEqual([[second, 0], [first, 5]]);
  });
});
