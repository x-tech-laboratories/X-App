// Several kinds of record as one feature: each one's table and calls, a history of them all, and the item calls other
// programs read them through. single_entity makes the one record of an app that keeps only one, and app/manifest_app
// every record a manifest names.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { ApiSpec } from "../api_spec.ts";
import { column_default, define_entity, type EntityField } from "../entity.ts";
import { clip_snippet, history_item_changes, item_calls, type ItemFields } from "../items.ts";
import { in_transaction, type MigrationStep, type SqlDatabase } from "../sql.ts";
import { define_feature, type Feature, type StoreMethod } from "./define.ts";
import type { ListedEntity, SingleEntity } from "./entity_widgets.ts";
import { item_history_feature, type Snapshot } from "./item_history.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface KeptRecord {
  // Its name in calls and links, and in the plural for the calls of one there are many of.
  name: string;
  plural: string;
  label: string;
  plural_label?: string;
  table: string;
  fields: Record<string, EntityField>;
  // Only one is kept, whose id is its name, so every device has the same one.
  single?: boolean;
  // The text that is its content; a single record needs one.
  body?: string;
  add_with?: readonly string[];
  order?: string;
}

export interface RecordsFeatureOptions {
  // Whose steps the migrations count as.
  id: string;
  migrations: readonly MigrationStep[];
  link_scheme: string;
}

export interface RecordsFeature extends Feature {
  // Each record described as data, for the widgets and pages that show it.
  entities: Readonly<Record<string, ListedEntity | SingleEntity>>;
  // What differs between the live tables and the records.
  schema_problems: (database: SqlDatabase) => string[];
}

type Row = Record<string, unknown> & { id: string };

interface Part {
  record: KeptRecord;
  tables: Feature["tables"];
  methods: Record<string, StoreMethod>;
  api: Record<string, ApiSpec<Record<string, StoreMethod>>[string]>;
  shape: ListedEntity | SingleEntity;
  schema_problems: (database: SqlDatabase) => string[];
  // The rows kept, and a row's title and body from its fields.
  rows: (database: SqlDatabase) => Row[];
  title_of: (row: Row) => string;
}

// Text that saves itself keeps one version in this long while it only grows.
const fold_within_ms = 5 * 60 * 1000;

// When a record was last changed, for one kept since before its history was.
const before_history = new Date(0).toISOString();

// ── One kind of record ───────────────────────────────────────────────────────

function many_part(record: KeptRecord): Part {
  const { name, plural, label, table, fields } = record;
  const entity = define_entity({ name, plural, label, table, fields, add_with: record.add_with ?? [], order: record.order ?? "id", ...(record.plural_label ? { plural_label: record.plural_label } : {}) });
  return {
    record,
    tables: [entity.synced_table],
    methods: entity.methods as unknown as Record<string, StoreMethod>,
    api: entity.api as Part["api"],
    shape: entity as unknown as ListedEntity,
    schema_problems: entity.schema_problems,
    rows: (database) => entity.methods[`list_${plural}`]!(database as never) as unknown as Row[],
    title_of: entity.title_of as (row: Row) => string,
  };
}

function single_part(record: KeptRecord): Part {
  const { name, label, table, fields } = record;
  const text_field = record.body;
  if (!text_field || !Object.hasOwn(fields, text_field)) throw new Error(`${name} needs a text field that is its body.`);
  const unfilled = Object.keys(fields).filter((key) => fields[key]!.required);
  if (unfilled.length) throw new Error(`${name} is there before anyone fills it in, so ${unfilled.join(", ")} cannot be required`);

  const entity = define_entity({ name: "record", plural: "records", label, table, fields, add_with: [], order: "id" });
  const defaults = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.nullable && field.default === undefined ? null : column_default(field)]));

  // The row is made by the first change, not on opening, so a new device's empty record never syncs over a filled one.
  const rows = (database: SqlDatabase): Row[] => (entity.methods.list_records(database) as Row[]).filter((row) => row.id === name);
  const get = (database: SqlDatabase): Row => ({ ...defaults, ...rows(database)[0], id: name });
  const update = (database: SqlDatabase, changes: Record<string, unknown>): void =>
    in_transaction(database, () => {
      database.prepare(`INSERT OR IGNORE INTO ${table} (id) VALUES (?)`).run(name);
      entity.methods.update_record(database, name, changes as never);
    });

  const lower = label.toLowerCase();
  return {
    record,
    tables: [entity.synced_table],
    methods: { [`get_${name}`]: get, [`update_${name}`]: update },
    api: {
      [`get_${name}`]: { description: `Gives the ${lower}; its fields are empty until it is first changed.`, params: [] },
      [`update_${name}`]: {
        description: `Changes the ${lower}. Each field given replaces the whole of what it held; the ${lower} as it was stays in its history.`,
        params: entity.api.update_record.params!.filter((param) => param.name === "changes"),
      },
    },
    shape: { name, label, plural_label: entity.plural_label, fields, keys: entity.keys, label_of: entity.label_of, text_field, call_names: { get: `get_${name}`, update: `update_${name}` } },
    schema_problems: entity.schema_problems,
    rows,
    title_of: () => label,
  };
}

