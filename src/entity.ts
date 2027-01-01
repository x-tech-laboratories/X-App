// One kind of record described as data: its table, its fields and their types. From it come the table's SQL, a check
// that the live table matches, the migration that adds a new field, the calls that list, read, add, change and remove
// records, what those calls take for programs, the synced table and the versions kept.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { JsonSchema, MethodSpec } from "./api_spec.ts";
import { is_day } from "./dates.ts";
import { create_history } from "./history.ts";
import { round_money } from "./money.ts";
import type { SqlDatabase, SqlValue } from "./sql.ts";
import type { SyncedTable } from "./sync_engine.ts";

// ── Fields ───────────────────────────────────────────────────────────────────

// integer is a whole number such as a count; json is text holding JSON, such as a list kept in one value.
export type FieldType = "text" | "markdown" | "number" | "integer" | "money" | "boolean" | "date" | "link" | "choice" | "json";

export interface EntityField {
  type: FieldType;
  // What the field holds, in words a person or a model reads; the API describes the field by it.
  hint: string;
  // The field's name on screen; the field's key in sentence case unless set.
  label?: string;
  // The column it is stored in, when that differs from the field's key.
  column?: string;
  // A field only its own command writes, such as a record's place; update_ refuses it.
  writable?: boolean;
  // When true, the column allows null and has no default.
  nullable?: boolean;
  // link: the table it points to; with must_exist the record must be there when the link is written.
  to?: string;
  must_exist?: boolean;
  // link: what happens to the record when the one it points to is deleted; cascade deletes it with that one.
  on_delete?: "cascade";
  // link: the record it names is the one this record sits under, in a tree of its own kind; none may go under itself.
  tree?: boolean;
  // choice: the values it may take, the first being the default.
  options?: readonly string[];
  // money: the decimal places kept, fixed or read from the database, such as a setting.
  places?: number | ((database: SqlDatabase) => number);
  // The field that names a record, such as its title.
  title?: boolean;
  // The column's default in place of its type's own (empty text, 0, the first choice, [] for json).
  default?: string | number;
  // A field every record is given a value for when it is added, stored NOT NULL with no default.
  required?: boolean;
  // text or markdown: the spaces around it are dropped, and add_ and update_ refuse one left empty.
  not_blank?: boolean;
  // text: the time the record was added, as ISO 8601 text; add_ sets it, takes no value for it, and update_ refuses it.
  created?: boolean;
  // text: the time the record was last changed, as ISO 8601 text; add_ and update_ set it and take no value for it.
  changed?: boolean;
  // boolean or json: list_ and get_ give true or false, or the value the JSON text holds, and add_ and update_ take the same.
  parsed?: boolean;
  // nullable text or markdown: the spaces around it are dropped, and one left empty is stored as null.
  blank_as_null?: boolean;
  // parsed json: whether a value has the shape the field holds; add_ and update_ refuse one that has not, and list_ and get_ give the default in its place.
  check?: (value: unknown) => boolean;
}

