// Several kinds of record as one feature: each one's table and calls, a history of them all, and the item calls other
// programs read them through. single_entity makes the one record of an app that keeps only one, and app/manifest_app
// every record a manifest names.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { ApiSpec } from "../api_spec.ts";
import { column_default, define_entity, real_value, type EntityCall, type EntityField } from "../entity.ts";
import type { History, HistoryWatch } from "../history.ts";
import { clip_snippet, history_item_changes, item_calls, type ItemFields } from "../items.ts";
import { in_transaction, type MigrationStep, type SqlDatabase } from "../sql.ts";
import { text_hash } from "../text_index.ts";
import { changed_since_typed } from "../typed_on.ts";
import { define_feature, type Feature, type StoreMethod } from "./define.ts";
import type { ListedEntity, SingleEntity } from "./entity_widgets.ts";
import { item_history_feature, type ItemKind, type ItemLevel, type Snapshot } from "./item_history.ts";
import { install_saves_made, note_save_made, save_made } from "./saves_made.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface KeptEntity {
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
  // The link field naming the record whose history keeps it, such as a set's workout.
  part_of?: string;
  // The calls offered beyond the app's own commands, all unless set, and older names of them.
  calls?: readonly EntityCall[];
  aliases?: Readonly<Record<string, EntityCall>>;
  // update_ and remove_ refuse an id no record has.
  must_exist?: boolean;
  // add_ takes the record's id from its caller, first.
  given_id?: boolean;
  // The fields that form the record's key, in place of an id; it then has no history and is no item.
  key?: readonly string[];
  indexes?: Readonly<Record<string, readonly string[]>>;
  history_name?: string;
  history?: boolean;
  history_name_of?: (snapshot: Snapshot) => string;
  history_summary?: (snapshot: Snapshot) => string;
  item?: boolean;
  item_fields?: (row: Record<string, unknown>) => Omit<ItemFields, "id" | "kind" | "changed_at">;
}

export interface EntitiesFeatureOptions {
  // Whose steps the migrations count as.
  id: string;
  migrations: readonly MigrationStep[];
  link_scheme: string;
  // Set false while an older app migrating incrementally still supplies its own history_feature or items_feature.
  include_history?: boolean;
  include_items?: boolean;
  // Tables already owned by a feature in manifest.features (e.g. for its catalogue), so sync never registers them twice.
  claimed_tables?: ReadonlySet<string>;
  // Extra non-id history kinds (e.g. date-keyed or key-keyed tables) merged into the generated history feature.
  extra_history_kinds?: readonly ItemKind[];
  history_item_id_description?: string;
}

export interface EntitiesFeature extends Feature {
  // Each record described as data, for the widgets and pages that show it.
  entities: Readonly<Record<string, ListedEntity | SingleEntity>>;
  // What differs between the live tables and the records.
  schema_problems: (database: SqlDatabase) => string[];
  // Every call of every record, those it offers to nobody else included, for the app's own commands.
  own_calls: Readonly<Record<string, StoreMethod>>;
  // Generated history instances keyed by item kind name.
  histories_by_kind: ReadonlyMap<string, History<Snapshot>>;
}

type Row = Record<string, unknown> & { id: string };

