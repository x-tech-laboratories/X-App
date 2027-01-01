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

// A field's value as stored, or undefined when the value is not one the field takes, so the change is left out.
function accepted(database: SqlDatabase, field: EntityField, value: unknown): SqlValue | undefined {
  if (value === null && field.nullable) return null;
  switch (field.type) {
    case "text":
    case "markdown":
      return typeof value === "string" ? value : undefined;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? value : undefined;
    case "integer":
      return typeof value === "number" && Number.isInteger(value) ? value : undefined;
    case "json":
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
  return {
    type: field.nullable ? [type, "null"] : type,
    description: field.hint,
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

export type EntityCall = "list" | "get" | "add" | "update" | "remove";

// A name's plural by the usual English endings: Exercise, Exercises; Category, Categories; Box, Boxes.
export function plural_of(label: string): string {
  if (/[^aeiou]y$/i.test(label)) return `${label.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(label)) return `${label}es`;
  return `${label}s`;
}

export interface EntityOptions<Name extends string, Plural extends string, Fields extends Record<string, EntityField>, AddWith extends readonly (keyof Fields & string)[], Aliases extends Record<string, EntityCall>, Only extends EntityCall = EntityCall> {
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
  // How list_ orders the records, as SQL.
  order: string;
  // Keeps every version of each record, as <name>_versions.
  history?: boolean;
  // The field holding the id of the device a record is about, so that device may see and write it through its own scope.
  device_column?: keyof Fields & string;
  // Older names of the calls, kept working for programs that use them, such as { delete_budget_transaction: "remove" }.
  aliases?: Aliases;
  // The generated calls the app offers, all unless set, such as only get and remove where a command of the app's own
  // adds and changes records under rules of its own.
  calls?: readonly Only[];
}

type ValueOf<Field extends EntityField> = Field["type"] extends "number" | "integer" | "money" | "boolean" ? number : Field["nullable"] extends true ? string | null : string;

export type EntityRecord<Fields extends Record<string, EntityField>> = { id: string } & { [Key in keyof Fields]: ValueOf<Fields[Key]> };

// What update_ takes: the fields it may change, any of them.
export type EntityChanges<Fields extends Record<string, EntityField>> = { [Key in keyof Fields as Fields[Key]["writable"] extends false ? never : Key]?: ValueOf<Fields[Key]> | (Fields[Key]["type"] extends "boolean" ? boolean : never) };

type Calls<Fields extends Record<string, EntityField>, AddWith extends readonly (keyof Fields & string)[]> = {
  list: (database: SqlDatabase, where?: Partial<EntityRecord<Fields>>) => EntityRecord<Fields>[];
  get: (database: SqlDatabase, id: string) => EntityRecord<Fields>;
  add: (database: SqlDatabase, ...values: { [Index in keyof AddWith]: ValueOf<Fields[AddWith[Index]]> }) => string;
  update: (database: SqlDatabase, id: string, changes: EntityChanges<Fields>) => void;
  remove: (database: SqlDatabase, id: string) => void;
};

type Offered<Call extends EntityCall, Only extends EntityCall, Key extends string> = Call extends Only ? Key : never;

export type EntityMethods<Name extends string, Plural extends string, Fields extends Record<string, EntityField>, AddWith extends readonly (keyof Fields & string)[], Aliases extends Record<string, EntityCall>, Only extends EntityCall = EntityCall> = {
  [Key in Offered<"list", Only, `list_${Plural}`>]: Calls<Fields, AddWith>["list"];
} & { [Key in Offered<"get", Only, `get_${Name}`>]: Calls<Fields, AddWith>["get"] } & { [Key in Offered<"add", Only, `add_${Name}`>]: Calls<Fields, AddWith>["add"] } & {
  [Key in Offered<"update", Only, `update_${Name}`>]: Calls<Fields, AddWith>["update"];
} & { [Key in Offered<"remove", Only, `remove_${Name}`>]: Calls<Fields, AddWith>["remove"] } & { [Alias in keyof Aliases]: Calls<Fields, AddWith>[Aliases[Alias]] };

type Method = (database: SqlDatabase, ...args: never[]) => unknown;

export function define_entity<
  const Name extends string,
  const Plural extends string,
  const Fields extends Record<string, EntityField>,
  const AddWith extends readonly (keyof Fields & string)[],
  const Aliases extends Record<string, EntityCall> = Record<never, EntityCall>,
  const Only extends EntityCall = EntityCall,
>(options: EntityOptions<Name, Plural, Fields, AddWith, Aliases, Only>) {
  type Row = EntityRecord<Fields>;
  const { name, plural, label, table, fields } = options;
  const keys = Object.keys(fields) as (keyof Fields & string)[];
  const column_of = (key: string): string => fields[key]!.column ?? key;
  const select = ["id", ...keys.map((key) => (column_of(key) === key ? key : `${column_of(key)} AS ${key}`))].join(", ");
  const label_of = (key: string): string => fields[key]!.label ?? sentence_case(key);

  // ── Schema ──

  const reference = (field: EntityField) => (field.type === "link" && field.on_delete === "cascade" && field.to ? ` REFERENCES ${field.to}(id) ON DELETE CASCADE` : "");
  const create_sql = `CREATE TABLE ${table} (\n  id TEXT PRIMARY KEY,\n${keys.map((key) => `  ${column_of(key)} ${column_sql(fields[key]!)}${reference(fields[key]!)}`).join(",\n")}\n)`;

  // What differs between the live table and the definition; none means the entity adopts the table as it is.
  function schema_problems(database: SqlDatabase): string[] {
    const live = new Map(
      database.prepare(`PRAGMA table_info(${table})`).all().map((row) => {
        const column = row as { name: string; type: string; notnull: number; dflt_value: string | null };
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
      const sql = `${column.type}${column.notnull ? " NOT NULL" : ""}${column.dflt_value === null ? "" : ` DEFAULT ${column.dflt_value}`}`;
      if (sql.toUpperCase() !== column_sql(fields[key]!).toUpperCase()) problems.push(`${table}.${column.name} is ${sql}, not ${column_sql(fields[key]!)}`);
    }
    return problems;
  }

  // ── Calls ──

  function find(database: SqlDatabase, id: string): Row | null {
    const row = database.prepare(`SELECT ${select} FROM ${table} WHERE id = ?`).get(id);
    return row ? ({ ...(row as object) } as Row) : null;
  }

  function check_link(database: SqlDatabase, key: string, value: SqlValue): void {
    const field = fields[key]!;
    if (!field.must_exist || value === null) return;
    if (!database.prepare(`SELECT 1 FROM ${field.to} WHERE id = ?`).get(value)) throw new Error(`No ${label_of(key).replace(/ id$/i, "").toLowerCase()} ${String(value)}`);
  }

  const list = (database: SqlDatabase, where: Partial<Record<keyof Fields & string, SqlValue>> = {}): Row[] => {
    const named = Object.entries(where).filter(([key]) => key in fields);
    const filter = named.length === 0 ? "" : ` WHERE ${named.map(([key]) => `${column_of(key)} IS ?`).join(" AND ")}`;
    return database.prepare(`SELECT ${select} FROM ${table}${filter} ORDER BY ${options.order}`).all(...named.map(([, value]) => value as SqlValue)).map((row) => ({ ...(row as object) }) as Row);
  };

  const get = (database: SqlDatabase, id: string): Row => {
    const row = find(database, id);
    if (!row) throw new Error(`No ${label.toLowerCase()} ${id}`);
    return row;
  };

  // The fields add_ takes must each be a value the field takes; the rest start as their columns' defaults.
  const add = (database: SqlDatabase, ...values: readonly SqlValue[]): string => {
    const id = crypto.randomUUID();
    const columns = ["id"];
    const stored: SqlValue[] = [id];
    options.add_with.forEach((key, index) => {
      const value = accepted(database, fields[key]!, values[index]);
      if (value === undefined) throw new Error(fields[key]!.type === "date" ? `Not a day: ${String(values[index])}` : `Not a ${label_of(key).toLowerCase()}: ${String(values[index])}`);
      check_link(database, key, value);
      columns.push(column_of(key));
      stored.push(value);
    });
    database.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...stored);
    return id;
  };

  // Only the fields given change, so two devices changing different fields of one record both keep theirs.
  const update = (database: SqlDatabase, id: string, changes: Partial<Record<keyof Fields & string, unknown>>): void => {
    const columns: [string, SqlValue][] = [];
    for (const [key, value] of Object.entries(changes)) {
      const field = fields[key];
      if (!field || value === undefined) continue;
      if (field.writable === false) throw new Error(`${label_of(key)} is not changed this way`);
      const stored = accepted(database, field, value);
      if (stored === undefined) continue;
      check_link(database, key, stored);
      columns.push([column_of(key), stored]);
    }
    if (columns.length === 0) return;
    database.prepare(`UPDATE ${table} SET ${columns.map(([column]) => `${column} = ?`).join(", ")} WHERE id = ?`).run(...columns.map(([, value]) => value), id);
  };

  const remove = (database: SqlDatabase, id: string): void => {
    database.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  };

  const by_call = { list, get, add, update, remove };
  const call_names: Record<EntityCall, string> = { list: `list_${plural}`, get: `get_${name}`, add: `add_${name}`, update: `update_${name}`, remove: `remove_${name}` };

  // ── API ──

  const a_label = `${/^[aeiou]/i.test(label) ? "an" : "a"} ${label.toLowerCase()}`;
  const id_param = { name: "id", schema: { type: "string", description: `The ${label.toLowerCase()}'s id.` } };
  const writable = keys.filter((key) => fields[key]!.writable !== false);
  const specs: Record<EntityCall, MethodSpec> = {
    list: {
      description: `Lists the ${plural.replaceAll("_", " ")}, those whose fields equal the values given.`,
      params: [{ name: "where", optional: true, schema: { type: "object", description: "Fields and the value each must have.", properties: Object.fromEntries(keys.map((key) => [key, field_schema(fields[key]!)])) } }],
    },
    get: { description: `Gives one ${label.toLowerCase()}.`, params: [id_param] },
    add: {
      description: `Adds ${a_label}; set its other fields with ${call_names.update}. Gives back its id.`,
      params: options.add_with.map((key) => ({ name: key, schema: field_schema(fields[key]!) })),
    },
    update: {
      description: `Changes ${a_label}'s ${writable.map((key) => label_of(key).toLowerCase()).join(", ")}.`,
      params: [id_param, { name: "changes", schema: { type: "object", description: "Only the fields given change; a value the field does not take is ignored.", properties: Object.fromEntries(writable.map((key) => [key, field_schema(fields[key]!)])) } }],
    },
    remove: { description: `Deletes ${a_label}.`, params: [id_param], destructive: true },
  };

  const methods: Record<string, Method> = {};
  const api: Record<string, MethodSpec> = {};
  const offered: readonly EntityCall[] = options.calls ?? (Object.keys(by_call) as EntityCall[]);
  const unfilled = Object.keys(fields).filter((key) => fields[key]!.required && !(options.add_with as readonly string[]).includes(key));
  if (offered.includes("add") && unfilled.length > 0) throw new Error(`add_${name} must take ${unfilled.join(", ")}, which every ${label.toLowerCase()} needs`);
  for (const call of offered) {
    methods[call_names[call]] = by_call[call] as Method;
    api[call_names[call]] = specs[call];
  }
  for (const [alias, call] of Object.entries(options.aliases ?? {})) {
    methods[alias] = by_call[call] as Method;
    api[alias] = { ...specs[call], description: `${specs[call].description} The older name of ${call_names[call]}.` };
  }

  // ── Sync and history ──

  if (options.device_column !== undefined && !Object.hasOwn(fields, options.device_column)) throw new Error(`${name}'s device_column ${options.device_column} is not one of its fields.`);
  const synced_table: SyncedTable = { name: table, key_columns: ["id"], ...(options.device_column === undefined ? {} : { device_column: column_of(options.device_column) }) };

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
    methods: methods as unknown as EntityMethods<Name, Plural, Fields, AddWith, Aliases, Only>,
    api: api as Record<keyof EntityMethods<Name, Plural, Fields, AddWith, Aliases, Only> & string, MethodSpec>,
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

// The migration step from one version of an entity to the next, written at development time and committed like a
// hand-written one. Only new fields are written here; a removed, renamed or retyped field needs a written step.
export function entity_migration(before: Pick<Entity, "table" | "fields">, after: Pick<Entity, "table" | "fields">): string {
  if (before.table !== after.table) throw new Error(`${before.table} became ${after.table}: write that migration by hand`);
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
