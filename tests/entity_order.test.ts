// An entity kept in an order, and one that is a tree: where a record is put, how move_ renumbers, and what is refused.

import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { define_entity, order_field, type EntityField } from "../src/entity.ts";
import { migrate, type SqlDatabase } from "../src/sql.ts";
import { create_sync_engine } from "../src/sync_engine.ts";
import { can_drop, move_for_drop, moves_for_drop, type DropPlacement } from "../src/web/tree.ts";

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

// ── A drop's place ───────────────────────────────────────────────────────────

describe("a drop in a tree on screen", () => {
  it("gives the place move_ takes, also moving down and among records with the same place", () => {
    const database = open_device();
    const ids = four(database);
    database.exec("UPDATE tasks SET position = 0");
    const by_id = [ids.a, ids.b, ids.c, ids.d].sort();
    const rows = () => list_tasks(database, { list_id: "l1" });
    const row = (id: string) => rows().find((each) => each.id === id)!;

    const down = move_for_drop(row(by_id[0]!), row(by_id[2]!), "after", rows());
    move_task(database, by_id[0]!, down.place, down.parent_id);
    expect(rows().filter((each) => each.parent_id === null).map((each) => each.id)).toEqual([by_id[1], by_id[2], by_id[0], by_id[3]]);

    const inside = move_for_drop(row(by_id[3]!), row(by_id[1]!), "inside", rows());
    move_task(database, by_id[3]!, inside.place, inside.parent_id);
    const up = move_for_drop(row(by_id[0]!), row(by_id[3]!), "before", rows());
    move_task(database, by_id[0]!, up.place, up.parent_id);
    expect(list_tasks(database, { list_id: "l1", parent_id: by_id[1]! }).map((each) => `${each.id}:${each.position}`)).toEqual([`${by_id[0]}:0`, `${by_id[3]}:1`]);
    expect(list_tasks(database, { list_id: "l1", parent_id: null }).map((each) => `${each.id}:${each.position}`)).toEqual([`${by_id[1]}:0`, `${by_id[2]}:1`]);
  });
});

describe("several rows dropped together", () => {
  it("land in a run at the drop, in the order dragged, when move_ makes the moves one at a time", () => {
    const database = open_device();
    let seed = 20270101;
    const random = (below: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * below);
    };
    const insert = database.prepare("INSERT INTO tasks (id, list_id, title, parent_id, position) VALUES (?, 'l1', ?, ?, ?)");
    const placements: DropPlacement[] = ["before", "after", "inside"];
    let drops = 0;

    for (let round = 0; round < 400; round += 1) {
      database.exec("DELETE FROM tasks");
      for (let each = 0; each < 8; each += 1) insert.run(`t${each}`, `t${each}`, each > 0 && random(3) === 0 ? `t${random(Math.min(each, 3))}` : null, random(3));
      const rows = list_tasks(database, { list_id: "l1" });
      const dragged = rows.filter(() => random(3) === 0).sort(() => random(2) - 0.5);
      const targets = rows.filter((row) => !dragged.includes(row) && dragged.every((each) => can_drop(each.id, row.id, rows)));
      if (dragged.length === 0 || targets.length === 0) continue;
      const target = targets[random(targets.length)]!;
      const placement = placements[random(3)]!;
      const under = placement === "inside" ? target.id : target.parent_id;
      const kept = rows.filter((row) => row.parent_id === under && !dragged.includes(row)).map((row) => row.id);
      const at = placement === "inside" ? kept.length : kept.indexOf(target.id) + (placement === "after" ? 1 : 0);
      const wanted = [...kept.slice(0, at), ...dragged.map((row) => row.id), ...kept.slice(at)];

      moves_for_drop(dragged, target, placement, rows).forEach((move, index) => move_task(database, dragged[index]!.id, move.place, move.parent_id));
      expect(list_tasks(database, { list_id: "l1", parent_id: under }).map((row) => row.id), `round ${round}: ${dragged.map((row) => row.id).join(",")} ${placement} ${target.id}`).toEqual(wanted);
      drops += 1;
    }
    expect(drops).toBeGreaterThan(300);
  });
});