interface Part {
  record: KeptEntity;
  tables: Feature["tables"];
  methods: Record<string, StoreMethod>;
  api: Record<string, ApiSpec<Record<string, StoreMethod>>[string]>;
  own_calls: Record<string, StoreMethod>;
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

function many_part(record: KeptEntity): Part {
  const { name, plural, label, table, fields } = record;
  if (record.key && record.part_of !== undefined) throw new Error(`${name} has a key, so it cannot be part_of ${record.part_of}: a history keeps its parts by id.`);
  if (record.key && record.history) throw new Error(`${name} has a key, so it cannot be history: true: versions are kept by id.`);
  if (record.key && record.item) throw new Error(`${name} has a key, so it cannot be item: true: an item is named by its id.`);
  const key_order = (record.key ?? []).map((key) => fields[key]?.column ?? key).join(", ");
  const described = { name, plural, label, table, fields, add_with: record.add_with ?? [], order: record.order ?? (key_order || "id"), ...(record.key ? { key: record.key } : {}), ...(record.plural_label ? { plural_label: record.plural_label } : {}), ...(record.must_exist ? { must_exist: true } : {}), ...(record.given_id ? { given_id: true } : {}) };
  const entity = define_entity(described);
  // The same record with only what it offers, so a command may take the name of a call left out.
  const offered = record.calls || record.aliases ? define_entity({ ...described, ...(record.calls ? { calls: record.calls } : {}), ...(record.aliases ? { aliases: record.aliases } : {}) }) : entity;
  return {
    record,
    tables: [entity.synced_table],
    methods: offered.methods as unknown as Record<string, StoreMethod>,
    api: offered.api as Part["api"],
    own_calls: entity.methods as unknown as Record<string, StoreMethod>,
    shape: entity as unknown as ListedEntity,
    schema_problems: entity.schema_problems,
    rows: (database) => entity.methods[`list_${plural}`]!(database as never) as unknown as Row[],
    title_of: entity.title_of as (row: Row) => string,
  };
}

const longest_save_id = 100;
const bad_request = (message: string): Error => Object.assign(new Error(message), { statusCode: 400 });

function single_part(record: KeptEntity): Part {
  const { name, label, table, fields } = record;
  if (record.key) throw new Error(`${name} is the only one kept, under its name as its id, so it cannot have a key`);
  const text_field = record.body;
  if (!text_field || !Object.hasOwn(fields, text_field)) throw new Error(`${name} needs a text field that is its body.`);
  const unfilled = Object.keys(fields).filter((key) => fields[key]!.required);
  if (unfilled.length) throw new Error(`${name} is there before anyone fills it in, so ${unfilled.join(", ")} cannot be required`);

  if (record.must_exist) throw new Error(`${name} is there before anyone fills it in, so it cannot be must_exist: true`);
  if (record.given_id) throw new Error(`${name} is never added, so it cannot be given_id: true`);
  const cleaned = Object.keys(fields).filter((key) => fields[key]!.not_blank);
  if (cleaned.length) throw new Error(`${name} is saved as it is typed, so ${cleaned.join(", ")} cannot be not_blank: true`);
  const emptied = Object.keys(fields).filter((key) => fields[key]!.blank_as_null);
  if (emptied.length) throw new Error(`${name} is saved as it is typed, so ${emptied.join(", ")} cannot be blank_as_null: true`);
  const timed = Object.keys(fields).filter((key) => fields[key]!.created);
  if (timed.length) throw new Error(`${name} is never added, so ${timed.join(", ")} cannot be created: true`);

  const entity = define_entity({ name: "record", plural: "records", label, table, fields, add_with: [], order: "id" });
  const default_of = (field: EntityField): unknown => (field.parsed ? real_value(field, column_default(field)) : column_default(field));
  const defaults = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.nullable && field.default === undefined ? null : default_of(field)]));

  // The row is made by the first change, not on opening, so a new device's empty record never syncs over a filled one.
  const rows = (database: SqlDatabase): Row[] => (entity.methods.list_records(database) as Row[]).filter((row) => row.id === name);
  const get = (database: SqlDatabase): Row => ({ ...defaults, ...rows(database)[0], id: name });
  const update = (database: SqlDatabase, changes: Record<string, unknown>, typed_on?: readonly string[] | null, save_id?: string | null): void => {
    const words = changes[text_field];
    const is_given = (value: unknown): boolean => value !== undefined && value !== null;
    if (is_given(typed_on) && !(Array.isArray(typed_on) && typed_on.every((hash) => typeof hash === "string"))) throw bad_request("typed_on is a list of hashes.");
    if (is_given(typed_on) && typeof words !== "string") throw bad_request(`typed_on needs the ${text_field} it was typed on to be changed.`);
    if (is_given(save_id) && !(typeof save_id === "string" && save_id.length > 0 && save_id.length <= longest_save_id)) throw bad_request(`save_id is a text of 1 to ${longest_save_id} characters.`);
    in_transaction(database, () => {
      const change_hash = save_id ? text_hash(JSON.stringify(changes)) : "";
      const made = save_id ? save_made(database, save_id) : null;
      if (made !== null && made !== change_hash) throw bad_request("save_id was given to another change already.");
      // Made once is made, even when the text was put back since to one the words were typed on.
      if (made !== null) return;
      let wanted = changes;
      if (typed_on) {
        const current = String(get(database)[text_field] ?? "");
        if (current === words) {
          const { [text_field]: _saved_already, ...others } = changes;
          wanted = others;
        } else if (!typed_on.includes(text_hash(current))) throw changed_since_typed(label, current);
      }
      if (Object.keys(wanted).length > 0) {
        database.prepare(`INSERT OR IGNORE INTO ${table} (id) VALUES (?)`).run(name);
        entity.methods.update_record(database, name, wanted as never);
      }
      if (save_id) note_save_made(database, save_id, change_hash);
    });
  };

  const lower = label.toLowerCase();
  const methods = { [`get_${name}`]: get, [`update_${name}`]: update };
  return {
    record,
    tables: [entity.synced_table],
    methods,
    own_calls: methods,
    api: {
      [`get_${name}`]: { description: `Gives the ${lower}; its fields are empty until it is first changed.`, params: [] },
      [`update_${name}`]: {
        description: `Changes the ${lower}. Each field given replaces the whole of what it held; the ${lower} as it was stays in its history.`,
        params: [
          ...entity.api.update_record.params!.filter((param) => param.name === "changes"),
          {
            name: "typed_on",
            optional: true,
            unlisted: true,
            schema: { type: "array", items: { type: "string" }, description: `Hashes (text_hash) of the texts the new ${text_field} was written on. Given, it is saved only over one of them, and refused when the ${lower} has another text by now.` },
          },
          {
            name: "save_id",
            optional: true,
            unlisted: true,
            schema: { type: "string", description: "An id of this change's own, the same each time it is sent again. A change made already is not made twice, and not refused." },
          },
        ],
      },
    },
    shape: { name, label, plural_label: entity.plural_label, fields, keys: entity.keys, label_of: entity.label_of, text_field, call_names: { get: `get_${name}`, update: `update_${name}` } },
    schema_problems: entity.schema_problems,
    rows,
    title_of: () => label,
  };
}

