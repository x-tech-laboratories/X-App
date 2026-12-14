// An entity's table for Drizzle, made from its fields, so an app that queries with Drizzle and has drizzle-kit write its
// migrations keeps one definition of each table: the entity. Each field type gives the same column as entity.ts's SQL.

// ── Imports ──────────────────────────────────────────────────────────────────

import { integer, real, sqliteTable, text, type SQLiteColumnBuilder, type SQLiteTableExtraConfigValue } from "drizzle-orm/sqlite-core";

import { column_sql, type EntityField } from "./entity.ts";

// ── Columns ──────────────────────────────────────────────────────────────────

const id_column = () => text().primaryKey();
const text_with_default = (name: string, value: string) => text(name).notNull().default(value);
const text_required = (name: string) => text(name).notNull();
const text_nullable = (name: string) => text(name);
const real_with_default = (name: string, value: number) => real(name).notNull().default(value);
const integer_with_default = (name: string, value: number) => integer(name).notNull().default(value);

type ColumnOf<Field extends EntityField> = Field["type"] extends "number" | "money"
  ? ReturnType<typeof real_with_default>
  : Field["type"] extends "integer" | "boolean"
    ? ReturnType<typeof integer_with_default>
    : Field["type"] extends "date" | "link"
      ? Field["nullable"] extends true
        ? ReturnType<typeof text_nullable>
        : ReturnType<typeof text_required>
      : ReturnType<typeof text_with_default>;

export type EntityColumns<Fields extends Record<string, EntityField>> = { id: ReturnType<typeof id_column> } & { [Key in keyof Fields]: ColumnOf<Fields[Key]> };

// The default the column carries, the same one column_sql writes.
function default_of(field: EntityField): string | number {
  const sql = column_sql(field);
  const match = / DEFAULT (.+)$/.exec(sql);
  if (!match) return "";
  const value = match[1]!;
  return value.startsWith("'") ? value.slice(1, -1).replaceAll("''", "'") : Number(value);
}

function column_of(key: string, field: EntityField): SQLiteColumnBuilder {
  const name = field.column ?? key;
  switch (field.type) {
    case "number":
    case "money":
      return real_with_default(name, default_of(field) as number);
    case "integer":
    case "boolean":
      return integer_with_default(name, default_of(field) as number);
    case "date":
    case "link":
      return field.nullable ? text_nullable(name) : text_required(name);
    default:
      return text_with_default(name, default_of(field) as string);
  }
}

// ── Tables ───────────────────────────────────────────────────────────────────

// The entity's table for Drizzle's queries and drizzle-kit's migrations; extra adds its indexes and constraints.
export function drizzle_table<const Table extends string, const Fields extends Record<string, EntityField>>(
  entity: { table: Table; fields: Fields },
  // oxlint-disable-next-line typescript/no-explicit-any -- Drizzle's own type for the table handed to extra
  extra?: (table: any) => SQLiteTableExtraConfigValue[],
) {
  const columns = { id: id_column(), ...Object.fromEntries(Object.entries(entity.fields).map(([key, field]) => [key, column_of(key, field)])) } as EntityColumns<Fields>;
  return sqliteTable(entity.table, columns, extra);
}
