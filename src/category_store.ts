// Generic Drizzle store for ID-based category trees: reading, adding, renaming (merging colliding siblings), moving
// (with cycle guard and sibling merge), deleting (retagging items), and resolving typed "/" paths.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { AnySQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";

import { category_parent, category_position } from "./api_schemas.ts";
import type { ApiSpec } from "./api_spec.ts";

import {
  category_subtree,
  children_of_category,
  next_category_position,
  placed_categories,
  resolve_category_refs,
  sibling_named,
  split_category_path,
  trim_category_name,
  type Category,
} from "./categories.ts";
import { asc, drizzle_of, eq } from "./drizzle.ts";
import type { SqlDatabase } from "./sql.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// Any Drizzle table whose columns hold a category's id, parent_id, name and position.
export type CategoryTable = SQLiteTable & {
  id: AnySQLiteColumn;
  parent_id: AnySQLiteColumn;
  name: AnySQLiteColumn;
  position: AnySQLiteColumn;
};

// Rewrites the categories of every item whose list the rule changes.
export type Retag = (change: (ids: string[]) => string[]) => void;

export interface CategoryStoreOptions {
  make_id?: () => string;
}

const default_id = () => crypto.randomUUID();

// ── Operations ───────────────────────────────────────────────────────────────

export function read_categories(database: SqlDatabase, table: CategoryTable): Category[] {
  const rows = drizzle_of(database).select().from(table).orderBy(asc(table.position), asc(table.name)).all() as Category[];
  return placed_categories(rows).map(({ path: _path, ...category }) => category);
}

function insert_category(database: SqlDatabase, table: CategoryTable, category: Category): void {
  drizzle_of(database).insert(table).values(category as never).run();
}

// Typed paths become categories, made where missing, so the ids returned all exist.
export function save_category_refs(database: SqlDatabase, table: CategoryTable, refs: unknown, options: CategoryStoreOptions = {}): string[] {
  const { ids, added } = resolve_category_refs(refs, read_categories(database, table), options.make_id ?? default_id);
  for (const category of added) insert_category(database, table, category);
  return ids;
}

// A name already used under the same parent gives that category back rather than a twin.
export function add_category(database: SqlDatabase, table: CategoryTable, raw_name: unknown, parent_id: string | null = null, options: CategoryStoreOptions = {}): string {
  const name = trim_category_name(raw_name);
  if (!name) throw new Error("A category needs a name.");
  const categories = read_categories(database, table);
  if (parent_id !== null && !categories.some((category) => category.id === parent_id)) throw new Error("That parent category no longer exists.");
  const twin = sibling_named(name, parent_id, categories);
  if (twin) return twin.id;
  const id = (options.make_id ?? default_id)();
  insert_category(database, table, { id, parent_id, name, position: next_category_position(parent_id, categories) });
  return id;
}

// The source's items and subcategories join the target, subcategories with the same name merging in turn.
function merge_category(database: SqlDatabase, table: CategoryTable, source_id: string, target_id: string, retag: Retag): void {
  const db = drizzle_of(database);
  for (const child of children_of_category(source_id, read_categories(database, table))) {
    const categories = read_categories(database, table);
    const twin = sibling_named(child.name, target_id, categories);
    if (twin) merge_category(database, table, child.id, twin.id, retag);
    else db.update(table).set({ parent_id: target_id, position: next_category_position(target_id, categories) } as never).where(eq(table.id, child.id)).run();
  }
  retag((ids) => [...new Set(ids.map((id) => (id === source_id ? target_id : id)))]);
  db.delete(table).where(eq(table.id, source_id)).run();
}

// Taking the name of a sibling merges the two.
export function rename_category(database: SqlDatabase, table: CategoryTable, id: string, raw_name: unknown, retag: Retag): void {
  const name = trim_category_name(raw_name);
  if (!name) throw new Error("A category needs a name.");
  const categories = read_categories(database, table);
  const category = categories.find((item) => item.id === id);
  if (!category || category.name === name) return;
  const twin = sibling_named(name, category.parent_id, categories, id);
  if (twin) merge_category(database, table, id, twin.id, retag);
  else drizzle_of(database).update(table).set({ name } as never).where(eq(table.id, id)).run();
}

