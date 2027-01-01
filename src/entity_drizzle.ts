// An entity's table for Drizzle, made from its fields, so an app that queries with Drizzle and has drizzle-kit write its
// migrations keeps one definition of each table: the entity. Each field type gives the same column as entity.ts's SQL.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { $Type, BuildColumns } from "drizzle-orm";
import { integer, primaryKey, real, sqliteTable, text, type AnySQLiteColumn, type SQLiteColumnBuilder, type SQLiteTableExtraConfigValue, type SQLiteTableWithColumns } from "drizzle-orm/sqlite-core";

import { column_default, type EntityField } from "./entity.ts";

// ── Columns ──────────────────────────────────────────────────────────────────

const id_column = () => text().primaryKey();
const text_with_default = (name: string, value: string) => text(name).notNull().default(value);
const text_required = (name: string) => text(name).notNull();
const text_nullable = (name: string) => text(name);
const real_with_default = (name: string, value: number) => real(name).notNull().default(value);
const integer_with_default = (name: string, value: number) => integer(name).notNull().default(value);
const real_nullable = (name: string) => real(name);
const integer_nullable = (name: string) => integer(name);
const real_required = (name: string) => real(name).notNull();
const integer_required = (name: string) => integer(name).notNull();

type UntypedColumnOf<Field extends EntityField> = Field["required"] extends true
  ? Field["type"] extends "number" | "money"
    ? ReturnType<typeof real_required>
    : Field["type"] extends "integer" | "boolean"
      ? ReturnType<typeof integer_required>
      : ReturnType<typeof text_required>
  : Field["nullable"] extends true
    ? Field["type"] extends "number" | "money"
      ? ReturnType<typeof real_nullable>
      : Field["type"] extends "integer" | "boolean"
        ? ReturnType<typeof integer_nullable>
        : ReturnType<typeof text_nullable>
    : Field["type"] extends "number" | "money"
      ? ReturnType<typeof real_with_default>
      : Field["type"] extends "integer" | "boolean"
        ? ReturnType<typeof integer_with_default>
        : Field["type"] extends "date" | "link"
          ? Field["default"] extends string
            ? ReturnType<typeof text_with_default>
            : ReturnType<typeof text_required>
          : ReturnType<typeof text_with_default>;

// A choice's column holds one of its options, so rows read from it are typed as those options.
type ColumnOf<Field extends EntityField> = Field extends { type: "choice"; options: readonly (infer Option extends string)[] } ? $Type<UntypedColumnOf<Field>, Option> : UntypedColumnOf<Field>;

// A table has an id column unless its entity names the fields that form its key.
export type EntityColumns<Fields extends Readonly<Record<string, EntityField>>, KeyFields extends readonly string[] = []> = (KeyFields extends readonly [] ? { id: ReturnType<typeof id_column> } : unknown) & { -readonly [Key in keyof Fields]: ColumnOf<Fields[Key]> };

function column_of(key: string, field: EntityField): SQLiteColumnBuilder {
  const name = field.column ?? key;
  if (field.required) {
    if (field.type === "number" || field.type === "money") return real_required(name);
    if (field.type === "integer" || field.type === "boolean") return integer_required(name);
    return text_required(name);
  }
  if (field.nullable) {
    if (field.type === "number" || field.type === "money") return real_nullable(name);
    if (field.type === "integer" || field.type === "boolean") return integer_nullable(name);
    return text_nullable(name);
  }
  switch (field.type) {
    case "number":
    case "money":
      return real_with_default(name, column_default(field) as number);
    case "integer":
    case "boolean":
      return integer_with_default(name, column_default(field) as number);
    case "date":
    case "link":
      if (field.default !== undefined) return text_with_default(name, column_default(field) as string);
      return text_required(name);
    default:
      return text_with_default(name, column_default(field) as string);
  }
}

// ── Tables ───────────────────────────────────────────────────────────────────

export interface DrizzleTableOptions {
  // Each link's target column, such as { program_id: () => programs.id }, for the links that cascade on delete.
  references?: Record<string, () => AnySQLiteColumn>;
  // The table's indexes and constraints.
  // oxlint-disable-next-line typescript/no-explicit-any -- Drizzle's own type for the table handed to extra
  extra?: (table: any) => SQLiteTableExtraConfigValue[];
}

// The entity's table for Drizzle's queries and drizzle-kit's migrations.
export function drizzle_table<const Table extends string, const Fields extends Readonly<Record<string, EntityField>>, const KeyFields extends readonly string[] = []>(
  entity: { table: Table; fields: Fields; key?: KeyFields },
  options: DrizzleTableOptions = {},
): SQLiteTableWithColumns<{ name: Table; schema: undefined; columns: BuildColumns<Table, EntityColumns<Fields, KeyFields>, "sqlite">; dialect: "sqlite"; isAlias: false }> {
  const key_fields: readonly string[] = entity.key ?? [];
  const built = Object.entries(entity.fields).map(([key, field]) => {
    const column = key_fields.length === 1 && key_fields[0] === key ? column_of(key, field).primaryKey() : column_of(key, field);
    const target = options.references?.[key];
    if (field.type === "link" && field.on_delete === "cascade") {
      if (!target) throw new Error(`${entity.table}.${key} cascades on delete; give its target column in references`);
      return [key, column.references(target, { onDelete: "cascade" })];
    }
    return [key, column];
  });
  const columns = { ...(entity.key ? {} : { id: id_column() }), ...Object.fromEntries(built) } as EntityColumns<Fields, KeyFields>;
  // A key of several fields is the table's primary key, over its columns in the key's order.
  const extra = key_fields.length > 1 ? (table: Record<string, AnySQLiteColumn>) => [primaryKey({ columns: key_fields.map((key) => table[key]!) as [AnySQLiteColumn, ...AnySQLiteColumn[]] }), ...(options.extra?.(table) ?? [])] : options.extra;
  return sqliteTable(entity.table, columns, extra);
}
