// The one record an app or a feature keeps, such as a scratchpad, described as data: its table, the calls that read and
// change it, its history and the item calls other programs read it through, all as one feature. Every device gives the
// record the same id, so sync sees one row.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { EntityChanges, EntityField, EntityRecord } from "../entity.ts";
import type { ItemMethods, ItemTextMethods } from "../items.ts";
import type { MigrationStep, SqlDatabase } from "../sql.ts";
import type { Feature } from "./define.ts";
import type { SingleEntity } from "./entity_widgets.ts";
import type { ItemHistoryMethods } from "./item_history.ts";
import { entities_feature } from "./entities_feature.ts";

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
  [Key in `update_${Name}`]: (database: SqlDatabase, changes: EntityChanges<Fields>, typed_on?: readonly string[] | null, save_id?: string | null) => void;
} & ItemHistoryMethods &
  OnDatabase<ItemMethods & ItemTextMethods>;

export type SingleEntityFeature<Name extends string, Fields extends Record<string, EntityField>> = Feature<SingleEntityMethods<Name, Fields>> & {
  schema_problems: (database: SqlDatabase) => string[];
  // The record described as data, for a widget that shows it.
  entity: SingleEntity;
};

// ── Feature ──────────────────────────────────────────────────────────────────

export function single_entity_feature<const Name extends string, const Fields extends Record<string, EntityField>, const Text extends keyof Fields & string>(
  options: SingleEntityOptions<Name, Fields, Text>,
): SingleEntityFeature<Name, Fields> {
  const { name, label, table, fields, text_field, migrations, link_scheme } = options;
  const { entities, own_calls: _own_calls, ...feature } = entities_feature([{ name, plural: `${name}s`, label, table, fields, single: true, body: text_field }], { id: name, migrations, link_scheme });
  return { ...feature, entity: entities[name] } as unknown as SingleEntityFeature<Name, Fields>;
}