// ── Records that are part of another ─────────────────────────────────────────

const column_of = ({ fields }: KeptEntity, key: string): string => fields[key]!.column ?? key;

// The record each part belongs to, by the part's name.
function owners_of(records: readonly KeptEntity[]): Map<string, KeptEntity> {
  const owners = new Map<string, KeptEntity>();
  for (const record of records) {
    if (record.part_of === undefined) continue;
    const field = Object.hasOwn(record.fields, record.part_of) ? record.fields[record.part_of]! : undefined;
    const owner = records.find((each) => each.table === field?.to);
    if (record.single || field?.type !== "link" || field.on_delete !== "cascade" || !owner) throw new Error(`${record.name} is part_of ${record.part_of}, which must be its link to another record's table with on_delete: "cascade".`);
    owners.set(record.name, owner);
  }
  for (const record of records) {
    const above = new Set<string>();
    for (let at: KeptEntity | undefined = record; at; at = owners.get(at.name)) {
      if (above.has(at.name)) throw new Error(`${record.name} is part of itself.`);
      above.add(at.name);
    }
  }
  return owners;
}

// The rows one record's history keeps, its parts' below it, and the tables whose writes change it.
function kept_with(root: KeptEntity, records: readonly KeptEntity[], owners: ReadonlyMap<string, KeptEntity>): { levels: ItemLevel[]; watches: HistoryWatch[] } {
  const levels: ItemLevel[] = [{ table: root.table, column: "id" }];
  const watches: HistoryWatch[] = [{ table: root.table, item_columns: ["id"] }];
  const add_parts = (owner: KeptEntity, level: number, root_id: (owner_id: string) => string): void => {
    for (const part of records.filter((each) => owners.get(each.name) === owner)) {
      const column = column_of(part, part.part_of!);
      levels.push({ table: part.table, column, from: { level, column: "id" } });
      watches.push(owner === root ? { table: part.table, item_columns: [column] } : { table: part.table, item_lookup: (row) => root_id(`${row}.${column}`) });
      add_parts(part, levels.length - 1, (part_id) => `SELECT (${root_id(`${part.table}.${column}`)}) FROM ${part.table} WHERE id = ${part_id}`);
    }
  };
  add_parts(root, 0, (owner_id) => owner_id);
  return { levels, watches };
}

