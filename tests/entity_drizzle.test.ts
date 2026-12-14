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
  });
});