// ── Removal ──────────────────────────────────────────────────────────────────

describe("removing a record of a tree", () => {
  const note = define_entity({ name: "note", plural: "notes", label: "Note", table: "notes", fields: { task_id: { type: "link", to: "tasks", on_delete: "cascade", hint: "The task it is on." } }, add_with: ["task_id"], order: "id" });
  const kept = define_entity({ ...shape, order: "position", history: true });

  function open_tree() {
    const database = new DatabaseSync(":memory:");
    database.exec(`PRAGMA foreign_keys = ON; CREATE TABLE lists (id TEXT PRIMARY KEY); INSERT INTO lists VALUES ('l1'), ('l2'); ${task.create_sql}; ${note.create_sql}`);
    const { a, b, c } = four(database);
    const under_b = add_task(database, "l1", "b1");
    const deep = add_task(database, "l1", "b1x");
    move_task(database, under_b, null, b);
    move_task(database, deep, null, under_b);
    return { database, a, b, c, under_b, deep };
  }

  it("takes every record under it, and what cascades from each", () => {
    const { database, b, under_b, deep } = open_tree();
    note.methods.add_note(database, deep);
    const removed: string[] = [];
    database.exec("CREATE TABLE seen (id TEXT); CREATE TRIGGER seen_removed AFTER DELETE ON tasks BEGIN INSERT INTO seen VALUES (old.id); END");

    remove_task(database, b);
    for (const each of database.prepare("SELECT id FROM seen").all()) removed.push((each as { id: string }).id);

    expect(removed).toEqual([deep, under_b, b]);
    expect(note.methods.list_notes(database)).toEqual([]);
    expect(list_tasks(database).map((each) => each.title)).toEqual(["a", "c", "d"]);
    expect(placed(database)).toEqual(["a:0", "c:2", "d:3"]);
    move_task(database, list_tasks(database)[2]!.id, 0);
    expect(placed(database)).toEqual(["d:0", "a:1", "c:2"]);
  });

  it("leaves the records of another tree, and removes one with nothing under it alone", () => {
    const { database, a } = open_tree();
    const other = add_task(database, "l2", "other");

    remove_task(database, a);
    remove_task(database, "no such id");

    expect(list_tasks(database).map((each) => each.title).sort()).toEqual(["b", "b1", "b1x", "c", "d", "other"]);
    expect(list_tasks(database, { list_id: "l2" }).map((each) => each.id)).toEqual([other]);
  });

  it("does nothing for an id no record has, also where records still name it", () => {
    const { database } = open_tree();
    database.exec("INSERT INTO tasks (id, list_id, title, parent_id, position) VALUES ('left', 'l1', 'left', 'gone', 0)");
    const before = list_tasks(database);

    remove_task(database, "gone");
    expect(list_tasks(database)).toEqual(before);
  });

  it("keeps a version of each record it removed, so each can be brought back", () => {
    const { database, b, under_b, deep } = open_tree();
    kept.history!.install(database);
    kept.history!.record(database);

    kept.methods.remove_task(database, b);
    kept.history!.record(database);

    expect(list_tasks(database).map((each) => each.title)).toEqual(["a", "c", "d"]);
    for (const id of [b, under_b, deep]) expect(kept.history!.read_versions(database, id).map((version) => version.kind)).toContain("deleted");
  });

  it("reaches another device as the removal of each record", () => {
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
    const { a, b } = four(here);
    const under_b = add_task(here, "l1", "b1");
    move_task(here, under_b, null, b);
    move_task(here, add_task(here, "l1", "b1x"), null, under_b);
    push();
    expect(list_tasks(there)).toHaveLength(6);

    remove_task(here, b);
    push();

    expect(list_tasks(there).map((each) => each.title)).toEqual(["a", "c", "d"]);
    expect(list_tasks(there)[0]!.id).toBe(a);
  });
});