// The SQL each type is stored as; a test freezes it, so a new X-App cannot quietly change an app's schema.
export function column_sql(field: EntityField): string {
  const quoted = (value: string | number) => (typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`);
  const with_default = (sql: string, own: string | number) => `${sql} NOT NULL DEFAULT ${quoted(field.default ?? own)}`;
  if (field.required) return `${{ number: "REAL", money: "REAL", integer: "INTEGER", boolean: "INTEGER" }[field.type as string] ?? "TEXT"} NOT NULL`;
  if (field.nullable) return { number: "REAL", money: "REAL", integer: "INTEGER", boolean: "INTEGER" }[field.type as string] ?? "TEXT";
  switch (field.type) {
    case "text":
    case "markdown":
      return with_default("TEXT", "");
    case "json":
      return with_default("TEXT", "[]");
    case "number":
    case "money":
      return with_default("REAL", 0);
    case "integer":
    case "boolean":
      return with_default("INTEGER", 0);
    case "choice":
      return with_default("TEXT", field.options?.[0] ?? "");
    case "date":
    case "link":
      if (field.default !== undefined) return with_default("TEXT", field.default);
      return "TEXT NOT NULL";
  }
}

// The default the column carries, the same one column_sql writes.
export function column_default(field: EntityField): string | number {
  const sql = column_sql(field);
  const match = / DEFAULT (.+)$/.exec(sql);
  if (!match) return "";
  const value = match[1]!;
  return value.startsWith("'") ? value.slice(1, -1).replaceAll("''", "'") : Number(value);
}

// Whether update_ takes the field: not one only its own command writes, nor a time add_ or update_ sets.
const is_changed = (field: EntityField): boolean => field.writable !== false && !field.created && !field.changed;

function parsed_json(stored: unknown): unknown {
  try {
    return JSON.parse(String(stored)) as unknown;
  } catch {
    return stored;
  }
}

// Whether a value has a checked field's shape; a check that throws on it turns it down.
function fits(field: EntityField, value: unknown): boolean {
  try {
    return field.check!(value);
  } catch {
    return false;
  }
}

// What a checked field that cannot be null gives in place of a stored value that does not fit: its default.
const fallback_of = (field: EntityField): unknown => parsed_json(field.default ?? "[]");

// A value as a refusal shows it: its JSON where it has one, and no more than its first 200 characters.
function shown_value(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

// A stored value as a parsed field gives it: true, false or what the JSON text holds, the text itself where it is not JSON, and for a checked field null or its default in place of one that does not fit.
export function real_value(field: EntityField, stored: unknown): unknown {
  if (stored === null || stored === undefined) return null;
  if (field.type === "boolean") return stored !== 0;
  const value = parsed_json(stored);
  if (!field.check || fits(field, value)) return value;
  return field.nullable ? null : fallback_of(field);
}

// A field's value as stored, or undefined when the value is not one the field takes, so the change is left out.
function accepted(database: SqlDatabase, field: EntityField, value: unknown): SqlValue | undefined {
  if (value === null && field.nullable) return null;
  switch (field.type) {
    case "text":
    case "markdown":
      if (typeof value !== "string") return undefined;
      if (field.blank_as_null) return value.trim() || null;
      return field.not_blank ? value.trim() : value;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? value : undefined;
    case "integer":
      return typeof value === "number" && Number.isInteger(value) ? value : undefined;
    case "json":
      if (field.parsed) return value === null ? undefined : (JSON.stringify(value) as string | undefined);
      return typeof value === "string" ? value : value === undefined ? undefined : JSON.stringify(value);
    case "money":
      return round_money(value, typeof field.places === "function" ? field.places(database) : (field.places ?? 2));
    case "boolean":
      return value ? 1 : 0;
    case "choice":
      return field.options?.includes(value as string) ? (value as string) : undefined;
    case "date":
      return is_day(value) ? value : undefined;
    case "link":
      if (!value) return field.nullable ? null : undefined;
      return typeof value === "string" ? value : undefined;
  }
}

function field_schema(field: EntityField): JsonSchema {
  const type = { text: "string", markdown: "string", number: "number", integer: "integer", money: "number", boolean: "boolean", choice: "string", date: "string", link: "string", json: "string" }[field.type];
  if (field.type === "json" && field.parsed) return { description: `${field.hint} Any JSON value, such as a list or an object${field.nullable ? ", or null" : ""}; it is not given as text.` };
  return {
    type: field.nullable ? [type, "null"] : type,
    description: field.hint,
    ...(field.not_blank ? { minLength: 1 } : {}),
    ...(field.created || field.changed ? { format: "date-time" } : {}),
    ...(field.type === "date" ? { format: "date" } : {}),
    ...(field.type === "choice" ? { enum: field.options } : {}),
  };
}

function sentence_case(key: string): string {
  const words = key.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// An item's standard one-line description (a table column) and Markdown notes (the form's last section), about subject.
export function item_text_fields(subject: string) {
  return {
    description: { type: "text", label: "Description", hint: `One line on the ${subject}, shown in its table.` },
    notes: { type: "markdown", label: "Notes", hint: `Longer notes on the ${subject}, as Markdown.` },
  } as const satisfies Record<string, EntityField>;
}

// ── Entities ─────────────────────────────────────────────────────────────────

// move is a call of an entity kept in an order alone.
export type EntityCall = "list" | "get" | "add" | "update" | "remove" | "move";

// The field holding each record's place, when the entity is kept in an order: the one field order names, a number only move_ writes (writable: false).
export function order_field(entity: { fields: Readonly<Record<string, EntityField>>; order?: string | undefined }): string | undefined {
  const { fields, order } = entity;
  if (order === undefined || !Object.hasOwn(fields, order)) return undefined;
  const field = fields[order]!;
  return field.writable === false && (field.type === "integer" || field.type === "number") ? order : undefined;
}

// The links a record's place is counted within: those under the same record and owned by the same ones, its tree link and its cascading links.
function scope_links(fields: Readonly<Record<string, EntityField>>, tree_key: string | undefined): string[] {
  return Object.keys(fields).filter((key) => key === tree_key || (fields[key]!.type === "link" && fields[key]!.on_delete === "cascade"));
}

// A name's plural by the usual English endings: Exercise, Exercises; Category, Categories; Box, Boxes.
export function plural_of(label: string): string {
  if (/[^aeiou]y$/i.test(label)) return `${label.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(label)) return `${label}es`;
  return `${label}s`;
}

export interface EntityOptions<Name extends string, Plural extends string, Fields extends Record<string, EntityField>, AddWith extends readonly (keyof Fields & string)[], Aliases extends Record<string, EntityCall>, Only extends EntityCall = EntityCall, Order extends string = string, GivenId extends boolean = false, Key extends readonly (keyof Fields & string)[] = []> {
  // The record's name in calls, such as "budget_transaction", and in their plural, such as "budget_transactions".
  name: Name;
  plural: Plural;
  // The record's name on screen, such as "Transaction", and its plural, such as "Transactions"; the plural follows the
  // usual English endings unless given, for a word they get wrong, such as "People".
  label: string;
  plural_label?: string;
  // The table it adopts as it is; its key column is id, a text id every device makes on its own.
  table: string;
  fields: Fields;
  // The fields add_ takes, in order; the others start empty.
  add_with: AddWith;
  // How list_ orders the records, as SQL; or the one number field with writable: false holding each record's place, so that add_ puts a record last and move_ gives it another place.
  order: Order;
  // Keeps every version of each record, as <name>_versions.
  history?: boolean;
  // The field holding the id of the device a record is about, so that device may see and write it through its own scope.
  device_column?: keyof Fields & string;
  // Older names of the calls, kept working for programs that use them, such as { delete_budget_transaction: "remove" }.
  aliases?: Aliases;
  // The generated calls the app offers, all unless set, such as only get and remove where a command of the app's own
  // adds and changes records under rules of its own.
  calls?: readonly Only[];
  // update_ and remove_ refuse an id no record has, as get_ does, where they would otherwise do nothing.
  must_exist?: boolean;
  // add_ takes the record's id from its caller, first, where it otherwise makes one; it refuses a blank id and one a record has.
  given_id?: GivenId;
  // The fields that form the record's key, in order, in place of an id: the table's primary key, which get_, update_ and remove_ take and add_ takes first.
  key?: Key;
}

// A choice is one of its options where they are declared as literals, and any text where they are not.
type TextOf<Field extends EntityField> = Field extends { type: "choice"; options: readonly (infer Option extends string)[] } ? Option : string;
type StoredOf<Field extends EntityField> = Field["type"] extends "number" | "integer" | "money" | "boolean" ? number : Field["nullable"] extends true ? TextOf<Field> | null : TextOf<Field>;

// A parsed boolean is true or false and a parsed json the value its text holds; every other field is the value stored.
// A checked json is the shape its check tells, or null where the field may be null.
type CheckedOf<Field extends EntityField> = Field extends { check: (value: unknown) => value is infer Shape } ? Shape | (Field["nullable"] extends true ? null : never) : unknown;
type ValueOf<Field extends EntityField> = Field["parsed"] extends true ? (Field["type"] extends "boolean" ? boolean : Field["type"] extends "json" ? CheckedOf<Field> : StoredOf<Field>) : StoredOf<Field>;

// A record has an id unless its entity names the fields that form its key.
type Unkeyed = readonly [];
export type EntityRecord<Fields extends Record<string, EntityField>, KeyFields extends readonly string[] = []> = (KeyFields extends Unkeyed ? { id: string } : unknown) & { [Key in keyof Fields]: ValueOf<Fields[Key]> };

// What names one record in a call: its id, or the values of its key's fields in their order.
export type EntityKey<Fields extends Record<string, EntityField>, KeyFields extends readonly string[] = []> = KeyFields extends Unkeyed ? [id: string] : { -readonly [Index in keyof KeyFields]: ValueOf<Fields[KeyFields[Index] & keyof Fields]> };

// What update_ takes: the fields it may change, any of them.
export type EntityChanges<Fields extends Record<string, EntityField>, KeyFields extends readonly string[] = []> = { [Key in keyof Fields as Fields[Key]["writable"] extends false ? never : Fields[Key]["created"] extends true ? never : Fields[Key]["changed"] extends true ? never : Key extends KeyFields[number] ? never : Key]?: ValueOf<Fields[Key]> | (Fields[Key]["type"] extends "boolean" ? boolean : never) };

// What add_ takes: the values of the fields it is added with, after its id where the caller gives that, or after its key.
type AddedWith<Fields extends Record<string, EntityField>, AddWith extends readonly (keyof Fields & string)[]> = { [Index in keyof AddWith]: ValueOf<Fields[AddWith[Index]]> };
export type EntityAdded<Values extends readonly unknown[], GivenId extends boolean> = GivenId extends true ? [id: string, ...values: Values] : Values;

export type EntityAddedAt<Fields extends Record<string, EntityField>, Values extends readonly unknown[], GivenId extends boolean, KeyFields extends readonly string[]> = KeyFields extends Unkeyed ? EntityAdded<Values, GivenId> : [...EntityKey<Fields, KeyFields>, ...Values];
// add_ gives back the id it made or was given; a record with a key has none.
export type EntityAddResult<KeyFields extends readonly string[]> = KeyFields extends Unkeyed ? string : void;

type Calls<Fields extends Record<string, EntityField>, AddWith extends readonly (keyof Fields & string)[], GivenId extends boolean = false, KeyFields extends readonly string[] = []> = {
  list: (database: SqlDatabase, where?: Partial<EntityRecord<Fields, KeyFields>>) => EntityRecord<Fields, KeyFields>[];
  get: (database: SqlDatabase, ...key: EntityKey<Fields, KeyFields>) => EntityRecord<Fields, KeyFields>;
  add: (database: SqlDatabase, ...values: EntityAddedAt<Fields, AddedWith<Fields, AddWith>, GivenId, KeyFields>) => EntityAddResult<KeyFields>;
  update: (database: SqlDatabase, ...key_and_changes: [...EntityKey<Fields, KeyFields>, EntityChanges<Fields, KeyFields>]) => void;
  remove: (database: SqlDatabase, ...key: EntityKey<Fields, KeyFields>) => void;
  move: (database: SqlDatabase, id: string, position?: number | null, ...under: MovedUnder<Fields>) => void;
};

// Whether order names the field holding each record's place, as order_field finds it.
export type IsOrdered<Fields extends Record<string, EntityField>, Order extends string> = Order extends keyof Fields ? (Fields[Order] extends { writable: false; type: "integer" | "number" } ? true : false) : false;

// The link that makes the entity a tree, and the argument move_ takes for it.
export type TreeKey<Fields extends Record<string, EntityField>> = { [Key in keyof Fields]: Fields[Key] extends { tree: true } ? Key : never }[keyof Fields];
export type MovedUnder<Fields extends Record<string, EntityField>> = [TreeKey<Fields>] extends [never] ? [] : [under?: string | null];

type Offered<Call extends EntityCall, Only extends EntityCall, Key extends string> = Call extends Only ? Key : never;

// Whether the entity has update_: not when every field is part of its key, which leaves nothing to change.
export type HasUpdate<Fields extends Record<string, EntityField>, KeyFields extends readonly string[] = []> = KeyFields extends Unkeyed ? true : [Exclude<keyof Fields, KeyFields[number]>] extends [never] ? false : true;

export type EntityMethods<Name extends string, Plural extends string, Fields extends Record<string, EntityField>, AddWith extends readonly (keyof Fields & string)[], Aliases extends Record<string, EntityCall>, Only extends EntityCall = EntityCall, Order extends string = string, GivenId extends boolean = false, KeyFields extends readonly string[] = []> = {
  [Key in Offered<"list", Only, `list_${Plural}`>]: Calls<Fields, AddWith, GivenId, KeyFields>["list"];
} & { [Key in Offered<"get", Only, `get_${Name}`>]: Calls<Fields, AddWith, GivenId, KeyFields>["get"] } & { [Key in Offered<"add", Only, `add_${Name}`>]: Calls<Fields, AddWith, GivenId, KeyFields>["add"] } & {
  [Key in HasUpdate<Fields, KeyFields> extends true ? Offered<"update", Only, `update_${Name}`> : never]: Calls<Fields, AddWith, GivenId, KeyFields>["update"];
} & { [Key in Offered<"remove", Only, `remove_${Name}`>]: Calls<Fields, AddWith, GivenId, KeyFields>["remove"] } & {
  [Key in IsOrdered<Fields, Order> extends true ? Offered<"move", Only, `move_${Name}`> : never]: Calls<Fields, AddWith, GivenId, KeyFields>["move"];
} & { [Alias in keyof Aliases]: Calls<Fields, AddWith, GivenId, KeyFields>[Aliases[Alias]] };

type Method = (database: SqlDatabase, ...args: never[]) => unknown;

export function define_entity<
  const Name extends string,
  const Plural extends string,
  const Fields extends Record<string, EntityField>,
  const AddWith extends readonly (keyof Fields & string)[],
  const Aliases extends Record<string, EntityCall> = Record<never, EntityCall>,
  const Only extends EntityCall = EntityCall,
  const Order extends string = string,
  const GivenId extends boolean = false,
  const KeyFields extends readonly (keyof Fields & string)[] = [],
>(options: EntityOptions<Name, Plural, Fields, AddWith, Aliases, Only, Order, GivenId, KeyFields>) {
  type Row = EntityRecord<Fields>;
  const { name, plural, label, table, fields } = options;
  const keys = Object.keys(fields) as (keyof Fields & string)[];
  const column_of = (key: string): string => fields[key]!.column ?? key;
  const label_of = (key: string): string => fields[key]!.label ?? sentence_case(key);

  // ── Key ──

  const key: readonly string[] = options.key ?? [];
  const keyed = options.key !== undefined;
  if (keyed) {
    if (key.length === 0) throw new Error(`${name}'s key is empty: name the fields that form it, or leave key out for an id.`);
    key.forEach((each, index) => {
      if (!Object.hasOwn(fields, each)) throw new Error(`${name}'s key names ${each}, which is not one of its fields.`);
      if (key.indexOf(each) !== index) throw new Error(`${name}'s key names ${each} twice.`);
      const field = fields[each]!;
      if (field.nullable) throw new Error(`${name}'s ${each} is part of its key, so it cannot be nullable.`);
      if (!["text", "integer", "link", "choice"].includes(field.type)) throw new Error(`${name}'s ${each} is part of its key, so it must be text, an integer, a link or a choice.`);
      if (field.created || field.changed || field.writable === false) throw new Error(`${name}'s ${each} is part of its key, so it cannot be created: true, changed: true or writable: false.`);
      if ((options.add_with as readonly string[]).includes(each)) throw new Error(`add_${name} takes ${each} first, as part of the key, so add_with cannot name it`);
    });
    if (options.history) throw new Error(`${name} has a key, so it cannot keep history: versions are kept by id.`);
    if (options.given_id) throw new Error(`${name} has a key, which add_${name} takes, so it cannot be given_id: true.`);
    const tree = keys.find((each) => fields[each]!.tree);
    if (tree !== undefined) throw new Error(`${name} has a key, so ${tree} cannot be tree: true: a tree's link holds an id.`);
    const own = keys.find((each) => fields[each]!.type === "link" && fields[each]!.to === table);
    if (own !== undefined) throw new Error(`${name}'s ${own} links to ${table}, whose records have a key and no id, so no link can name one.`);
    if (order_field({ fields, order: options.order }) !== undefined) throw new Error(`${name} has a key, so its order cannot be a field holding each record's place: move_ names a record by id.`);
  }
  const key_fields = new Set(key);
  const key_columns = keyed ? key.map(column_of) : ["id"];
  const by_key = key_columns.map((column) => `${column} = ?`).join(" AND ");
  const key_of = (args: readonly unknown[]): SqlValue[] => args.slice(0, key_columns.length) as SqlValue[];
  const shown_key = (at: readonly SqlValue[]): string => at.map(String).join("/");
  const select = [...(keyed ? [] : ["id"]), ...keys.map((key) => (column_of(key) === key ? key : `${column_of(key)} AS ${key}`))].join(", ");
  const a_label = `${/^[aeiou]/i.test(label) ? "an" : "a"} ${label.toLowerCase()}`;

  // ── Schema ──

  const reference = (field: EntityField) => (field.type === "link" && field.on_delete === "cascade" && field.to ? ` REFERENCES ${field.to}(id) ON DELETE CASCADE` : "");
  // A key of one field is that column's primary key, and one of several is the table's.
  const primary = (each: string): string => (key.length === 1 && each === key[0] ? " PRIMARY KEY" : "");
  const create_sql = `CREATE TABLE ${table} (\n${keyed ? "" : "  id TEXT PRIMARY KEY,\n"}${keys.map((each) => `  ${column_of(each)} ${column_sql(fields[each]!)}${primary(each)}${reference(fields[each]!)}`).join(",\n")}${key.length > 1 ? `,\n  PRIMARY KEY (${key_columns.join(", ")})` : ""}\n)`;

  // What differs between the live table and the definition; none means the entity adopts the table as it is.
  function schema_problems(database: SqlDatabase): string[] {
    const live = new Map(
      database.prepare(`PRAGMA table_info(${table})`).all().map((row) => {
        const column = row as { name: string; type: string; notnull: number; dflt_value: string | null; pk: number };
        return [column.name, column] as const;
      }),
    );
    if (live.size === 0) return [`There is no table ${table}`];
    const problems: string[] = [];
    for (const key of keys) {
      const column = live.get(column_of(key));
      if (!column) {
        problems.push(`${table} has no column ${column_of(key)}`);
        continue;
      }
      // A table made by hand may leave NOT NULL off a key column, which its calls never write null to.
      const sql = `${column.type}${column.notnull || (keyed && column.pk > 0) ? " NOT NULL" : ""}${column.dflt_value === null ? "" : ` DEFAULT ${column.dflt_value}`}`;
      if (sql.toUpperCase() !== column_sql(fields[key]!).toUpperCase()) problems.push(`${table}.${column.name} is ${sql}, not ${column_sql(fields[key]!)}`);
    }
    const live_key = [...live.values()].filter((column) => column.pk > 0).sort((one, other) => one.pk - other.pk).map((column) => column.name);
    if (keyed && live_key.join(", ") !== key_columns.join(", ")) problems.push(`${table}'s primary key is ${live_key.join(", ") || "not set"}, not ${key_columns.join(", ")}`);
    return problems;
  }

  // ── Calls ──

  function find(database: SqlDatabase, ...at: SqlValue[]): Row | null {
    const row = database.prepare(`SELECT ${select} FROM ${table} WHERE ${by_key}`).get(...at);
    return row ? ({ ...(row as object) } as Row) : null;
  }

  function check_link(database: SqlDatabase, key: string, value: SqlValue): void {
    const field = fields[key]!;
    if (!(field.must_exist || field.tree) || value === null) return;
    if (!database.prepare(`SELECT 1 FROM ${field.to} WHERE id = ?`).get(value)) throw new Error(`No ${label_of(key).replace(/ id$/i, "").toLowerCase()} ${String(value)}`);
  }

  // ── Cleaned text, creation time and parsed values ──

  for (const key of keys) {
    const field = fields[key]!;
    if (field.not_blank && field.type !== "text" && field.type !== "markdown") throw new Error(`${name}'s ${key} is not_blank: true, so it must be text or markdown.`);
    if (field.created && field.type !== "text") throw new Error(`${name}'s ${key} is created: true, so it must be text.`);
    if (field.created && (options.add_with as readonly string[]).includes(key)) throw new Error(`add_${name} sets ${key} itself, so it cannot take it`);
    if (field.changed && (field.type !== "text" || field.created || field.not_blank || field.blank_as_null)) throw new Error(`${name}'s ${key} is changed: true, so it must be text, and not created, not_blank or blank_as_null: true.`);
    if (field.changed && (options.add_with as readonly string[]).includes(key)) throw new Error(`add_${name} sets ${key} itself, so it cannot take it`);
    if (field.parsed && field.type !== "boolean" && field.type !== "json") throw new Error(`${name}'s ${key} is parsed: true, so it must be a boolean or json.`);
    if (field.blank_as_null && ((field.type !== "text" && field.type !== "markdown") || !field.nullable || field.not_blank)) throw new Error(`${name}'s ${key} is blank_as_null: true, so it must be nullable text or markdown, and not not_blank: true.`);
    if (field.check && !(field.type === "json" && field.parsed)) throw new Error(`${name}'s ${key} has a check, so it must be json with parsed: true.`);
    if (field.check && field.default !== undefined && !fits(field, fallback_of(field))) throw new Error(`${name}'s ${key} has the default ${shown_value(fallback_of(field))}, which its check turns down.`);
    if (field.check && !field.nullable && !fits(field, fallback_of(field))) throw new Error(`${name}'s ${key} cannot be null and its check turns down [], which it starts as: make it nullable or give it a default that fits.`);
  }
  const created_keys = keys.filter((key) => fields[key]!.created);
  const changed_keys = keys.filter((key) => fields[key]!.changed);
  const stamps = (now: string): [string, SqlValue][] => changed_keys.map((key) => [column_of(key), now]);
  const parsed_keys = keys.filter((key) => fields[key]!.parsed);

  function refuse_blank(key: string, stored: SqlValue): void {
    if (fields[key]!.not_blank && stored === "") throw new Error(`${label_of(key)} cannot be empty`);
  }

  // A choice takes one of its options alone, and null where it may be null.
  function refuse_unlisted(key: string, value: unknown): void {
    const field = fields[key]!;
    if (field.type !== "choice" || (value === null && field.nullable) || field.options?.includes(value as string)) return;
    throw new Error(`${label_of(key)} must be one of ${(field.options ?? []).join(", ")}, not ${shown_value(value)}`);
  }

  function refuse_unfit(key: string, value: unknown): void {
    const field = fields[key]!;
    if (!field.check || value === undefined || (value === null && field.nullable) || fits(field, value)) return;
    throw new Error(`Not a ${label_of(key).toLowerCase()}: ${shown_value(value)}`);
  }

  function shown(row: Row): Row {
    const values = row as Record<string, unknown>;
    for (const key of parsed_keys) values[key] = real_value(fields[key]!, values[key]);
    return row;
  }

  // The value list_ filters a field by, as it is stored.
  function stored_filter(key: string, value: unknown): SqlValue {
    const field = fields[key];
    if (!field?.parsed || value === null) return value as SqlValue;
    return field.type === "boolean" ? (value ? 1 : 0) : JSON.stringify(value);
  }

  // ── Order and tree ──

  const position_key = order_field({ fields, order: options.order });
  const position_column = position_key === undefined ? "" : column_of(position_key);
  const tree_keys = keys.filter((key) => fields[key]!.tree);
  for (const key of tree_keys) {
    const field = fields[key]!;
    if (field.type !== "link" || field.to !== table || !field.nullable) throw new Error(`${name}'s ${key} is tree: true, so it must be a nullable link to ${table}.`);
  }
  if (tree_keys.length > 1) throw new Error(`${name} has more than one tree: true link: ${tree_keys.join(", ")}.`);
  const tree_key = tree_keys[0];
  const scope_keys = scope_links(fields, tree_key);
  const scope_filter = scope_keys.length === 0 ? "" : ` WHERE ${scope_keys.map((key) => `${column_of(key)} IS ?`).join(" AND ")}`;
  const scope_of = (row: Row): SqlValue[] => scope_keys.map((key) => (row as Record<string, SqlValue>)[key] ?? null);
  const shared_keys = scope_keys.filter((key) => key !== tree_key);
  const shared_labels = shared_keys.map((key) => label_of(key).toLowerCase()).join(" and ");

  // The ids sharing a scope in their order: by place, then by id where two devices gave two records the same place.
  function placed_ids(database: SqlDatabase, scope: readonly SqlValue[]): string[] {
    return database.prepare(`SELECT id FROM ${table}${scope_filter} ORDER BY ${position_column}, id`).all(...scope).map((row) => (row as { id: string }).id);
  }

  // Places counted from 0 with no gaps; a record already at its place is not written, so sync carries only what moved.
  function renumber(database: SqlDatabase, ids: readonly string[]): void {
    const place = database.prepare(`UPDATE ${table} SET ${position_column} = ? WHERE id = ? AND ${position_column} IS NOT ?`);
    ids.forEach((id, index) => place.run(index, id, index));
  }

  function last_place(database: SqlDatabase, scope: readonly SqlValue[]): number {
    const { last } = database.prepare(`SELECT MAX(${position_column}) AS last FROM ${table}${scope_filter}`).get(...scope) as { last: number | null };
    return last === null ? 0 : last + 1;
  }

  function refuse_cycle(database: SqlDatabase, id: string, under: SqlValue): void {
    const above = database.prepare(`SELECT ${column_of(tree_key!)} AS under FROM ${table} WHERE id = ?`);
    const seen = new Set<string>();
    for (let at = under; typeof at === "string" && !seen.has(at); at = (above.get(at) as { under: string | null } | undefined)?.under ?? null) {
      if (at === id) throw new Error(`${/^[aeiou]/i.test(label) ? "An" : "A"} ${label.toLowerCase()} cannot go under itself or one under it`);
      seen.add(at);
    }
  }

  // Whether the record to go under has the scope's other links, so a tree never spans two scopes.
  function shares_scope(database: SqlDatabase, under: SqlValue, scope: readonly SqlValue[]): boolean {
    const above = typeof under === "string" && shared_keys.length > 0 ? find(database, under) : null;
    if (!above) return true;
    const theirs = scope_of(above);
    return scope_keys.every((key, index) => key === tree_key || theirs[index] === scope[index]);
  }

  function refuse_other_scope(database: SqlDatabase, under: SqlValue, scope: readonly SqlValue[]): void {
    if (!shares_scope(database, under, scope)) throw new Error(`${/^[aeiou]/i.test(label) ? "An" : "A"} ${label.toLowerCase()} can only go under one with the same ${shared_labels}`);
  }

  // The records under a record, at every depth, take the values it has for the scope's other links.
  const under_column = tree_key === undefined ? "" : column_of(tree_key);
  const below = `WITH RECURSIVE below(id) AS (SELECT id FROM ${table} WHERE ${under_column} = ? UNION SELECT ${table}.id FROM ${table} JOIN below ON ${table}.${under_column} = below.id)`;
  function carry_below(database: SqlDatabase, id: string, carried: readonly [string, SqlValue][]): void {
    database.prepare(`${below} UPDATE ${table} SET ${carried.map(([column]) => `${column} = ?`).join(", ")} WHERE id IN (SELECT id FROM below)`).run(id, ...carried.map(([, value]) => value));
  }

  // Several writes as one, inside a transaction of the caller's or alone.
  function as_one(database: SqlDatabase, work: () => void): void {
    database.exec("SAVEPOINT entity_places");
    try {
      work();
    } catch (error) {
      database.exec("ROLLBACK TO entity_places; RELEASE entity_places");
      throw error;
    }
    database.exec("RELEASE entity_places");
  }

  const list = (database: SqlDatabase, where: Partial<Record<keyof Fields & string, SqlValue>> = {}): Row[] => {
    const named = Object.entries(where).filter(([each]) => each in fields || (each === "id" && !keyed));
    const filter = named.length === 0 ? "" : ` WHERE ${named.map(([each]) => `${each in fields ? column_of(each) : "id"} IS ?`).join(" AND ")}`;
    const order = position_key === undefined ? options.order : `${position_column}, id`;
    return database.prepare(`SELECT ${select} FROM ${table}${filter} ORDER BY ${order}`).all(...named.map(([key, value]) => stored_filter(key, value))).map((row) => shown({ ...(row as object) } as Row));
  };

  function existing(database: SqlDatabase, ...at: SqlValue[]): Row {
    const row = find(database, ...at);
    if (!row) throw new Error(`No ${label.toLowerCase()} ${shown_key(at)}`);
    return row;
  }

  const get = (database: SqlDatabase, ...args: unknown[]): Row => shown(existing(database, ...key_of(args)));

  // The fields add_ takes must each be a value the field takes; the rest start as their columns' defaults.
  const add = (database: SqlDatabase, ...taken: readonly SqlValue[]): string => {
    const values = keyed ? taken.slice(key.length) : options.given_id ? taken.slice(1) : taken;
    const id = keyed ? undefined : options.given_id ? taken[0] : crypto.randomUUID();
    const columns: string[] = [];
    const stored: SqlValue[] = [];
    const given = new Map<string, SqlValue>();
    const take = (each: string, taken_value: SqlValue | undefined): void => {
      refuse_unlisted(each, taken_value);
      refuse_unfit(each, taken_value);
      const value = accepted(database, fields[each]!, taken_value);
      if (value === undefined) throw new Error(fields[each]!.type === "date" ? `Not a day: ${String(taken_value)}` : `Not a ${label_of(each).toLowerCase()}: ${String(taken_value)}`);
      refuse_blank(each, value);
      check_link(database, each, value);
      columns.push(column_of(each));
      stored.push(value);
      given.set(each, value);
    };
    if (keyed) {
      key.forEach((each, index) => {
        const value = taken[index];
        if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) throw new Error(`${label} needs its ${label_of(each).toLowerCase()}`);
        // Sync names a record by its key values joined with /, so one holding a / could pass for another record.
        if (key.length > 1 && typeof value === "string" && value.includes("/")) throw new Error(`${label_of(each)} cannot contain /, which separates the values of ${a_label}'s key`);
        take(each, value);
      });
      if (find(database, ...stored)) throw new Error(`There is already ${a_label} ${shown_key(stored)}`);
    } else {
      if (typeof id !== "string" || id.trim() === "") throw new Error(`${label} needs an id`);
      if (options.given_id && find(database, id)) throw new Error(`There is already ${a_label} ${id}`);
      columns.push("id");
      stored.push(id);
    }
    options.add_with.forEach((each, index) => take(each, values[index]));
    const now = new Date().toISOString();
    for (const key of [...created_keys, ...changed_keys]) {
      columns.push(column_of(key));
      stored.push(now);
    }
    const scope = scope_keys.map((key) => (given.has(key) ? given.get(key)! : fields[key]!.nullable ? null : column_default(fields[key]!)));
    if (tree_key !== undefined) refuse_other_scope(database, given.get(tree_key) ?? null, scope);
    if (position_key !== undefined) {
      columns.push(position_column);
      stored.push(last_place(database, scope));
    }
    database.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...stored);
    return id as string;
  };

  // Only the fields given change, so two devices changing different fields of one record both keep theirs.
  const update = (database: SqlDatabase, ...args: unknown[]): void => {
    const at = key_of(args);
    const id = at[0] as string;
    const changes = args[key_columns.length] as Partial<Record<keyof Fields & string, unknown>>;
    const columns: [string, SqlValue][] = [];
    const before = options.must_exist ? existing(database, ...at) : tree_key === undefined && position_key === undefined ? null : find(database, ...at);
    const scope = before ? scope_of(before) : [];
    for (const [key, value] of Object.entries(changes)) {
      const field = fields[key];
      if (!field || value === undefined) continue;
      if (!is_changed(field) || key_fields.has(key)) throw new Error(`${label_of(key)} is not changed this way`);
      refuse_unlisted(key, value);
      refuse_unfit(key, value);
      const stored = accepted(database, field, value);
      if (stored === undefined) continue;
      refuse_blank(key, stored);
      check_link(database, key, stored);
      if (before && key === tree_key) refuse_cycle(database, id, stored);
      if (before && scope_keys.includes(key)) scope[scope_keys.indexOf(key)] = stored;
      columns.push([column_of(key), stored]);
    }
    if (columns.length === 0) return;
    const stamped = stamps(new Date().toISOString());
    columns.push(...stamped);
    const write = (): void => void database.prepare(`UPDATE ${table} SET ${columns.map(([column]) => `${column} = ?`).join(", ")} WHERE ${by_key}`).run(...columns.map(([, value]) => value), ...at);
    const left = before ? scope_of(before) : [];
    if (!scope.some((value, index) => value !== left[index])) return write();
    const carried = shared_keys.filter((key) => scope[scope_keys.indexOf(key)] !== left[scope_keys.indexOf(key)]).map((key): [string, SqlValue] => [column_of(key), scope[scope_keys.indexOf(key)]!]);
    if (tree_key !== undefined) {
      // A record given another scope leaves the one it was under, unless the same call puts it under one of that scope.
      const at = scope_keys.indexOf(tree_key);
      if (columns.some(([column]) => column === column_of(tree_key))) refuse_other_scope(database, scope[at]!, scope);
      else if (!shares_scope(database, scope[at]!, scope)) {
        scope[at] = null;
        columns.push([column_of(tree_key), null]);
      }
    }
    // A record whose scope changes goes last in the one it joins, those under it come along, and those it leaves close the gap.
    as_one(database, () => {
      if (position_key !== undefined) columns.push([position_column, last_place(database, scope)]);
      write();
      if (tree_key !== undefined && carried.length > 0) carry_below(database, id, [...carried, ...stamped]);
      if (position_key !== undefined) renumber(database, placed_ids(database, left));
    });
  };

  const remove = (database: SqlDatabase, ...args: unknown[]): void => {
    const at = key_of(args);
    const id = at[0] as string;
    if (options.must_exist) existing(database, ...at);
    const erase = database.prepare(`DELETE FROM ${table} WHERE ${by_key}`);
    if (tree_key === undefined) return void erase.run(...at);
    if (!find(database, id)) return;
    // A tree's record goes with those under it, the deepest first, each by the same delete, so history and sync see every one.
    as_one(database, () => {
      const under = database.prepare(`${below} SELECT id FROM below`).all(id) as { id: string }[];
      for (const each of under.reverse()) erase.run(each.id);
      erase.run(id);
    });
  };

  // The record takes the place given among the others of its scope, after going under another record when one is given.
  const move = (database: SqlDatabase, id: string, position?: number | null, under?: string | null): void => {
    const from = scope_of(existing(database, id));
    if (position !== undefined && position !== null && !(Number.isInteger(position) && position >= 0)) throw new Error(`Not a place: ${String(position)}`);
    const to = [...from];
    if (tree_key !== undefined && under !== undefined) {
      const stored = accepted(database, fields[tree_key]!, under);
      if (stored === undefined) throw new Error(`Not a ${label_of(tree_key).toLowerCase()}: ${String(under)}`);
      check_link(database, tree_key, stored);
      refuse_cycle(database, id, stored);
      refuse_other_scope(database, stored, from);
      to[scope_keys.indexOf(tree_key)] = stored;
    }
    const goes_under = to.some((value, index) => value !== from[index]);
    as_one(database, () => {
      const others = placed_ids(database, to).filter((each) => each !== id);
      const place = Math.min(position ?? others.length, others.length);
      if (goes_under) database.prepare(`UPDATE ${table} SET ${column_of(tree_key!)} = ? WHERE id = ?`).run(to[scope_keys.indexOf(tree_key!)]!, id);
      renumber(database, [...others.slice(0, place), id, ...others.slice(place)]);
      if (goes_under) renumber(database, placed_ids(database, from));
    });
  };

  const has_update = !keyed || key.length < keys.length;
  const by_call = { list, get, add, ...(has_update ? { update } : {}), remove, ...(position_key === undefined ? {} : { move }) };
  const call_names: Record<Exclude<EntityCall, "move">, string> & { move?: string } = {
    list: `list_${plural}`,
    get: `get_${name}`,
    add: `add_${name}`,
    update: `update_${name}`,
    remove: `remove_${name}`,
    ...(position_key === undefined ? {} : { move: `move_${name}` }),
  };

  // ── API ──

  const id_param = { name: "id", schema: { type: "string", description: `The ${label.toLowerCase()}'s id.` } };
  const key_params = keyed ? key.map((each) => ({ name: each, schema: { ...field_schema(fields[each]!), ...(fields[each]!.type === "text" || fields[each]!.type === "link" ? { minLength: 1 } : {}) } })) : [id_param];
  const writable = keys.filter((each) => is_changed(fields[each]!) && !key_fields.has(each));
  const lower = label.toLowerCase();
  const labels_of = (chosen: readonly string[]): string => chosen.map((key) => label_of(key).toLowerCase()).join(" and ");
  const blank_note = (taken: readonly string[]): string => {
    const cleaned = taken.filter((key) => fields[key]!.not_blank);
    const emptied = taken.filter((key) => fields[key]!.blank_as_null);
    return (cleaned.length === 0 ? "" : ` The spaces around its ${labels_of(cleaned)} are dropped, and the call is refused when nothing is left.`) + (emptied.length === 0 ? "" : ` The spaces around its ${labels_of(emptied)} are dropped, and it is null when nothing is left.`);
  };
  const unfit_note = (taken: readonly string[]): string => {
    const checked = taken.filter((key) => fields[key]!.check);
    return checked.length === 0 ? "" : ` The call is refused when its ${labels_of(checked)} has not the shape the field holds.`;
  };
  const created_note = created_keys.length === 0 ? "" : ` Its ${labels_of(created_keys)} is set to the time it is added, as ISO 8601 text such as 2027-01-01T12:00:00.000Z, and never changes.`;
  const changed_note = changed_keys.length === 0 ? "" : ` Its ${labels_of(changed_keys)} is set to the time of the call, as ISO 8601 text such as 2027-01-01T12:00:00.000Z.`;
  const listed_keys = (taken: readonly string[]): boolean => taken.some((key) => fields[key]!.type === "choice");
  const given_note = options.given_id ? ` Its id is the one given, which is refused when it is blank or ${a_label} has it already.` : "";
  const given_param = options.given_id ? [{ name: "id", schema: { type: "string", minLength: 1, description: `The id the ${lower} is given, one no ${lower} has.` } }] : [];
  const key_note = ` Its ${labels_of(key)} ${key.length === 1 ? "is" : "together are"} its key, which is refused when blank or when ${a_label} has it already.${key.length > 1 ? " A text value of the key that contains / is refused." : ""}`;
  const missing_note = !options.must_exist ? "" : keyed ? ` The call is refused with "No ${lower} <${key.join("/")}>" when there is no such ${lower}.` : ` The call is refused with "No ${lower} <id>" when no ${lower} has that id.`;
  const parsed_note = (whose: string): string =>
    (["boolean", "json"] as const)
      .map((type) => [type, parsed_keys.filter((key) => fields[key]!.type === type)] as const)
      .filter(([, chosen]) => chosen.length > 0)
      .map(([type, chosen]) => ` ${whose} ${chosen.join(" and ")} ${chosen.length === 1 ? "is" : "are"} ${type === "boolean" ? "true or false, not 1 or 0" : "the JSON value itself, such as a list or an object, not text holding it"}.`)
      .join("");
  const among = scope_keys.length === 0 ? `all the ${plural.replaceAll("_", " ")}` : `the ${plural.replaceAll("_", " ")} with the same ${scope_keys.map((key) => label_of(key).toLowerCase()).join(" and ")}`;
  const same_scope = shared_keys.length === 0 ? "" : `, and the one it goes under must have the same ${shared_labels}`;
  const carries = tree_key === undefined || shared_keys.length === 0 ? "" : ` Its ${tree_key} must name ${a_label} with the same ${shared_labels}. Another ${shared_labels} takes the ${plural.replaceAll("_", " ")} under it along, and takes it out from under one that stays behind.`;
  const move_spec: MethodSpec = {
    description:
      `Moves ${a_label} to another place among ${among}, the order ${call_names.list} gives them in. Places count from 0: the others close the gap it leaves and make room where it lands, so they stay numbered with no gaps.` +
      (tree_key === undefined ? "" : ` Give ${tree_key} to put it under another ${lower} first, or null for the top level; it cannot go under itself or one under it${same_scope}.`),
    params: [
      id_param,
      { name: "position", optional: true, schema: { type: ["integer", "null"], minimum: 0, description: "Its new place, 0 for the first. Left out, null or past the end, it goes last." } },
      ...(tree_key === undefined ? [] : [{ name: tree_key, optional: true, schema: { type: ["string", "null"], description: `The id of the ${lower} to put it under, or null for the top level. Left out, it stays under the one it is under.` } }]),
    ],
  };
  const specs: Record<Exclude<EntityCall, "move">, MethodSpec> & { move?: MethodSpec } = {
    list: {
      description: `Lists the ${plural.replaceAll("_", " ")}, those whose fields equal the values given.${parsed_note(`Each ${lower}'s`)}`,
      params: [{ name: "where", optional: true, schema: { type: "object", description: "Fields and the value each must have.", properties: Object.fromEntries(keys.map((key) => [key, field_schema(fields[key]!)])) } }],
    },
    get: { description: `Gives one ${label.toLowerCase()}.${parsed_note("Its")}`, params: key_params },
    add: {
      description: `Adds ${a_label}${has_update ? `; set its other fields with ${call_names.update}` : ""}.${keyed ? key_note : " Gives back its id."}${given_note}${position_key === undefined ? "" : ` It goes last among ${among}.`}${blank_note(options.add_with)}${unfit_note(options.add_with)}${created_note}${changed_note}`,
      params: [...(keyed ? key_params : given_param), ...options.add_with.map((key) => ({ name: key, schema: field_schema(fields[key]!) }))],
    },
    update: {
      description: `Changes ${a_label}'s ${writable.map((key) => label_of(key).toLowerCase()).join(", ")}.${carries}${blank_note(writable)}${unfit_note(writable)}${changed_keys.length === 0 ? "" : `${changed_note.slice(0, -1)}, unless it changes nothing.`}${missing_note}`,
      params: [...key_params, { name: "changes", schema: { type: "object", description: `Only the fields given change; a value the field does not take is ignored${writable.some((key) => fields[key]!.check) ? ", except one that has not the shape its field holds, which refuses the call" : ""}${listed_keys(writable) ? ", except one that is not among a choice's options, which refuses the call" : ""}.`, properties: Object.fromEntries(writable.map((key) => [key, field_schema(fields[key]!)])) } }],
    },
    remove: { description: `Deletes ${a_label}${tree_key === undefined ? "" : `, and every ${lower} under it`}.${missing_note}`, params: key_params, destructive: true },
    ...(position_key === undefined ? {} : { move: move_spec }),
  };

  const methods: Record<string, Method> = {};
  const api: Record<string, MethodSpec> = {};
  const offered: readonly EntityCall[] = options.calls ?? (Object.keys(by_call) as EntityCall[]);
  const unfilled = Object.keys(fields).filter((key) => fields[key]!.required && key !== position_key && !key_fields.has(key) && !fields[key]!.created && !fields[key]!.changed && !(options.add_with as readonly string[]).includes(key));
  const left_blank = keys.filter((key) => fields[key]!.not_blank && !key_fields.has(key) && !fields[key]!.nullable && !(options.add_with as readonly string[]).includes(key) && column_default(fields[key]!) === "");
  if (offered.includes("add") && left_blank.length > 0) throw new Error(`add_${name} must take ${left_blank.join(", ")}, which is not_blank: true and would be added empty`);
  if (offered.includes("add") && unfilled.length > 0) throw new Error(`add_${name} must take ${unfilled.join(", ")}, which every ${label.toLowerCase()} needs`);
  if (position_key !== undefined && (options.add_with as readonly string[]).includes(position_key)) throw new Error(`add_${name} puts ${a_label} last itself, so it cannot take ${position_key}`);
  const named: readonly EntityCall[] = [...offered, ...Object.values(options.aliases ?? {})];
  if (!has_update && named.includes("update")) throw new Error(`${name} has no update_${name}: every one of its fields is part of its key`);
  if (position_key === undefined && named.includes("move")) throw new Error(`${name} has no move_${name}: its order names no field that holds each ${lower}'s place, a number with writable: false`);
  for (const call of offered) {
    methods[call_names[call]!] = by_call[call as "list"] as Method;
    api[call_names[call]!] = specs[call]!;
  }
  for (const [alias, call] of Object.entries(options.aliases ?? {})) {
    methods[alias] = by_call[call as "list"] as Method;
    api[alias] = { ...specs[call]!, description: `${specs[call]!.description} The older name of ${call_names[call]!}.` };
  }

  // ── Sync and history ──

  if (options.device_column !== undefined && !Object.hasOwn(fields, options.device_column)) throw new Error(`${name}'s device_column ${options.device_column} is not one of its fields.`);
  const synced_table: SyncedTable = { name: table, key_columns, ...(options.device_column === undefined ? {} : { device_column: column_of(options.device_column) }) };

  const history = options.history
    ? create_history<Row>({
        name,
        item_table: table,
        watches: [{ table, item_columns: ["id"] }],
        read: find,
        // A version saved before a field was added leaves that field out, so it takes the column's default.
        apply: (database, _id, row) => {
          const saved = row as Record<string, unknown>;
          const present = ["id", ...keys].filter((key) => key in saved);
          const columns = present.map((key) => (key === "id" ? "id" : column_of(key)));
          database.prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...present.map((key) => (saved[key] ?? null) as SqlValue));
        },
      })
    : null;

  return {
    name,
    plural,
    label,
    plural_label: options.plural_label ?? plural_of(label),
    table,
    fields,
    keys,
    label_of,
    create_sql,
    schema_problems,
    call_names,
    methods: methods as unknown as EntityMethods<Name, Plural, Fields, AddWith, Aliases, Only, Order, GivenId, KeyFields>,
    api: api as Record<keyof EntityMethods<Name, Plural, Fields, AddWith, Aliases, Only, Order, GivenId, KeyFields> & string, MethodSpec>,
    ...(options.given_id ? { given_id: true } : {}),
    ...((keyed ? { key: options.key } : {}) as { key?: KeyFields }),
    synced_table,
    history,
    // The record's name on screen, from its title field.
    title_of: (row: Row): string => {
      const title = keys.find((key) => fields[key]!.title);
      return (title && String(row[title] ?? "")) || label;
    },
  };
}

