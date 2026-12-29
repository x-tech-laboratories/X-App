// Reusable UI kit for ID-based category trees: a folding drag-and-drop manager table with inline rename and
// "Add inside", chip editor, path chips, and nested item-count columns.

// ── Imports ──────────────────────────────────────────────────────────────────

import { Fragment, useState, type ReactNode } from "react";

import { category_path, category_path_text, category_subtree, type Category, type PlacedCategory } from "../../categories.ts";
import { move_for_drop } from "../tree.ts";
import { ColorDot } from "./badges.tsx";
import { TreeChipField } from "./chip_field.tsx";
import { AddNameForm, use_rename } from "./forms.tsx";
import { PathText } from "./layout.tsx";
import { use_pref } from "./prefs.ts";
import { confirm_delete, row_actions_column } from "./row_actions.tsx";
import { Empty } from "./states.tsx";
import { DataTable, type TableColumn } from "./table.tsx";

// ── Paths ────────────────────────────────────────────────────────────────────

// An item's categories, each as its path with chevrons.
export function CategoryPaths({ ids, categories }: { ids: readonly string[]; categories: readonly Category[] }) {
  return (
    <>
      {ids.map((id, index) => (
        <Fragment key={id}>
          {index > 0 && ", "}
          <PathText names={category_path(id, categories)} />
        </Fragment>
      ))}
    </>
  );
}

// The same as text, such as for sorting or a select's option.
export function category_paths_text(ids: readonly string[], categories: readonly Category[]): string {
  return ids.map((id) => category_path_text(id, categories)).join(", ");
}

// Each category's path of names from the top, for a table column's tree_paths, so Group nests its headings by level.
export function category_tree_paths(ids: readonly string[], categories: readonly Category[]): string[][] {
  return ids.map((id) => category_path(id, categories));
}

// ── Picking ──────────────────────────────────────────────────────────────────

// Chips for an item's categories and a field searching the tree for more; text matching none is made a category on save.
export function CategoryEditor({ id, categories, values, on_change, label = "Categories", placeholder = "Add a category…", empty_text = "No categories.", can_create = true }: { id?: string; categories: readonly Category[]; values: string[]; on_change: (values: string[]) => void; label?: string; placeholder?: string; empty_text?: string; can_create?: boolean }) {
  return (
    <TreeChipField
      id={id}
      label={label}
      items={[...categories]}
      name_of={(category) => category.name}
      values={values}
      on_change={on_change}
      placeholder={placeholder}
      empty_text={empty_text}
      can_create={can_create}
    />
  );
}

// ── Managing ─────────────────────────────────────────────────────────────────

// A category's count of items, with the count below it too beside it when that is more, such as "2 (5 with nested)".
export function NestedCount({ own, nested }: { own: number; nested: number }) {
  return (
    <>
      {own}
      {nested > own && <span className="muted small">{` (${nested} with nested)`}</span>}
    </>
  );
}

// A count column of the category table, its own count and the one with everything nested below it.
export function count_column<Row>(label: string, id: string, counts: (row: Row) => [own: number, nested: number]): TableColumn<Row> {
  return {
    label,
    id,
    class: "number",
    cell: (row) => {
      const [own, nested] = counts(row);
      return <NestedCount own={own} nested={nested} />;
    },
  };
}

// Each call's own failure is the caller's to show; add gives false when it failed, so the name stays typed.
export interface CategoryCalls {
  add: (name: string, parent_id: string | null) => Promise<unknown>;
  rename: (id: string, name: string) => Promise<unknown>;
  move: (id: string, parent_id: string | null, position: number | null) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
}

export interface CategoryManagerProps<Row extends PlacedCategory> {
  // Every category in tree order, with whatever the count columns read.
  categories: readonly Row[];
  // How many items use each category, such as foods and recipes.
  count_columns?: TableColumn<Row>[];
  // What deleting it takes away, said before it goes.
  describe_delete: (category: Row) => string;
  calls: CategoryCalls;
  // Where this browser remembers which categories are folded.
  collapsed_key: string;
  // A word on renaming, dragging and deleting, under the table.
  children?: ReactNode;
}