// ── The feature ──────────────────────────────────────────────────────────────

export function records_feature(records: readonly KeptRecord[], options: RecordsFeatureOptions): RecordsFeature {
  const parts = records.map((record) => (record.single ? single_part(record) : many_part(record)));

  // ── History ──

  // A version's row by the record's fields, from the columns it was kept in.
  const row_of = ({ record }: Part, snapshot: Snapshot): Row => {
    const kept = snapshot[record.table]?.[0] ?? {};
    return { id: String(kept.id ?? ""), ...Object.fromEntries(Object.entries(record.fields).map(([key, field]) => [key, kept[field.column ?? key]])) };
  };
  const body_of = ({ record }: Part, row: Row): string => (record.body ? String(row[record.body] ?? "") : "");
  const kept = item_history_feature(
    parts.map((part) => ({
      kind: part.record.name,
      label: part.record.label,
      item_table: part.record.table,
      levels: [{ table: part.record.table, column: "id" }],
      watches: [{ table: part.record.table, item_columns: ["id"] }],
      name_of: (snapshot) => part.title_of(row_of(part, snapshot)),
      summary: (snapshot) => clip_snippet(body_of(part, row_of(part, snapshot)), 60) || (part.record.body ? "Empty" : ""),
      fold_within_ms,
    })),
  );

  // ── Items ──

  type Found = ItemFields & { text: string; format: "markdown" | "plain" };
  const fields_of = (part: Part, row: Row) => ({ title: part.title_of(row), snippet: body_of(part, row) });
  function items(database: SqlDatabase, wanted: (item: { id: string; title: string; text: string }) => boolean): Found[] {
    return parts.flatMap((part, index) =>
      part.rows(database).flatMap((row): Found[] => {
        const text = body_of(part, row);
        const shown = fields_of(part, row);
        if (!wanted({ id: row.id, title: shown.title, text })) return [];
        const changed_at = kept.histories[index]!.read_versions(database, row.id)[0]?.changed_at ?? before_history;
        return [{ id: row.id, kind: part.record.name, changed_at, ...shown, text, format: part.record.body && part.record.fields[part.record.body]!.type === "markdown" ? "markdown" : "plain" }];
      }),
    );
  }

  const source = (database: () => SqlDatabase) =>
    item_calls(
      {
        kinds: parts.map(({ record }) => ({ kind: record.name, label: record.label, has_text: record.body !== undefined })),
        search: (query) => {
          const words = query.toLowerCase().split(/\s+/);
          return items(database(), (item) => words.every((word) => `${item.title}\n${item.text}`.toLowerCase().includes(word)));
        },
        get: (ids) => items(database(), (item) => ids.includes(item.id)),
        changes: (since, limit) => history_item_changes(parts.map((part, index) => ({ kind: part.record.name, history: kept.histories[index]!, item: (snapshot: Snapshot) => fields_of(part, row_of(part, snapshot)) })), database)(since, limit),
        text: (ids) => items(database(), (item) => ids.includes(item.id)).map(({ id, text, changed_at, format }) => ({ id, text, changed_at, format })),
      },
      { scheme: options.link_scheme },
    );
  const { api: items_api, methods: item_methods } = source(() => { throw new Error("The item calls are described without a database."); });
  const bound_items = Object.fromEntries(
    (Object.keys(item_methods) as (keyof typeof item_methods)[]).map((name) => [name, (database: SqlDatabase, ...args: unknown[]) => (source(() => database).methods[name] as (...given: unknown[]) => unknown)(...args)]),
  );

  return {
    ...define_feature({
      id: options.id,
      migrations: options.migrations,
      tables: parts.flatMap((part) => part.tables),
      methods: Object.assign({}, ...parts.map((part) => part.methods), kept.methods, bound_items) as Record<string, StoreMethod>,
      api: Object.assign({}, ...parts.map((part) => part.api), kept.api, items_api) as ApiSpec<Record<string, StoreMethod>>,
      histories: kept.histories,
    }),
    schema_problems: (database) => parts.flatMap((part) => part.schema_problems(database)),
    entities: Object.fromEntries(parts.map((part) => [part.record.name, part.shape])),
  };
}
