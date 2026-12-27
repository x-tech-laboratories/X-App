// Every change to the things a person makes and edits, such as a workout with its sets or a recipe with its
// ingredients, kept as versions through `history`: each kind of item is its rows across one or more tables, read and
// put back level by level. The feature's calls list one item's versions and the latest changes to every item, and
// restore any version, a deleted item coming back with what was deleted along with it.

// ── Imports ──────────────────────────────────────────────────────────────────

import { define_feature, type Feature } from "./define.ts";
import { create_history, type History, type HistoryWatch, type Version, type VersionKind } from "../history.ts";
import type { SqlDatabase } from "../sql.ts";

// ── Snapshots ────────────────────────────────────────────────────────────────

// An item's rows by table, such as a workout's row with its exercises and their sets.
export type Snapshot = Record<string, Record<string, unknown>[]>;

// One table of an item: its rows whose column holds the item's id, or a value from the rows of an earlier level.
export interface ItemLevel {
  table: string;
  column: string;
  from?: { level: number; column: string };
}

function read_levels(database: SqlDatabase, levels: readonly ItemLevel[], item_id: string): Record<string, unknown>[][] {
  const found: Record<string, unknown>[][] = [];
  for (const level of levels) {
    const values = level.from ? found[level.from.level]!.map((row) => row[level.from!.column]) : [item_id];
    const rows = values.length
      ? (database.prepare(`SELECT * FROM ${level.table} WHERE ${level.column} IN (${values.map(() => "?").join(", ")}) ORDER BY rowid`).all(...(values as string[])) as Record<string, unknown>[])
      : [];
    found.push(rows.map((row) => ({ ...row })));
  }
  return found;
}

// The item's rows at every level, or null once none are left.
export function read_snapshot(database: SqlDatabase, levels: readonly ItemLevel[], item_id: string): Snapshot | null {
  const found = read_levels(database, levels, item_id);
  if (found.every((rows) => rows.length === 0)) return null;
  return Object.fromEntries(levels.map((level, index) => [level.table, found[index]!]));
}