// oxlint-disable-next-line typescript/no-explicit-any -- any entity, whatever its fields
export type Entity = ReturnType<typeof define_entity<string, string, Record<string, EntityField>, readonly any[], Record<string, EntityCall>>>;

// ── Migrations ───────────────────────────────────────────────────────────────

type Migrated = Pick<Entity, "table" | "fields"> & { key?: readonly string[] };

// The migration step from one version of an entity to the next, written at development time and committed like a
// hand-written one. Only new fields are written here; a removed, renamed or retyped field or another key needs a written step.
export function entity_migration(before: Migrated, after: Migrated): string {
  if (before.table !== after.table) throw new Error(`${before.table} became ${after.table}: write that migration by hand`);
  if ((before.key ?? []).join() !== (after.key ?? []).join()) throw new Error(`${after.table}'s key changed: write that migration by hand`);
  const column = (field: EntityField, key: string) => field.column ?? key;
  const steps: string[] = [];
  for (const [key, field] of Object.entries(before.fields)) {
    const now = after.fields[key];
    if (!now) throw new Error(`${key} was removed: write that migration by hand`);
    if (column(now, key) !== column(field, key) || column_sql(now) !== column_sql(field)) throw new Error(`${key} changed its column: write that migration by hand`);
  }
  for (const [key, field] of Object.entries(after.fields)) {
    if (key in before.fields) continue;
    if (column_sql(field).endsWith(" NOT NULL")) throw new Error(`${key} needs a value for the records already there: make it nullable or write that migration by hand`);
    steps.push(`ALTER TABLE ${after.table} ADD COLUMN ${column(field, key)} ${column_sql(field)};`);
  }
  return steps.join("\n");
}