function is_id_list(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function CategoryName({ row }: { row: Category }) {
  if (!row.color && !row.icon) return <>{row.name}</>;
  return (
    <span className="inline-row">
      {row.color && <ColorDot color={row.color} />}
      {row.icon && <span>{row.icon}</span>}
      <span>{row.name}</span>
    </span>
  );
}

// The whole category tree in one table: rows fold open, drag to reorder or nest, and Add inside nests a child.
export function CategoryManager<Row extends PlacedCategory>({ categories, count_columns = [], describe_delete, calls, collapsed_key, children }: CategoryManagerProps<Row>) {
  const rename = use_rename<string>((id, name) => void calls.rename(id, name));
  const [dragged, set_dragged] = useState<Row | null>(null);
  const [adding_to, set_adding_to] = useState<Row | null>(null);
  const [collapsed_ids, set_collapsed_ids] = use_pref(collapsed_key, [] as string[], is_id_list);

  const top = categories.filter((category) => category.parent_id === null);
  const children_of = (row: Row) => {
    const inside = categories.filter((category) => category.parent_id === row.id);
    return inside.length ? inside : undefined;
  };
  const parent_ids = [...new Set(categories.map((category) => category.parent_id).filter((id): id is string => id !== null))];
  const expanded = parent_ids.filter((id) => !collapsed_ids.includes(id));
  // Folds kept for categories that have nothing inside right now stay as they were.
  const change_expanded = (next: string[]) => set_collapsed_ids([...collapsed_ids.filter((id) => !parent_ids.includes(id)), ...parent_ids.filter((id) => !next.includes(id))]);

  const columns: TableColumn<Row>[] = [
    { label: "Category", id: "name", cell: (row) => (rename.renaming === row.id ? rename.field(row.id, row.name) : <CategoryName row={row} />) },
    ...count_columns,
    row_actions_column<Row>({
      name: (row) => row.name,
      buttons: (row) => (
        <>
          <button type="button" aria-label={`Add inside ${row.name}`} onClick={() => set_adding_to(row)}>
            {"Add inside"}
          </button>
          <button type="button" aria-label={`Rename ${row.name}`} onClick={() => rename.start(row.id)}>
            {"Rename"}
          </button>
        </>
      ),
      remove: (row) => confirm_delete(`Delete ${row.name}?`, describe_delete(row), () => calls.remove(row.id)),
      width: 270,
    }),
  ];

  function add_inside(parent: Row, name: string): Promise<boolean> {
    return calls.add(name, parent.id).then((added) => {
      if (added === false) return false;
      set_collapsed_ids(collapsed_ids.filter((id) => id !== parent.id));
      set_adding_to(null);
      return true;
    });
  }

  return (
    <div className="stack tight">
      <AddNameForm label="New category" button="Add category" on_add={(name) => calls.add(name, null).then((added) => added !== false)} />
      {top.length === 0 ? (
        <Empty title="No categories yet." />
      ) : (
        <DataTable
          caption="Categories"
          columns={columns}
          rows={top}
          row_key={(row) => row.id}
          get_children={children_of}
          expanded={expanded}
          on_expanded_change={change_expanded}
          render_after_row={(row) =>
            adding_to?.id === row.id ? <AddNameForm label={`New category in ${row.name}`} button="Add category" on_add={(name) => add_inside(row, name)} /> : null
          }
          on_row_drag_start={(row) => set_dragged(row)}
          on_row_drag_end={() => set_dragged(null)}
          allow_inside_drop
          can_drop_on_row={(row) => dragged !== null && !category_subtree(dragged.id, categories).has(row.id)}
          on_row_drop={(row, placement) => {
            if (!dragged) return;
            const move = move_for_drop(dragged, row, placement, [...categories]);
            void calls.move(dragged.id, move.parent_id, move.position);
          }}
        />
      )}
      {children}
    </div>
  );
}
