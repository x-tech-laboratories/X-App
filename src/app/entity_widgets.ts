// A widget that shows an entity's own records, named in define_app by the entity and nothing drawn by the app: the page
// draws it with the entity's default views, and Android's home screen from the same rows.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { Entity } from "../entity.ts";
import { referenced_fields, select_ids, type FilterCatalogue, type FilterNode, type FilterScalar, type SortKey } from "../filter.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// What the page's entity views read of an entity.
export type EntityShape = Pick<Entity, "fields" | "label_of" | "label" | "plural_label"> & { keys: readonly string[] };

// What a widget reads of the entity define_entity gives.
export interface ListedEntity extends EntityShape {
  name: string;
  table: string;
  call_names: { list: string; get: string; update: string };
  // Its add_ takes an id from its caller, which no form or link gives.
  given_id?: boolean;
  // Its records have a key and no id, so no page or widget shows them.
  key?: readonly string[];
  // oxlint-disable-next-line typescript/no-explicit-any -- each entity's own record
  title_of: (record: any) => string;
}

// The one record single_entity_feature keeps, given as its entity; its text field is what a widget shows.
export interface SingleEntity extends EntityShape {
  name: string;
  call_names: { get: string; update: string };
  text_field: string;
}

export interface EntityWidget {
  entity: ListedEntity | SingleEntity;
  // The fields shown, in this order; all the entity's views show unless set.
  fields?: readonly string[];
  // Which records, in what order and how many, such as the ones not done by day; all, as their list call gives them, unless set.
  filter?: FilterNode;
  sort?: readonly SortKey[];
  limit?: number;
  // What it says while there is nothing to show, such as "Write anything".
  empty?: string;
}

// The entity with only the fields a widget shows, in their order.
export const shown_entity = ({ entity, fields }: EntityWidget): EntityShape => (fields ? { ...entity, keys: fields } : entity);

export const is_single = (entity: ListedEntity | SingleEntity): entity is SingleEntity => "text_field" in entity;

// Any record, as its calls give it.
export type WidgetRecord = Record<string, FilterScalar> & { id: string };

function catalogue_of(entity: EntityShape): FilterCatalogue {
  return { table: "records", fields: Object.fromEntries(entity.keys.map((key) => [key, { kind: "column" as const, column: key, ...(entity.fields[key]!.type === "date" ? { clock: "iso" as const } : {}) }])) };
}

// ── Checking ─────────────────────────────────────────────────────────────────

// Why the widget cannot be shown, such as a field its entity has not, or null when it can.
export function entity_widget_problem({ entity, fields = [], filter, sort = [], limit }: EntityWidget): string | null {
  const unknown = [...fields, ...sort.map((key) => key.field), ...(filter ? referenced_fields(filter) : [])].find((field) => !Object.hasOwn(entity.fields, field));
  if (!is_single(entity) && entity.key) return `shows ${entity.label}, whose records have a key and no id`;
  if (unknown !== undefined) return `names the field ${unknown}, which ${entity.label} has not`;
  if (is_single(entity) && (fields.length > 0 || filter || sort.length > 0 || limit !== undefined)) return `shows the one ${entity.label}, so it takes no fields, filter, sort or limit`;
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) return "needs a limit of at least 1";
  // Tried on a record with no values, since an operator filters does not know is found only once one is tested.
  try {
    if (filter) select_ids(catalogue_of(entity), filter, [{ id: "", values: {} }], { now: 0 });
  } catch (error) {
    return `has a filter that fails: ${error instanceof Error ? error.message : String(error)}`;
  }
  return null;
}

// ── Reading ──────────────────────────────────────────────────────────────────

// A record's values as they are stored, which is what a filter and a sort compare: a parsed field's 1 or 0, or its JSON text.
function stored_values(entity: EntityShape, record: WidgetRecord): Record<string, FilterScalar> {
  const stored = (key: string, value: unknown): unknown => (!entity.fields[key]?.parsed || value === null ? value : entity.fields[key].type === "boolean" ? Number(value) : JSON.stringify(value));
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, stored(key, value) as FilterScalar]));
}

type RecordCalls = Record<string, (...args: never[]) => Promise<unknown>>;

// The records the widget shows now, read with the entity's own calls.
export async function read_widget_records({ entity, filter, sort, limit }: EntityWidget, calls: object, now = Date.now()): Promise<WidgetRecord[]> {
  const table = calls as RecordCalls;
  if (is_single(entity)) return [(await table[entity.call_names.get]!()) as WidgetRecord];
  const records = (await table[entity.call_names.list]!()) as WidgetRecord[];
  if (!filter && !sort?.length) return records.slice(0, limit);
  const by_id = new Map(records.map((record) => [record.id, record]));
  const all = { op: "and" as const, children: [] };
  const ids = select_ids(catalogue_of(entity), filter ?? all, records.map((record) => ({ id: record.id, values: stored_values(entity, record) })), { now, ...(sort ? { sort } : {}) });
  return ids.slice(0, limit).map((id) => by_id.get(String(id))!);
}