// Puts an item's rows back as the snapshot has them: its rows now go, children first, and the snapshot's go in. A
// version made before a column was dropped puts back only the columns the table still has.
export function apply_snapshot(database: SqlDatabase, levels: readonly ItemLevel[], item_id: string, snapshot: Snapshot): void {
  const current = read_levels(database, levels, item_id);
  for (let index = levels.length - 1; index >= 0; index--) {
    const level = levels[index]!;
    const values = level.from ? current[level.from.level]!.map((row) => row[level.from!.column]) : [item_id];
    if (values.length) database.prepare(`DELETE FROM ${level.table} WHERE ${level.column} IN (${values.map(() => "?").join(", ")})`).run(...(values as string[]));
  }
  for (const level of levels) {
    const existing = new Set((database.prepare(`SELECT name FROM pragma_table_info('${level.table}')`).all() as { name: string }[]).map((column) => column.name));
    for (const row of snapshot[level.table] ?? []) {
      const columns = Object.keys(row).filter((column) => existing.has(column));
      database.prepare(`INSERT INTO ${level.table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...(columns.map((column) => row[column]) as never[]));
    }
  }
}

// ── Kinds ────────────────────────────────────────────────────────────────────

export interface ItemKind {
  // What the item is, such as "workout", and its name in words, such as "Workout".
  kind: string;
  label: string;
  // The item's own table and its key column, "id" unless set, such as "date" for a day's readings.
  item_table: string;
  item_key?: string;
  // Its rows, the item's own table first.
  levels: readonly ItemLevel[];
  // Every table whose writes change the item.
  watches: readonly HistoryWatch[];
  // A version's name and a few words about it, such as "Push day on 2026-11-10" and "4 exercises, 12 sets".
  name_of: (snapshot: Snapshot) => string;
  summary: (snapshot: Snapshot) => string;
  // The history's tables' name; "<kind>_history" unless set, giving <kind>_history_versions.
  history_name?: string;
  // The item it was under, such as a line's parent line; an item deleted along with it comes back with it.
  parent_of?: (snapshot: Snapshot) => string | null;
  // A version an older release kept in another shape, as the item's rows by table.
  read_older?: (snapshot: Snapshot) => Snapshot;
  // Folds a run of additions, such as text saved as it is typed, into one version in this many milliseconds.
  fold_within_ms?: number;
}

// One version of one item, as the page and other programs read it.
export interface ItemChange {
  id: string;
  kind: string;
  kind_label: string;
  item_id: string;
  item_name: string;
  summary: string;
  changed_at: string;
  change: VersionKind;
  origin: "here" | "elsewhere";
}

export type ItemHistoryMethods = {
  list_item_history: (database: SqlDatabase, kind: string, item_id: string) => ItemChange[];
  list_recent_changes: (database: SqlDatabase, limit: number) => ItemChange[];
  restore_item_version: (database: SqlDatabase, kind: string, version_id: string) => void;
};

export interface ItemHistoryOptions {
  // The feature's id; "history" unless set.
  id?: string;
  // What an item's id is, for programs reading the calls, such as that a body day's is its date.
  item_id_description?: string;
}

// ── Feature ──────────────────────────────────────────────────────────────────

const as_kept = (item: ItemKind, snapshot: Snapshot): Snapshot => item.read_older?.(snapshot) ?? snapshot;

// The feature keeping a history of each kind of item, with its calls described for the API and MCP.
export function item_history_feature(kinds: readonly ItemKind[], options: ItemHistoryOptions = {}): Feature<ItemHistoryMethods> & { histories: readonly History<Snapshot>[] } {
  const histories = new Map<string, History<Snapshot>>(
    kinds.map((item) => [
      item.kind,
      create_history<Snapshot>({
        name: item.history_name ?? `${item.kind}_history`,
        item_table: item.item_table,
        ...(item.item_key ? { item_key: item.item_key } : {}),
        ...(item.fold_within_ms ? { fold_within_ms: item.fold_within_ms } : {}),
        ...(item.parent_of ? { parent_of: (snapshot: Snapshot) => item.parent_of!(as_kept(item, snapshot)) } : {}),
        watches: item.watches,
        read: (database, item_id) => read_snapshot(database, item.levels, item_id),
        apply: (database, item_id, snapshot) => apply_snapshot(database, item.levels, item_id, as_kept(item, snapshot)),
      }),
    ]),
  );

  function kind_of(kind: string): { item: ItemKind; history: History<Snapshot> } {
    const item = kinds.find((each) => each.kind === kind);
    const history = histories.get(kind);
    if (!item || !history) throw new Error(`There is no history of ${kind}.`);
    return { item, history };
  }

  const as_change = (item: ItemKind, version: Version<Snapshot>): ItemChange => ({
    id: version.id,
    kind: item.kind,
    kind_label: item.label,
    item_id: version.item_id,
    item_name: item.name_of(as_kept(item, version.snapshot)),
    summary: item.summary(as_kept(item, version.snapshot)),
    changed_at: version.changed_at,
    change: version.kind,
    origin: version.origin,
  });

  const kind_schema = { type: "string", enum: kinds.map((item) => item.kind), description: "What the item is." };
  return {
    ...define_feature<ItemHistoryMethods>({
      id: options.id ?? "history",
      migrations: [],
      tables: [],
      histories: [...histories.values()],
      methods: {
        list_item_history: (database, kind, item_id) => {
          const { item, history } = kind_of(kind);
          return history.read_versions(database, item_id).map((version) => as_change(item, version));
        },
        list_recent_changes: (database, limit) =>
          kinds
            .flatMap((item) => kind_of(item.kind).history.read_recent(database, limit).map((version) => as_change(item, version)))
            .sort((first, second) => second.changed_at.localeCompare(first.changed_at))
            .slice(0, limit),
        restore_item_version: (database, kind, version_id) => kind_of(kind).history.restore(database, version_id),
      },
      api: {
        list_item_history: {
          description: "Lists one item's versions, newest first: when each was made, whether it was created, edited, deleted or restored, and on this device or another.",
          params: [
            { name: "kind", schema: kind_schema },
            { name: "item_id", schema: { type: "string", description: options.item_id_description ?? "The item's id, as a list or get call gives it." } },
          ],
        },
        list_recent_changes: {
          description: "Lists the latest changes to every item, newest first, deleted items included.",
          params: [{ name: "limit", schema: { type: "integer", minimum: 1, description: "How many changes at most." } }],
        },
        restore_item_version: {
          description: "Brings an item back to one of its versions, or a deleted item back with what was deleted along with it.",
          params: [
            { name: "kind", schema: kind_schema },
            { name: "version_id", schema: { type: "string", description: "The version's id from list_item_history or list_recent_changes." } },
          ],
        },
      },
    }),
    histories: [...histories.values()],
  };
}
