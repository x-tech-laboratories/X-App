import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { drizzle_of, eq, getTableConfig } from "../src/drizzle.ts";
import { define_entity } from "../src/entity.ts";
import { drizzle_table } from "../src/entity_drizzle.ts";

const exercise = define_entity({
  name: "exercise",
  plural: "exercises",
  label: "Exercise",
  table: "exercises",
  fields: {
    name: { type: "text", title: true, hint: "" },
    measurement: { type: "choice", options: ["weight", "time"], hint: "" },
    muscles: { type: "json", hint: "" },
    sets: { type: "number", default: 3, hint: "" },
    position: { type: "integer", hint: "" },
    done_on: { type: "date", nullable: true, column: "done_at", hint: "" },
  },
  add_with: [],
  order: "name",
});

const exercises = drizzle_table(exercise);

describe("drizzle_table", () => {
  it("gives each field the column its SQL has, under its own column name", () => {
    const columns = getTableConfig(exercises).columns.map((column) => [column.name, column.getSQLType(), column.notNull, column.default ?? null]);
    expect(columns).toEqual([
      ["id", "text", true, null],
      ["name", "text", true, ""],
      ["measurement", "text", true, "weight"],
      ["muscles", "text", true, "[]"],
      ["sets", "real", true, 3],
      ["position", "integer", true, 0],
      ["done_at", "text", false, null],
    ]);
  });

  it("queries the table the entity's SQL made, with rows typed from the fields", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(exercise.create_sql);
    expect(exercise.schema_problems(database)).toEqual([]);
    drizzle_of(database).insert(exercises).values({ id: "e1", name: "Squat" }).run();
    const row: typeof exercises.$inferSelect = drizzle_of(database).select().from(exercises).where(eq(exercises.id, "e1")).get()!;
    expect(row).toEqual({ id: "e1", name: "Squat", measurement: "weight", muscles: "[]", sets: 3, position: 0, done_on: null });
    const measurement: "weight" | "time" = row.measurement;
    // @ts-expect-error a choice's column takes only its options
    drizzle_of(database).insert(exercises).values({ id: "e2", name: "Plank", measurement: "distance" }).run();
    expect(measurement).toBe("weight");
  });

  it("cascades a link on delete in both its SQL and its Drizzle table, and keeps a link's default", () => {
    const list = define_entity({ name: "list", plural: "lists", label: "List", table: "lists", fields: { name: { type: "text", hint: "" } }, add_with: [], order: "name" });
    const entry = define_entity({
      name: "entry",
      plural: "entries",
      label: "Entry",
      table: "entries",
      fields: { list_id: { type: "link", to: "lists", on_delete: "cascade", hint: "" }, exercise_id: { type: "link", to: "exercises", default: "", hint: "" } },
      add_with: [],
      order: "rowid",
    });
    const lists = drizzle_table(list);
    const entries = drizzle_table(entry, { references: { list_id: () => lists.id } });
    expect(getTableConfig(entries).foreignKeys.map((key) => key.onDelete)).toEqual(["cascade"]);
    expect(() => drizzle_table(entry)).toThrow("list_id cascades on delete");

    const database = new DatabaseSync(":memory:");
    database.exec(`PRAGMA foreign_keys = ON; ${list.create_sql}; ${entry.create_sql}`);
    expect(entry.schema_problems(database)).toEqual([]);
    drizzle_of(database).insert(lists).values({ id: "l1" }).run();
    drizzle_of(database).insert(entries).values({ id: "e1", list_id: "l1" }).run();
    expect(drizzle_of(database).select().from(entries).get()).toEqual({ id: "e1", list_id: "l1", exercise_id: "" });
    drizzle_of(database).delete(lists).run();
    expect(drizzle_of(database).select().from(entries).all()).toEqual([]);
  });

  it("stores a required field NOT NULL with no default, in its SQL and its Drizzle table", () => {
    const entry = define_entity({
      name: "entry",
      plural: "entries",
      label: "Entry",
      table: "entries",
      fields: { kind: { type: "choice", options: ["food", "recipe"], required: true, hint: "" }, amount: { type: "number", required: true, hint: "" }, logged_at: { type: "text", required: true, hint: "" } },
      add_with: [],
      order: "logged_at",
      calls: [],
    });
    expect(entry.create_sql).toContain("kind TEXT NOT NULL,\n  amount REAL NOT NULL,\n  logged_at TEXT NOT NULL\n");
    const columns = getTableConfig(drizzle_table(entry)).columns.map((column) => [column.name, column.getSQLType(), column.notNull, column.default ?? null]);
    expect(columns.slice(1)).toEqual([
      ["kind", "text", true, null],
      ["amount", "real", true, null],
      ["logged_at", "text", true, null],
    ]);
  });
});