// ── The feature ──────────────────────────────────────────────────────────────

export function entities_feature(records: readonly KeptEntity[], options: EntitiesFeatureOptions): EntitiesFeature {
  for (const record of records) {
    const link = Object.keys(record.fields).find((key) => record.fields[key]!.type === "link" && records.some((each) => each.key && each.table === record.fields[key]!.to));
    if (link !== undefined) throw new Error(`${record.name}'s ${link} links to ${record.fields[link]!.to}, whose records have a key and no id, so no link can name one.`);
  }
  const parts = records.map((record) => (record.single ? single_part(record) : many_part(record)));
  const owners = owners_of(records);
  // A part of another record is in that one's history, and is no item of its own.
  const items_kept = parts.filter(({ record }) => !owners.has(record.name) && !record.key);

  // ── History ──

  // A version's row by the record's fields, from the columns it was kept in.
  const row_of = (part: Part, snapshot: Snapshot): Row => {
    const { record } = part;
    const kept = read_older(part, snapshot)[record.table]?.[0] ?? {};
    return { id: String(kept.id ?? ""), ...Object.fromEntries(Object.entries(record.fields).map(([key, field]) => [key, field.parsed ? real_value(field, kept[field.column ?? key]) : kept[field.column ?? key]])) };
  };
  // An older entity kept a version as its fields alone, not as rows by table.
  const read_older = ({ record }: Part, snapshot: Snapshot): Snapshot => {
    if (Object.hasOwn(snapshot, record.table)) return snapshot;
    const flat = snapshot as unknown as Record<string, unknown>;
    return { [record.table]: [Object.fromEntries(Object.entries(flat).map(([key, value]) => [Object.hasOwn(record.fields, key) ? column_of(record, key) : key, value]))] };
  };
  const body_of = ({ record }: Part, row: Row): string => (record.body ? String(row[record.body] ?? "") : "");
  // A record under another of its own kind comes back with the one it was deleted with.
  const parent_of = (part: Part): { parent_of?: (snapshot: Snapshot) => string | null } => {
    const link = Object.keys(part.record.fields).find((key) => part.record.fields[key]!.on_delete === "cascade" && part.record.fields[key]!.to === part.record.table);
    return link === undefined ? {} : { parent_of: (snapshot) => (row_of(part, snapshot)[link] as string | null | undefined) ?? null };
  };
  const history_parts = items_kept.filter(({ record }) => record.history !== false);
  const all_history_kinds: ItemKind[] = [
    ...history_parts.map((part): ItemKind => ({
      kind: part.record.name,
      label: part.record.label,
      item_table: part.record.table,
      ...kept_with(part.record, records, owners),
      ...(part.record.history_name ? { history_name: part.record.history_name } : {}),
      ...parent_of(part),
      read_older: (snapshot) => read_older(part, snapshot),
      name_of: part.record.history_name_of ?? ((snapshot) => part.title_of(row_of(part, snapshot))),
      summary: part.record.history_summary ?? ((snapshot) => clip_snippet(body_of(part, row_of(part, snapshot)), 60) || (part.record.body ? "Empty" : "")),
      fold_within_ms,
    })),
    ...(options.extra_history_kinds ?? []),
  ];
  const kept = item_history_feature(
    all_history_kinds,
    options.history_item_id_description ? { item_id_description: options.history_item_id_description } : undefined,
  );
  const histories_by_kind = new Map(all_history_kinds.map((kind, index) => [kind.kind, kept.histories[index]!]));

  // ── Items ──

  const exposed_parts = items_kept.filter(({ record }) => record.item !== false);
  type Found = ItemFields & { text: string; format: "markdown" | "plain" };
  const fields_of = (part: Part, row: Row): Omit<ItemFields, "id" | "kind" | "changed_at"> =>
    part.record.item_fields ? part.record.item_fields(row) : { title: part.title_of(row), snippet: body_of(part, row) };
  function items(database: SqlDatabase, wanted: (item: { id: string; title: string; text: string }) => boolean): Found[] {
    return exposed_parts.flatMap((part) => {
      const history = histories_by_kind.get(part.record.name);
      return part.rows(database).flatMap((row): Found[] => {
        const text = body_of(part, row);
        const shown = fields_of(part, row);
        if (!wanted({ id: row.id, title: shown.title, text: text || shown.snippet || "" })) return [];
        const changed_at = history?.read_versions(database, row.id)[0]?.changed_at ?? before_history;
        return [{ id: row.id, kind: part.record.name, changed_at, ...shown, text, format: part.record.body && part.record.fields[part.record.body]!.type === "markdown" ? "markdown" : "plain" }];
      });
    });
  }

  const source = (database: () => SqlDatabase) =>
    item_calls(
      {
        kinds: exposed_parts.map(({ record }) => ({ kind: record.name, label: record.label, has_text: record.body !== undefined })),
        search: (query) => {
          const words = query.toLowerCase().split(/\s+/);
          return items(database(), (item) => words.every((word) => `${item.title}\n${item.text}`.toLowerCase().includes(word)));
        },
        get: (ids) => items(database(), (item) => ids.includes(item.id)),
        changes: (since, limit) =>
          history_item_changes(
            exposed_parts.flatMap((part) => {
              const history = histories_by_kind.get(part.record.name);
              return history ? [{ kind: part.record.name, history, item: (snapshot: Snapshot) => fields_of(part, row_of(part, snapshot)) }] : [];
            }),
            database,
          )(since, limit),
        text: (ids) => items(database(), (item) => ids.includes(item.id)).map(({ id, text, changed_at, format }) => ({ id, text, changed_at, format })),
      },
      { scheme: options.link_scheme },
    );
  const { api: items_api, methods: item_methods } = source(() => { throw new Error("The item calls are described without a database."); });
  const bound_items = Object.fromEntries(
    (Object.keys(item_methods) as (keyof typeof item_methods)[]).map((name) => [name, (database: SqlDatabase, ...args: unknown[]) => (source(() => database).methods[name] as (...given: unknown[]) => unknown)(...args)]),
  );

  const include_history = options.include_history !== false;
  const include_items = options.include_items !== false;
  const claimed = options.claimed_tables;

  return {
    ...define_feature({
      id: options.id,
      migrations: options.migrations,
      tables: parts.flatMap((part) => part.tables).filter((table) => !claimed?.has(table.name)),
      methods: Object.assign({}, ...parts.map((part) => part.methods), include_history ? kept.methods : {}, include_items ? bound_items : {}) as Record<string, StoreMethod>,
      api: Object.assign({}, ...parts.map((part) => part.api), include_history ? kept.api : {}, include_items ? items_api : {}) as ApiSpec<Record<string, StoreMethod>>,
      histories: include_history ? kept.histories : [],
      ...(records.some((record) => record.single) ? { on_open: install_saves_made } : {}),
    }),
    schema_problems: (database) => parts.flatMap((part) => part.schema_problems(database)),
    own_calls: Object.assign({}, ...parts.map((part) => part.own_calls)) as Record<string, StoreMethod>,
    entities: Object.fromEntries(parts.map((part) => [part.record.name, part.shape])),
    histories_by_kind,
  };
}
