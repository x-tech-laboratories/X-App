// A record's value as the text a table cell shows, by its column's kind, with no page needed.

// ── Imports ──────────────────────────────────────────────────────────────────

import { format_day } from "../dates.ts";
import type { ColumnSpec, FromRecord } from "./react/spec_form.tsx";

// ── Values ───────────────────────────────────────────────────────────────────

// A setting that is fixed or worked out from the record.
export function resolve<R, Value>(value: FromRecord<R, Value>, record: R, parent?: unknown): Value {
  return typeof value === "function" ? (value as (record: R, parent?: unknown) => Value)(record, parent) : value;
}

export function get(record: unknown, key: string): unknown {
  return (record as Record<string, unknown>)[key];
}

// A cell's value as text for a row edited in a dialog.
export function shown_text<Row>(column: ColumnSpec<Row>, row: Row, parent?: unknown): string {
  if (column.kind === "computed") return column.text(row);
  const value = get(row, column.key);
  if (column.kind === "choice" && column.tree) return resolve(column.tree, row, parent).find((item) => item.id === value)?.name ?? column.placeholder ?? "";
  if (column.kind === "choice") {
    const groups = column.groups ? resolve(column.groups, row, parent) : [];
    const options = [...resolve(column.options, row, parent), ...groups.flatMap((group) => group.options)];
    return options.find(([option]) => option === value)?.[1] ?? String(value ?? "");
  }
  if (column.kind === "switch") return value ? "Yes" : "No";
  if (column.kind === "date") return format_day(String(value ?? ""));
  if (column.kind === "number" && column.format) return column.format(Number(value ?? 0));
  if (column.kind === "number") {
    const shown = column.to_shown ? column.to_shown(Number(value ?? 0), row) : Number(value ?? 0);
    const unit = column.unit && resolve(column.unit, row, parent);
    return unit ? `${shown} ${unit}` : String(shown);
  }
  return String(value ?? "");
}
