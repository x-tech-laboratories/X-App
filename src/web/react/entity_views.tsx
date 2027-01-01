// An entity's default table columns and form, made from its fields' types, so an app states only what differs: a link's
// choices, a money field's step, a column worked out from the record.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { ColumnSpec, FieldSpec, FormSpec } from "./spec_form.tsx";

// ── Shapes ───────────────────────────────────────────────────────────────────

// The parts of an entity's field the views read (see EntityField in entity.ts, which the page's build does not reach).
export interface EntityField {
  type: "text" | "markdown" | "number" | "integer" | "money" | "boolean" | "date" | "link" | "choice" | "json";
  writable?: boolean;
  created?: boolean;
  changed?: boolean;
  title?: boolean;
  options?: readonly string[];
}

// The parts of an entity the views read.
export interface EntityShape {
  fields: Record<string, EntityField>;
  keys: readonly string[];
  label_of: (key: string) => string;
  // The record's name on screen and its plural, such as "Grocery item" and "Grocery items".
  label: string;
  plural_label: string;
}

// What an app changes on a field's default: any of the column's or field's own settings, or false to leave it out.
// oxlint-disable-next-line typescript/no-explicit-any -- an override is merged into whichever kind the field's type gives
export type FieldOverride = Record<string, any> | false;

export interface EntityViewOptions<Row> {
  fields?: Record<string, FieldOverride>;
  // Columns or fields placed after a field's own, such as a balance worked out from the amounts.
  after?: Record<string, (ColumnSpec<Row> | FieldSpec<Row>)[]>;
}

// Whether a form or a link may set the field: not one only its own command writes, nor the time its record was added or changed.
export const is_editable = (field: EntityField): boolean => field.writable !== false && !field.created && !field.changed;

// ── Defaults ─────────────────────────────────────────────────────────────────

function sentence(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

// The field kind a type draws as; a link draws only once the app gives its choices, a field only its command writes
// stays off the form, markdown is form-only and edited with formatting, and a switch stays a live checkbox in a table.
function default_of(key: string, field: EntityField, label: string, in_table: boolean): Record<string, unknown> | null {
  if (!is_editable(field)) return null;
  switch (field.type) {
    case "text":
      return { kind: "text", key, label };
    case "date":
      return { kind: "date", key, label };
    case "number":
    case "integer":
      return { kind: "number", key, label, ...(field.type === "integer" ? { step: 1 } : {}), ...(in_table ? { align: "right" } : {}) };
    case "json":
      return null;
    case "money":
      return { kind: "number", key, label, step: 0.01, ...(in_table ? { align: "right" } : {}) };
    case "choice":
      return { kind: "choice", key, label, options: (field.options ?? []).map((option) => [option, sentence(option)]) };
    case "link":
      return { kind: "choice", key, label: label.replace(/ id$/i, ""), options: [] };
    case "boolean":
      return { kind: "switch", key, label };
    case "markdown":
      return in_table ? null : { kind: "notes", key, label, rich: true };
  }
}

function fields_of<Row>(entity: EntityShape, options: EntityViewOptions<Row>, in_table: boolean): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const key of entity.keys) {
    const field = entity.fields[key]!;
    const override = options.fields?.[key];
    const base = default_of(key, field, entity.label_of(key), in_table);
    // A link with no choices given has nothing to offer, so it waits for the app.
    if (override !== false && base && !(field.type === "link" && !override)) out.push({ ...base, ...override });
    out.push(...((options.after?.[key] ?? []) as Record<string, unknown>[]));
  }
  return out;
}

// The columns of an entity's live table (see SpecTable), in the fields' order.
export function entity_columns<Row>(entity: EntityShape, options: EntityViewOptions<Row> = {}): ColumnSpec<Row>[] {
  return fields_of(entity, options, true) as unknown as ColumnSpec<Row>[];
}

// An entity's form: its fields in one card, then its long text under its own heading at the end.
export function entity_form_spec<Row>(entity: EntityShape, options: EntityViewOptions<Row> = {}): FormSpec<Row> {
  const fields = fields_of(entity, options, false) as unknown as FieldSpec<Row>[];
  const notes = fields.filter((field) => field.kind === "notes");
  return {
    sections: [
      { heading: null, fields: fields.filter((field) => field.kind !== "notes") },
      ...notes.map((field) => ({ heading: (field as { label: string }).label, fields: [{ ...field, alone: true } as FieldSpec<Row>] })),
    ],
  };
}

// The words of an entity's record table, from its names: its caption, its Add button and dialog, and what an empty table
// says. An app passes them to SpecRecords as they are, or overrides one with a comment saying why.
export function entity_words(entity: Pick<EntityShape, "label" | "plural_label">): { caption: string; add_label: string; empty: string } {
  return { caption: entity.plural_label, add_label: `Add ${entity.label.toLowerCase()}`, empty: `No ${entity.plural_label.toLowerCase()} yet` };
}

// An entity's record table in one call: its columns, its form and its words, ready to spread into SpecRecords.
export function entity_records<Row>(entity: EntityShape, options: EntityViewOptions<Row> = {}) {
  return { columns: entity_columns<Row>(entity, options), form: entity_form_spec<Row>(entity, options), ...entity_words(entity) };
}