// Moves a category with everything below it; landing beside a sibling of the same name merges the two.
export function move_category(database: SqlDatabase, table: CategoryTable, id: string, parent_id: string | null, position: number | null, retag: Retag): void {
  const categories = read_categories(database, table);
  const category = categories.find((item) => item.id === id);
  if (!category) return;
  if (parent_id !== null && !categories.some((item) => item.id === parent_id)) throw new Error("That parent category no longer exists.");
  if (parent_id !== null && category_subtree(id, categories).has(parent_id)) throw new Error("A category cannot move inside itself.");
  const twin = sibling_named(category.name, parent_id, categories, id);
  if (twin) return merge_category(database, table, id, twin.id, retag);
  const place = position ?? (parent_id === category.parent_id ? category.position : next_category_position(parent_id, categories));
  drizzle_of(database).update(table).set({ parent_id, position: place } as never).where(eq(table.id, id)).run();
}

// The category and everything below it leave every item; the items stay.
export function delete_category(database: SqlDatabase, table: CategoryTable, id: string, retag: Retag): void {
  const subtree = category_subtree(id, read_categories(database, table));
  retag((ids) => ids.filter((item) => !subtree.has(item)));
  for (const each of subtree) drizzle_of(database).delete(table).where(eq(table.id, each)).run();
}

// The categories of a document from elsewhere, as typed paths each made where missing.
export function import_category_paths(database: SqlDatabase, table: CategoryTable, paths: readonly string[], options: CategoryStoreOptions = {}): void {
  save_category_refs(database, table, paths.filter((path) => split_category_path(path).length > 0), options);
}

// ── Feature methods ──────────────────────────────────────────────────────────

export interface CategoryMethodsOptions extends CategoryStoreOptions {
  // Plain noun for descriptions, such as "workout category" or "category".
  noun?: string;
  // What items the category tags, for delete descriptions, such as "every food and recipe".
  items_noun?: string;
}

// Generates the 4 standard category tree store methods (add_, rename_, move_, delete_) and their ApiSpec entries.
export function category_feature_methods<Prefix extends string>(
  prefix: Prefix,
  table: CategoryTable,
  retag_of: (database: SqlDatabase) => Retag,
  options: CategoryMethodsOptions = {},
) {
  const noun = options.noun ?? prefix.replace(/_/g, " ");
  const items_noun = options.items_noun ?? "every item";
  const methods = {
    [`add_${prefix}`]: (database: SqlDatabase, name: string, parent_id: string | null = null): string =>
      add_category(database, table, name, parent_id, options),
    [`rename_${prefix}`]: (database: SqlDatabase, id: string, name: string): void =>
      rename_category(database, table, id, name, retag_of(database)),
    [`move_${prefix}`]: (database: SqlDatabase, id: string, parent_id: string | null = null, position: number | null = null): void =>
      move_category(database, table, id, parent_id, position, retag_of(database)),
    [`delete_${prefix}`]: (database: SqlDatabase, id: string): void =>
      delete_category(database, table, id, retag_of(database)),
  } as Record<`add_${Prefix}`, (database: SqlDatabase, name: string, parent_id?: string | null) => string> &
    Record<`rename_${Prefix}`, (database: SqlDatabase, id: string, name: string) => void> &
    Record<`move_${Prefix}`, (database: SqlDatabase, id: string, parent_id?: string | null, position?: number | null) => void> &
    Record<`delete_${Prefix}`, (database: SqlDatabase, id: string) => void>;

  const id_param = { name: "id", schema: { type: "string", description: `The ${noun}'s id.` } };
  const parent_param = { name: "parent_id", schema: category_parent, optional: true };
  const position_param = { name: "position", schema: category_position, optional: true };
  const api = {
    [`add_${prefix}`]: {
      description: `Creates a ${noun}, or returns the existing one with the same name under that parent.`,
      params: [{ name: "name", schema: { type: "string" } }, parent_param],
    },
    [`rename_${prefix}`]: {
      description: `Renames a ${noun}; taking a sibling's name merges the two.`,
      params: [id_param, { name: "name", schema: { type: "string" } }],
    },
    [`move_${prefix}`]: {
      description: `Moves a ${noun} (and everything inside it) under a parent or to a sibling position; colliding siblings merge.`,
      params: [id_param, parent_param, position_param],
    },
    [`delete_${prefix}`]: {
      description: `Deletes a ${noun} and its subcategories, removing them from ${items_noun} while keeping the items.`,
      destructive: true,
      params: [id_param],
    },
  } as unknown as ApiSpec<typeof methods>;

  return { methods, api };
}
