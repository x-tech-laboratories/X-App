// The one record an app or a feature keeps, such as a scratchpad, described as data: its table, the calls that read and
// change it, its history and the item calls other programs read it through, all as one feature. Every device gives the
// record the same id, so sync sees one row.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { ApiSpec } from "../api_spec.ts";
import { column_default, define_entity, type EntityChanges, type EntityField, type EntityRecord } from "../entity.ts";
import { clip_snippet, history_item_changes, item_calls, type ItemFields, type ItemMethods, type ItemTextMethods } from "../items.ts";
import { in_transaction, type MigrationStep, type SqlDatabase } from "../sql.ts";
import { define_feature, type Feature } from "./define.ts";
import type { SingleEntity } from "./entity_widgets.ts";
import { item_history_feature, type ItemHistoryMethods, type Snapshot } from "./item_history.ts";

// ── Options ──────────────────────────────────────────────────────────────────

export interface SingleEntityOptions<Name extends string, Fields extends Record<string, EntityField>, Text extends keyof Fields & string> {
  // Its name in calls and links, such as "pad" for get_pad and x-pad://pad/pad, which is also its id.
  name: Name;
  // Its name on screen, such as "Pad".
  label: string;
  table: string;
  fields: Fields;
  // The Markdown or text field that is its body, for search, snippets and get_item_texts.
  text_field: Text;
  // Each step runs once, in order; a released step is never edited, only followed by a new one.
  migrations: readonly MigrationStep[];
  // The app's link scheme, which is its id, such as "x-pad".
  link_scheme: string;
}

// ── Methods ──────────────────────────────────────────────────────────────────

type OnDatabase<Methods> = { [Key in keyof Methods]: Methods[Key] extends (...args: infer Args) => infer Result ? (database: SqlDatabase, ...args: Args) => Result : never };

export type SingleEntityMethods<Name extends string, Fields extends Record<string, EntityField>> = { [Key in `get_${Name}`]: (database: SqlDatabase) => EntityRecord<Fields> } & {
  [Key in `update_${Name}`]: (database: SqlDatabase, changes: EntityChanges<Fields>) => void;
} & ItemHistoryMethods &
  OnDatabase<ItemMethods & ItemTextMethods>;

export type SingleEntityFeature<Name extends string, Fields extends Record<string, EntityField>> = Feature<SingleEntityMethods<Name, Fields>> & {
  schema_problems: (database: SqlDatabase) => string[];
  // The record described as data, for a widget that shows it.
  entity: SingleEntity;
};

// ── Feature ──────────────────────────────────────────────────────────────────

// Text that saves itself keeps one version in this long while it only grows.
const fold_within_ms = 5 * 60 * 1000;

export function single_entity_feature<const Name extends string, const Fields extends Record<string, EntityField>, const Text extends keyof Fields & string>(
  options: SingleEntityOptions<Name, Fields, Text>,
): SingleEntityFeature<Name, Fields> {
  const { name, label, table, text_field, link_scheme } = options;
  const fields: Record<string, EntityField> = options.fields;
  const unfilled = Object.keys(fields).filter((key) => fields[key]!.required);
  if (unfilled.length) throw new Error(`${name} is there before anyone fills it in, so ${unfilled.join(", ")} cannot be required`);

  const entity = define_entity({ name: "record", plural: "records", label, table, fields, add_with: [], order: "id" });
  const text_column = fields[text_field]!.column ?? text_field;
  const defaults = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.nullable && field.default === undefined ? null : column_default(field)]));

  // ── Reading and changing ──

  // The row is made by the first change, not on opening, so a new device's empty record never syncs over a filled one.
  const get = (database: SqlDatabase): Record<string, unknown> => ({ id: name, ...defaults, ...entity.methods.list_records(database).find((row) => row.id === name) });

  const update = (database: SqlDatabase, changes: Record<string, unknown>): void =>
    in_transaction(database, () => {
      database.prepare(`INSERT OR IGNORE INTO ${table} (id) VALUES (?)`).run(name);
      entity.methods.update_record(database, name, changes as never);
    });

  // ── History ──

  const text_of = (snapshot: Snapshot): string => String(snapshot[table]?.[0]?.[text_column] ?? "");
  const kept = item_history_feature([
    {
      kind: name,
      label,
      item_table: table,
      levels: [{ table, column: "id" }],
      watches: [{ table, item_columns: ["id"] }],
      name_of: () => label,
      summary: (snapshot) => clip_snippet(text_of(snapshot), 60) || "Empty",
      fold_within_ms,
    },
  ]);
  const history = kept.histories[0]!;

  // ── Items ──

  const fields_of = (text: string) => ({ title: label, snippet: text });
  const items = (database: SqlDatabase): (ItemFields & { text: string })[] => {
    const changed = history.read_versions(database, name)[0];
    const text = String(get(database)[text_field] ?? "");
    return changed ? [{ id: name, kind: name, changed_at: changed.changed_at, ...fields_of(text), text }] : [];
  };
  const item_methods = (database: SqlDatabase) =>
    item_calls(
      {
        kinds: [{ kind: name, label, has_text: true }],
        search: (query) => {
          const words = query.toLowerCase().split(/\s+/);
          return items(database).filter((item) => words.every((word) => `${label}\n${item.text}`.toLowerCase().includes(word)));
        },
        get: (ids) => items(database).filter((item) => ids.includes(item.id)),
        changes: (since, limit) => history_item_changes([{ kind: name, history, item: (snapshot) => fields_of(text_of(snapshot)) }], () => database)(since, limit),
        text: (ids) => items(database).filter((item) => ids.includes(item.id)).map((item) => ({ id: item.id, text: item.text, changed_at: item.changed_at, format: fields[text_field]!.type === "markdown" ? "markdown" : "plain" })),
      },
      { scheme: link_scheme },
    );
  const items_api = item_calls({ kinds: [], search: () => [], get: () => [], changes: () => [], text: () => [] }, { scheme: link_scheme }).api;

  // ── Calls ──

  const methods = {
    [`get_${name}`]: get,
    [`update_${name}`]: update,
    ...kept.methods,
    list_item_kinds: (database: SqlDatabase) => item_methods(database).methods.list_item_kinds(),
    search_items: (database: SqlDatabase, query: string, limit?: number) => item_methods(database).methods.search_items(query, limit),
    get_items: (database: SqlDatabase, ids: string[]) => item_methods(database).methods.get_items(ids),
    list_item_changes: (database: SqlDatabase, since?: string | null, limit?: number) => item_methods(database).methods.list_item_changes(since, limit),
    get_item_texts: (database: SqlDatabase, ids: string[]) => item_methods(database).methods.get_item_texts(ids),
  };
  const lower = label.toLowerCase();
  const api = {
    [`get_${name}`]: { description: `Gives the ${lower}; its fields are empty until it is first changed.`, params: [] },
    [`update_${name}`]: {
      description: `Changes the ${lower}. Each field given replaces the whole of what it held; the ${lower} as it was stays in its history.`,
      params: entity.api.update_record.params!.filter((param) => param.name === "changes"),
    },
    ...kept.api,
    ...items_api,
  };

  return {
    ...define_feature({ id: name, migrations: options.migrations, tables: [entity.synced_table], methods, api: api as ApiSpec<typeof methods>, histories: kept.histories }),
    schema_problems: entity.schema_problems,
    entity: { name, label, plural_label: entity.plural_label, fields, keys: entity.keys, label_of: entity.label_of, text_field, call_names: { get: `get_${name}`, update: `update_${name}` } },
  } as unknown as SingleEntityFeature<Name, Fields>;
}
