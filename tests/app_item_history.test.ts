import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { define_app, define_feature } from "../src/app/define.ts";
import { apply_snapshot, item_history_feature, read_snapshot, type ItemLevel } from "../src/app/item_history.ts";
import type { SqlDatabase } from "../src/sql.ts";

// ============================================================================
// Helpers
// ============================================================================

// Recipes with their ingredients, each ingredient's notes a level further down.
const recipes_feature = define_feature({
  id: "recipes",
  migrations: [
    "CREATE TABLE recipes (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
    "CREATE TABLE ingredients (id TEXT PRIMARY KEY, recipe_id TEXT NOT NULL, name TEXT NOT NULL)",
    "CREATE TABLE ingredient_notes (id TEXT PRIMARY KEY, ingredient_id TEXT NOT NULL, text TEXT NOT NULL)",
  ],
  tables: [
    { name: "recipes", key_columns: ["id"] },
    { name: "ingredients", key_columns: ["id"] },
    { name: "ingredient_notes", key_columns: ["id"] },
  ],
  methods: {
    add_recipe: (database: SqlDatabase, id: string, name: string, ingredients: string[]): void => {
      database.prepare("INSERT INTO recipes (id, name) VALUES (?, ?)").run(id, name);
      ingredients.forEach((ingredient, index) => {
        database.prepare("INSERT INTO ingredients (id, recipe_id, name) VALUES (?, ?, ?)").run(`${id}-${index}`, id, ingredient);
        database.prepare("INSERT INTO ingredient_notes (id, ingredient_id, text) VALUES (?, ?, ?)").run(`${id}-${index}-note`, `${id}-${index}`, `about ${ingredient}`);
      });
    },
    rename_recipe: (database: SqlDatabase, id: string, name: string): void => void database.prepare("UPDATE recipes SET name = ? WHERE id = ?").run(name, id),
    delete_recipe: (database: SqlDatabase, id: string): void => {
      database.prepare("DELETE FROM ingredient_notes WHERE ingredient_id IN (SELECT id FROM ingredients WHERE recipe_id = ?)").run(id);
      database.prepare("DELETE FROM ingredients WHERE recipe_id = ?").run(id);
      database.prepare("DELETE FROM recipes WHERE id = ?").run(id);
    },
  },
  api: {
    add_recipe: { description: "Adds a recipe.", params: [{ name: "id", schema: {} }, { name: "name", schema: {} }, { name: "ingredients", schema: {} }] },
    rename_recipe: { description: "Renames a recipe.", params: [{ name: "id", schema: {} }, { name: "name", schema: {} }] },
    delete_recipe: { description: "Deletes a recipe.", params: [{ name: "id", schema: {} }] },
  },
});

const levels: ItemLevel[] = [
  { table: "recipes", column: "id" },
  { table: "ingredients", column: "recipe_id", from: { level: 0, column: "id" } },
  { table: "ingredient_notes", column: "ingredient_id", from: { level: 1, column: "id" } },
];

const history_feature = item_history_feature(
  [
    {
      kind: "recipe",
      label: "Recipe",
      item_table: "recipes",
      levels,
      watches: [
        { table: "recipes", item_columns: ["id"] },
        { table: "ingredients", item_columns: ["recipe_id"] },
        { table: "ingredient_notes", item_lookup: (row) => `SELECT recipe_id FROM ingredients WHERE id = ${row}.ingredient_id` },
      ],
      name_of: (snapshot) => String(snapshot.recipes?.[0]?.name ?? "Recipe"),
      summary: (snapshot) => `${snapshot.ingredients?.length ?? 0} ingredients`,
    },
  ],
  { item_id_description: "The recipe's id." },
);

const app = define_app({
  id: "x-recipes", name: "X-Recipes", env_prefix: "X_RECIPES", version: "1", summary: "", instructions: "", data_name: "recipes",
  database_file: "recipes.db", backup_prefix: "recipes", ports: { server: 1, peer: 22000 }, server_example: "", features: [recipes_feature, history_feature],
});

function open(): { database: DatabaseSync; methods: ReturnType<typeof app.bind_methods> } {
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  return { database, methods: app.bind_methods(() => database, () => undefined) };
}

// ============================================================================
// Snapshots
// ============================================================================

describe("item snapshots", () => {
  it("reads an item's rows level by level, and nothing once it is gone", () => {
    const { database, methods } = open();
    methods.add_recipe("r1", "Soup", ["Leek", "Potato"]);

    const snapshot = read_snapshot(database, levels, "r1")!;

    expect(snapshot.recipes).toEqual([{ id: "r1", name: "Soup" }]);
    expect(snapshot.ingredients!.map((row) => row.name)).toEqual(["Leek", "Potato"]);
    expect(snapshot.ingredient_notes).toHaveLength(2);
    expect(read_snapshot(database, levels, "missing")).toBeNull();
  });

  it("puts an item back as the snapshot has it, leaving out columns the table no longer has", () => {
    const { database, methods } = open();
    methods.add_recipe("r1", "Soup", ["Leek"]);
    const snapshot = read_snapshot(database, levels, "r1")!;
    methods.delete_recipe("r1");

    apply_snapshot(database, levels, "r1", { ...snapshot, recipes: [{ ...snapshot.recipes![0], dropped_column: 1 }] });

    expect(read_snapshot(database, levels, "r1")).toEqual(snapshot);
  });
});

// ============================================================================
// Calls
// ============================================================================

describe("item history calls", () => {
  it("lists one item's versions newest first and the latest changes to every item", () => {
    const { methods } = open();
    methods.add_recipe("r1", "Soup", ["Leek"]);
    methods.rename_recipe("r1", "Leek soup");
    methods.add_recipe("r2", "Salad", []);

    const versions = methods.list_item_history("recipe", "r1");
    const recent = methods.list_recent_changes(2);

    expect(versions.map((change) => [change.change, change.item_name, change.summary, change.origin])).toEqual([
      ["edited", "Leek soup", "1 ingredients", "here"],
      ["created", "Soup", "1 ingredients", "here"],
    ]);
    expect(recent).toHaveLength(2);
    expect(recent[0]).toMatchObject({ kind: "recipe", kind_label: "Recipe" });
  });

  it("brings a deleted item back with its rows, as it was", () => {
    const { database, methods } = open();
    methods.add_recipe("r1", "Soup", ["Leek", "Potato"]);
    methods.delete_recipe("r1");
    const deleted = methods.list_item_history("recipe", "r1")[0]!;

    methods.restore_item_version("recipe", deleted.id);

    expect(deleted.change).toBe("deleted");
    expect(database.prepare("SELECT count(*) AS count FROM ingredient_notes").get()).toEqual({ count: 2 });
    expect(methods.list_item_history("recipe", "r1")[0]!.change).toBe("restored");
  });

  it("refuses a kind it keeps no history of, and describes its calls for other programs", () => {
    const { methods } = open();

    expect(() => methods.list_item_history("planet", "p1")).toThrow("no history of planet");
    expect(app.api_spec.list_item_history.params[0]!.schema).toMatchObject({ enum: ["recipe"] });
    expect(app.api_spec.list_item_history.params[1]!.schema).toMatchObject({ description: "The recipe's id." });
  });

  it("keeps each kind's versions in tables named after it, syncing them", () => {
    const { database } = open();

    expect(database.prepare("SELECT name FROM sqlite_master WHERE name = 'recipe_history_versions'").get()).toBeTruthy();
    expect(history_feature.histories).toHaveLength(1);
  });
});
