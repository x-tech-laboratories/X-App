// Forms declared as data and drawn the one X-App way: a FormSpec lists sections of fields, each field a key into the
// record and a kind, and SpecForm draws them as setting rows in card sections with Save and Cancel, so an app writes
// no form JSX of its own.

// ── Imports ──────────────────────────────────────────────────────────────────

import { Fragment, Suspense, lazy, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";

import type { TreeItem } from "../tree.ts";
import { TagPicker } from "./chip_field.tsx";
import { format_day, is_day } from "../../dates.ts";
import { CommitInput, is_segmented, NumberField, Segmented, Select, Switch, TreeSelect } from "./controls.tsx";
import { Dialog } from "./dialog.tsx";
import { DialogButtons, FormButtons } from "./forms.tsx";
import { EditIcon } from "./icons.tsx";
import { ImagePicker } from "./image_picker.tsx";
import { FormFields, FormRow, FormSection, PageHeading, SettingRow } from "./layout.tsx";
import { LookupPanel } from "./lookup.tsx";
import { RowActionButton } from "./row_actions.tsx";
import { Empty } from "./states.tsx";
import { ComboField } from "./suggestions.tsx";
import { DataTable, type DataTableProps, type TableColumn } from "./table.tsx";
import { use_escape_back } from "./view_controls.tsx";

// Tiptap loads only once a form shows formatted notes, so forms without them stay small.
const RichText = lazy(async () => ({ default: (await import("./rich_text.tsx")).RichText }));

// ── Specs ────────────────────────────────────────────────────────────────────

// A value that is fixed or worked out from the record as it stands; a table row's also gets the record it belongs to.
// oxlint-disable-next-line typescript/no-explicit-any -- the parent is the outer form's record, whatever its type
export type FromRecord<R, Value> = Value | ((record: R, parent?: any) => Value);

interface FieldBase<R> {
  // A line under the label, kept for what the label cannot say.
  hint?: ReactNode;
  // Leaves the field out while the rule holds, such as a unit only some kinds of record have.
  hidden?: (record: R) => boolean;
}

export interface TextField<R> extends FieldBase<R> {
  kind: "text";
  key: string;
  label: string;
  placeholder?: string;
  // Offered as the user types, and still free to type past.
  suggestions?: FromRecord<R, readonly string[]>;
}

// A day, picked from a calendar; a cleared field is not taken, so the record always has a day.
export interface DateField<R> extends FieldBase<R> {
  kind: "date";
  key: string;
  label: string;
}

// Longer text on a row of its own under its label.
export interface NotesField<R> extends FieldBase<R> {
  kind: "notes";
  key: string;
  label: string;
  placeholder?: string;
  rows?: number;
  // The field is all its section holds, so the section's heading names it and the row shows no label of its own.
  alone?: boolean;
  // The text is Markdown, edited with formatting in RichText rather than as plain text.
  rich?: boolean;
}

export interface NumberSpec<R> extends FieldBase<R> {
  kind: "number";
  key: string;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  // The number's unit, spelled out after the stepper; with units and on_unit, the one picked from a dropdown there.
  unit?: FromRecord<R, string | undefined>;
  units?: FromRecord<R, readonly string[] | undefined>;
  on_unit?: (record: R, unit: string) => Partial<R>;
  // The stored value as shown and a shown one back as stored, such as kilograms as pounds.
  to_shown?: (stored: number, record: R) => number;
  to_stored?: (shown: number, record: R) => number;
  // What an emptied field stores; 0 unless set.
  blank?: number;
  // What 0 means, such as "Off" or "Never", shown in the field in place of the digit.
  zero_word?: string;
  // The value as text where it is shown read-only, such as money in a record table; the number and its unit unless set.
  format?: (stored: number) => string;
}

export interface ChoiceField<R> extends FieldBase<R> {
  kind: "choice";
  key: string;
  label: string;
  options: FromRecord<R, readonly (readonly [value: string, text: string])[]>;
  // Options under headings, after the plain ones, such as foods by category.
  groups?: FromRecord<R, readonly { label: string; options: readonly (readonly [value: string, text: string])[] }[]>;
  // What shows while nothing is picked.
  placeholder?: string;
  // A field that narrows a long list as it is typed into.
  searchable?: boolean;
  // Choices that nest, such as a budget's lines, in place of options; a value no longer among them shows as none.
  tree?: FromRecord<R, readonly (TreeItem & { name: string })[]>;
  // What picking a value changes, when more follows from it than the value, such as a progression's defaults.
  on_pick?: (record: R, value: string) => Partial<R>;
}

export interface SwitchSpec<R> extends FieldBase<R> {
  kind: "switch";
  key: string;
  label: string;
}

export interface TagsField<R> extends FieldBase<R> {
  kind: "tags";
  key: string;
  label: string;
  // The tag tree; a value names an item by its id, or is a new tag's name when can_create.
  items: FromRecord<R, readonly (TreeItem & { name: string })[]>;
  color_of?: (item: TreeItem & { name: string }) => string | undefined;
  can_create?: boolean;
  placeholder?: string;
}

export interface PictureField<R> extends FieldBase<R> {
  kind: "picture";
  key: string;
  label: string;
  // Turns a chosen file into the stored picture, such as a shrunk data URL; its failure is the app's to report.
  read: (file: File) => Promise<string>;
  busy?: (record: R) => boolean;
}

// Fields that make one value, drawn edge to edge in one row, such as a serving's size and unit.
export interface JoinedField<R> extends FieldBase<R> {
  kind: "joined";
  label: string;
  parts: (TextField<R> | NumberSpec<R> | ChoiceField<R>)[];
}

// A read-only line worked out from the record, such as a recipe's totals per serving; a bad one is a warning.
export interface ComputedField<R> extends FieldBase<R> {
  kind: "computed";
  label: string;
  text: (record: R) => string;
  tone?: "bad";
}

// A search that fills the form in from what it finds, on a row of its own with no label. Each result is a row of its
// title and details; picking one hands back the fields it fills, and change for what arrives later, such as a picture.
export interface LookupField<R, Result = unknown> extends FieldBase<R> {
  kind: "lookup";
  label: string;
  search: (query: string) => Promise<{ results: Result[]; errors?: string[] }>;
  key_of: (result: Result) => string | number;
  title: (result: Result) => string;
  detail?: (result: Result) => string;
  on_pick: (record: R, result: Result, change: (patch: Partial<R>) => void) => Partial<R> | void;
  failure_text?: (reason: string) => string;
  empty_text?: string;
}

// A column of a table field: a field kind drawn bare in each cell, or read-only text; a switch stays a live checkbox
// even in a table of records shown as text, such as ticking off what was bought. Its functions also get the form's
// record as their second argument, such as the units a food defines for a portion's Measured in.
export type ColumnSpec<Row> =
  | ((Omit<TextField<Row>, "hint" | "hidden"> | Omit<DateField<Row>, "hint" | "hidden"> | Omit<NumberSpec<Row>, "hint" | "hidden"> | Omit<ChoiceField<Row>, "hint" | "hidden"> | Omit<SwitchSpec<Row>, "hint" | "hidden">) & { id?: string; width?: number; card_label?: false; align?: "left" | "right" })
  | { kind: "computed"; id?: string; label: string; text: (row: Row) => string; cell?: (row: Row) => ReactNode; width?: number; card_label?: false; align?: "left" | "right"; tree_paths?: (row: Row) => string[][] };

// The record's list of sub-rows as a form table: + adds one, × removes one, grips move them. A row too rich for a line
// opens row_form in a dialog from its Edit button, and + opens it for a new one.
export interface TableField<R, Row = Record<string, unknown>> extends FieldBase<R> {
  kind: "table";
  key: string;
  // The row's label; left out when the table is all its section holds, the section heading naming it.
  label?: string;
  columns: ColumnSpec<Row>[];
  new_row: (record: R) => Row;
  row_label: (row: Row) => string;
  add_label?: string;
  // wide: false opens its dialog narrow; wide unless set.
  row_form?: { title: (row: Row, adding: boolean) => string; spec: FormSpec<Row>; can_save?: (row: Row) => boolean; wide?: boolean };
  // A form for + alone, the rows still edited in place, such as picking a food before its amount; complete fills in
  // what follows from the answers, such as the food's own serving as the amount.
  add_form?: { title: string; spec: FormSpec<Row>; can_save?: (row: Row) => boolean; complete?: (row: Row, record: R) => Row };
  // Set false to keep the rows' order, with a comment saying why.
  reorder?: false;
  actions_width?: number;
}

// The escape hatch: a control the app registers itself, given the record and a way to change it.
export interface CustomField<R> extends FieldBase<R> {
  kind: "custom";
  label?: string;
  // Takes the row's full width under its label.
  wide?: boolean;
  draw: (record: R, change: (patch: Partial<R>) => void) => ReactNode;
}

export type FieldSpec<R> =
  | TextField<R>
  | DateField<R>
  | NotesField<R>
  | NumberSpec<R>
  | ChoiceField<R>
  | SwitchSpec<R>
  | TagsField<R>
  | PictureField<R>
  | JoinedField<R>
  | ComputedField<R>
  // oxlint-disable-next-line typescript/no-explicit-any -- a lookup's results and a table's rows are each field's own type
  | LookupField<R, any>
  // oxlint-disable-next-line typescript/no-explicit-any
  | TableField<R, any>
  | CustomField<R>;

export interface FormSection<R> {
  // The section's uppercase heading; null for none.
  heading: string | null;
  fields: FieldSpec<R>[];
}

export interface FormSpec<R> {
  sections: FormSection<R>[];
  // A small line under the sections, such as where looked-up data comes from; {link} in the text is the link.
  footnote?: { text: string; link?: { label: string; href: string } };
}

// ── Values ───────────────────────────────────────────────────────────────────

function resolve<R, Value>(value: FromRecord<R, Value>, record: R, parent?: unknown): Value {
  return typeof value === "function" ? (value as (record: R, parent?: unknown) => Value)(record, parent) : value;
}

function get(record: unknown, key: string): unknown {
  return (record as Record<string, unknown>)[key];
}

// ── Controls ─────────────────────────────────────────────────────────────────

// A field's control alone, named by its label for screen readers, such as inside a table cell or a joined row.
// In a live table, name is the cell's own name, such as "Lunch description", and text is kept once the field is left.
type Control<R> = TextField<R> | DateField<R> | NumberSpec<R> | ChoiceField<R> | SwitchSpec<R>;

function control<R>(given: Control<R>, record: R, change: (patch: Partial<R>) => void, id?: string, parent?: unknown, live?: { name: string }): ReactNode {
  const field = live ? { ...given, label: live.name } : given;
  const set = (value: unknown) => change({ [field.key]: value } as Partial<R>);
  if (field.kind === "switch") {
    return <input id={id} type="checkbox" aria-label={field.label} checked={Boolean(get(record, field.key))} onChange={(event) => set(event.currentTarget.checked)} />;
  }
  if (field.kind === "date") {
    return <input id={id} type="date" aria-label={field.label} value={String(get(record, field.key) ?? "")} onChange={(event) => is_day(event.currentTarget.value) && set(event.currentTarget.value)} />;
  }
  if (field.kind === "text") {
    const value = String(get(record, field.key) ?? "");
    if (live) return <CommitInput type="text" aria-label={field.label} placeholder={field.placeholder ?? given.label} value={value} on_commit={(event) => event.currentTarget.value !== value && set(event.currentTarget.value)} />;
    const suggestions = field.suggestions && resolve(field.suggestions, record, parent);
    if (suggestions) return <ComboField id={id} label={field.label} placeholder={field.placeholder} value={value} options={[...suggestions]} on_change={set} />;
    return <input id={id} type="text" aria-label={field.label} placeholder={field.placeholder} value={value} onChange={(event) => set(event.currentTarget.value)} />;
  }
  if (field.kind === "number") {
    const stored = Number(get(record, field.key) ?? 0);
    const shown = field.to_shown ? field.to_shown(stored, record) : stored;
    const units = field.units && resolve(field.units, record, parent);
    const on_unit = field.on_unit;
    return (
      <NumberField
        label={field.label}
        bare
        min={field.min}
        max={field.max}
        step={field.step}
        value={shown}
        unit={field.unit && resolve(field.unit, record, parent)}
        units={units}
        zero_word={field.zero_word}
        on_unit_change={units && on_unit ? (unit) => change(on_unit(record, unit)) : undefined}
        on_change={(next) => set(next === null ? field.blank ?? 0 : field.to_stored ? field.to_stored(next, record) : next)}
      />
    );
  }
  if (field.tree) {
    const items = [...resolve(field.tree, record, parent)];
    const value = String(get(record, field.key) ?? "");
    return <TreeSelect label={field.label} items={items} name_of={(item) => item.name} value={items.some((item) => item.id === value) ? value : ""} blank_label={field.placeholder ?? "None"} on_change={set} />;
  }
  const options = resolve(field.options, record, parent).map(([value, text]): [string, string] => [value, text]);
  const groups = (field.groups ? resolve(field.groups, record, parent) : []).map((group) => ({ label: group.label, options: group.options.map(([value, text]): [string, string] => [value, text]) }));
  const on_pick = field.on_pick;
  const pick = on_pick ? (value: string) => change({ [field.key]: value, ...on_pick(record, value) } as Partial<R>) : set;
  // A form row's choice of two or three is a segmented button; a table cell or a joined part keeps the select.
  if (id !== undefined && !live && !field.searchable && groups.length === 0 && is_segmented(options.length)) {
    return <Segmented label={field.label} choices={options.map(([value, text]) => ({ value, label: text }))} value={String(get(record, field.key) ?? "")} on_change={pick} />;
  }
  return <Select<string> id={id} label={field.label} bare options={options} groups={groups} placeholder={field.placeholder} searchable={field.searchable} value={String(get(record, field.key) ?? "")} on_change={pick} />;
}

interface RowProps<R> {
  field: FieldSpec<R>;
  record: R;
  change: (patch: Partial<R>) => void;
  id: string;
}

// One field as a row of the form: its label and hint at the left and its control at the right, or under them.
function FieldRow<R>({ field, record, change, id }: RowProps<R>) {
  if (field.hidden?.(record)) return null;
  switch (field.kind) {
    case "text":
    case "date":
    case "choice":
      return <FormRow label={field.label} id={id} hint={field.hint}>{control(field, record, change, id)}</FormRow>;
    case "number":
      return <SettingRow label={field.label} hint={field.hint}>{control(field, record, change)}</SettingRow>;
    case "notes": {
      const value = String(get(record, field.key) ?? "");
      const plain = (named: boolean) => <textarea id={id} aria-label={named ? field.label : undefined} rows={field.rows ?? 3} placeholder={field.placeholder} value={value} onChange={(event) => change({ [field.key]: event.currentTarget.value } as Partial<R>)} />;
      const box = (named: boolean) =>
        field.rich ? (
          <Suspense fallback={plain(named)}>
            <RichText label={field.label} placeholder={field.placeholder} value={value} on_change={(markdown) => change({ [field.key]: markdown } as Partial<R>)} />
          </Suspense>
        ) : (
          plain(named)
        );
      if (field.alone) return <div className="setting-row list">{box(true)}</div>;
      return (
        <FormRow label={field.label} id={id} hint={field.hint} wide>
          {box(false)}
        </FormRow>
      );
    }
    case "switch":
      return (
        <SettingRow label={field.label} hint={field.hint} as_label>
          <Switch label={field.label} checked={Boolean(get(record, field.key))} on_change={(checked) => change({ [field.key]: checked } as Partial<R>)} />
        </SettingRow>
      );
    case "tags":
      return (
        <FormRow label={field.label} id={id} hint={field.hint}>
          <TagPicker
            id={id}
            label={field.label}
            items={[...resolve(field.items, record)]}
            name_of={(item) => item.name}
            color_of={field.color_of}
            values={(get(record, field.key) as string[] | undefined) ?? []}
            on_change={(values) => change({ [field.key]: values } as Partial<R>)}
            can_create={field.can_create}
            placeholder={field.placeholder}
          />
        </FormRow>
      );
    case "picture":
      return <PictureRow field={field} record={record} change={change} />;
    case "joined":
      return (
        <SettingRow label={field.label} hint={field.hint}>
          <div className="joined">{field.parts.filter((part) => !part.hidden?.(record)).map((part) => <Fragment key={part.key}>{control(part, record, change)}</Fragment>)}</div>
        </SettingRow>
      );
    case "computed":
      return (
        <SettingRow label={field.label} hint={field.hint}>
          <span role="status" aria-label={field.label} className={field.tone === "bad" ? "tone-bad" : undefined}>{field.text(record)}</span>
        </SettingRow>
      );
    case "lookup":
      return (
        <div className="setting-row list">
          <LookupPanel
            label={field.label}
            results_label={`${field.label} results`}
            search={field.search}
            failure_text={field.failure_text}
            empty_text={field.empty_text ?? "No results."}
            key_of={field.key_of}
            row={(result, pick) => {
              const title = field.title(result);
              const detail = field.detail?.(result);
              return (
                <button type="button" className="result-row" aria-label={`Use ${title}`} onClick={pick}>
                  <strong>{title}</strong>
                  {detail && <span className="muted small">{detail}</span>}
                </button>
              );
            }}
            on_pick={(result) => {
              const patch = field.on_pick(record, result, change);
              if (patch) change(patch);
            }}
          />
        </div>
      );
    case "table":
      return <TableRow field={field} record={record} change={change} id={id} />;
    case "custom":
      if (!field.label) return <div className="setting-row list">{field.draw(record, change)}</div>;
      return field.wide ? (
        <SettingRow label={field.label} hint={field.hint} wide>{field.draw(record, change)}</SettingRow>
      ) : (
        <SettingRow label={field.label} hint={field.hint}>{field.draw(record, change)}</SettingRow>
      );
  }
}

function PictureRow<R>({ field, record, change }: { field: PictureField<R>; record: R; change: (patch: Partial<R>) => void }) {
  const [reading, set_reading] = useState(false);
  async function take(file: File): Promise<void> {
    set_reading(true);
    try {
      change({ [field.key]: await field.read(file) } as Partial<R>);
    } finally {
      set_reading(false);
    }
  }
  return (
    <SettingRow label={field.label} hint={field.hint}>
      <ImagePicker label={field.label} src={String(get(record, field.key) ?? "")} busy={reading || field.busy?.(record)} on_file={(file) => void take(file).catch(() => undefined)} on_remove={() => change({ [field.key]: "" } as Partial<R>)} />
    </SettingRow>
  );
}

// ── Tables ───────────────────────────────────────────────────────────────────

function TableRow<R, Row>({ field, record, change, id }: { field: TableField<R, Row>; record: R; change: (patch: Partial<R>) => void; id: string }) {
  const rows = (get(record, field.key) as Row[] | undefined) ?? [];
  const [editing, set_editing] = useState<{ row: Row; adding: boolean } | null>(null);
  const set_rows = (next: Row[]) => change({ [field.key]: next } as Partial<R>);
  const set_row = (row: Row, patch: Partial<Row>) => set_rows(rows.map((each) => (each === row ? { ...each, ...patch } : each)));

  const columns: TableColumn<Row>[] = field.columns.map((column) => {
    const common = { label: column.label, id: column.kind === "computed" ? column.label : column.key, width: column.width, card_label: column.card_label };
    if (column.kind === "computed") return { ...common, cell: column.text };
    // A dialog-edited row shows its values read-only; an inline row edits them in place.
    if (field.row_form) return { ...common, cell: (row: Row) => shown_text(column, row, record) };
    return { ...common, cell: (row: Row) => control(column as Control<Row>, row, (patch) => set_row(row, patch), undefined, record) };
  });

  const form = field.row_form;
  const adding_form = form ?? (field.add_form && { title: () => field.add_form!.title, spec: field.add_form.spec, can_save: field.add_form.can_save });
  function keep(given: Row): void {
    const row = editing?.adding && !form && field.add_form?.complete ? field.add_form.complete(given, record) : given;
    set_rows(editing?.adding ? [...rows, row] : rows.map((each) => (each === editing?.row ? row : each)));
    set_editing(null);
  }

  const table = (
    <div>
      <DataTable<Row & object>
        form
        caption={field.label ?? field.add_label ?? "Rows"}
        columns={columns as TableColumn<Row & object>[]}
        rows={rows as (Row & object)[]}
        row_label={field.row_label}
        on_add={() => (adding_form ? set_editing({ row: field.new_row(record), adding: true }) : set_rows([...rows, field.new_row(record)]))}
        add_label={field.add_label}
        on_remove={(row) => set_rows(rows.filter((each) => each !== row))}
        on_reorder={field.reorder === false ? undefined : (next) => set_rows(next)}
        row_actions={form ? (row) => <RowActionButton icon={EditIcon} label={`Edit ${field.row_label(row)}`} title="Edit" on_click={() => set_editing({ row, adding: false })} /> : undefined}
        actions_width={form ? field.actions_width ?? 96 : field.actions_width}
      />
      {editing && (editing.adding ? adding_form : form) && (() => {
        const shown = (editing.adding ? adding_form : form)!;
        return <SpecDialog title={shown.title(editing.row, editing.adding)} spec={shown.spec} initial={editing.row} can_save={shown.can_save} on_save={(row) => keep(row)} on_cancel={() => set_editing(null)} wide={form?.wide} />;
      })()}
    </div>
  );
  if (!field.label) return <div className="setting-row list" id={id}>{table}</div>;
  return <FormRow label={field.label} id={id} hint={field.hint} wide>{table}</FormRow>;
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

// ── Live tables ──────────────────────────────────────────────────────────────

export interface SpecTableProps<Row> extends Omit<DataTableProps<Row>, "columns" | "row_label"> {
  columns: ColumnSpec<Row>[];
  // Names the row in each cell's name, such as "Lunch" in "Lunch expense", and in its row actions.
  row_label: (row: Row) => string;
  // Each change as it is made, such as to save the one field.
  on_change: (row: Row, patch: Partial<Row>) => void;
}

// A table of records edited in place, each column a field kind drawn bare in its cells; sorting, filters, grouping and
// the rest stay on. Keep columns the same array between draws, as with DataTable.
export function SpecTable<Row extends object>({ columns, row_label, on_change, ...rest }: SpecTableProps<Row>) {
  const latest = useRef({ row_label, on_change });
  latest.current = { row_label, on_change };
  const drawn = useMemo(
    () =>
      columns.map((column): TableColumn<Row> => {
        const common = { label: column.label, id: column.id ?? (column.kind === "computed" ? column.label : column.key), width: column.width, card_label: column.card_label, align: column.align };
        if (column.kind === "computed") return { ...common, cell: column.text, text: column.text, sort: column.text };
        const value = (row: Row) => get(row, column.key);
        return {
          ...common,
          text: (row) => shown_text(column, row, undefined),
          sort: (row) => {
            const each = value(row);
            return typeof each === "number" ? each : String(each ?? "").toLocaleLowerCase();
          },
          cell: (row) => control(column as Control<Row>, row, (patch) => latest.current.on_change(row, patch), undefined, undefined, { name: `${latest.current.row_label(row)} ${column.label.toLowerCase()}` }),
        };
      }),
    [columns],
  );
  return <DataTable<Row> {...rest} columns={drawn} row_label={(row) => latest.current.row_label(row)} />;
}

// ── Forms ────────────────────────────────────────────────────────────────────

// The sections of a form for a record, every field drawn by its kind; change merges a patch, full_width drops the width cap.
export function SpecFields<R>({ spec, record, change, full_width = false }: { spec: FormSpec<R>; record: R; change: (patch: Partial<R>) => void; full_width?: boolean }) {
  const base = useId();
  return (
    <FormFields>
      <div className="form-sections" style={full_width ? { maxWidth: "none" } : undefined}>
        {spec.sections.map((section, index) => (
          <FormSection key={index} heading={section.heading}>
            {section.fields.map((field, place) => (
              <FieldRow key={place} field={field} record={record} change={change} id={`${base}-${index}-${place}`} />
            ))}
          </FormSection>
        ))}
        {spec.footnote && <Footnote {...spec.footnote} />}
      </div>
    </FormFields>
  );
}

function Footnote({ text, link }: { text: string; link?: { label: string; href: string } }) {
  const [before, after = ""] = text.split("{link}");
  return (
    <p className="muted small">
      {before}
      {link && <a href={link.href} target="_blank" rel="noreferrer">{link.label}</a>}
      {after}
    </p>
  );
}

interface SpecFormProps<R> {
  spec: FormSpec<R>;
  initial: R;
  // Saves the record; the form stays open while it fails, so the user can try again.
  on_save: (record: R) => Promise<unknown> | unknown;
  on_cancel: () => void;
  // Whether Save is offered; always, unless set.
  can_save?: (record: R) => boolean;
}

// A form on a page: the sections, then Save and Cancel.
export function SpecForm<R>({ spec, initial, on_save, on_cancel, can_save }: SpecFormProps<R>) {
  const [record, set_record] = useState(initial);
  const [saving, set_saving] = useState(false);
  const change = (patch: Partial<R>) => set_record((current) => ({ ...current, ...patch }));

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    // A search box inside, such as a lookup's, is a form of its own whose submit bubbles up; only this form's saves.
    if (event.target !== event.currentTarget) return;
    set_saving(true);
    try {
      await on_save(record);
    } finally {
      set_saving(false);
    }
  }

  return (
    <form className="form-sections" onSubmit={(event) => void submit(event)}>
      <SpecFields spec={spec} record={record} change={change} />
      <FormButtons can_save={!saving && (can_save ? can_save(record) : true)} on_cancel={on_cancel} />
    </form>
  );
}

// A form in a dialog: the sections, then Cancel and Save in the dialog's buttons, with optional header actions and extra buttons.
export function SpecDialog<R>({
  title,
  subtitle,
  actions,
  buttons,
  spec,
  initial,
  on_save,
  on_cancel,
  can_save,
  wide = true,
}: SpecFormProps<R> & { title: string; subtitle?: string; actions?: ReactNode; buttons?: ReactNode; wide?: boolean }) {
  const [record, set_record] = useState(initial);
  const [saving, set_saving] = useState(false);
  const change = (patch: Partial<R>) => set_record((current) => ({ ...current, ...patch }));

  async function save(): Promise<void> {
    set_saving(true);
    try {
      await on_save(record);
    } finally {
      set_saving(false);
    }
  }

  return (
    <Dialog
      title={title}
      subtitle={subtitle}
      actions={actions}
      wide={wide}
      on_close={on_cancel}
      buttons={
        <>
          {buttons}
          <DialogButtons can_save={!saving && (can_save ? can_save(record) : true)} on_save={() => void save()} on_cancel={on_cancel} />
        </>
      }
    >
      <SpecFields spec={spec} record={record} change={change} />
    </Dialog>
  );
}

// ── Record tables ────────────────────────────────────────────────────────────

export interface SpecRecordsProps<Row> extends Omit<DataTableProps<Row>, "columns" | "row_label" | "row_actions" | "on_row_click" | "on_add" | "form" | "add_label"> {
  columns: ColumnSpec<Row>[];
  // Names the row in its buttons and its form's title, such as "Edit Lunch".
  row_label: (row: Row) => string;
  // The form a row opens in, from its Edit button or a click on it, and that + opens for a new one.
  form?: FormSpec<Row>;
  can_save?: (row: Row) => boolean;
  // The fields the user changed, on Save; for a new record, adding is true and changes are every field the form set.
  // A switch column saves through it too.
  on_save?: (row: Row, changes: Partial<Row>, adding: boolean) => Promise<unknown> | void;
  // Whether editing opens in a modal dialog (small records, quick changes) or inline in place of the table (main entities).
  edit_mode?: "modal" | "inline";
  // The app's own dialog in place of the form, for a record a form spec cannot hold, such as one looked up online:
  // handed the row, or null for a new one, and the close that ends it; it saves by itself.
  dialog?: (row: Row | null, close: () => void) => ReactNode;
  // The app's own inline editor in place of SpecForm, handed the row (or null for a new one) and close; implies inline mode.
  editor?: (row: Row | null, close: () => void) => ReactNode;
  // Optional header actions beside the inline form's heading when editing an existing record, such as HistoryButton.
  editor_actions?: (row: Row, close: () => void) => ReactNode;
  // The record + starts from, such as one dated in the month on screen; without it the table has no +.
  new_row?: () => Row;
  // The add form's title and the + button's name, such as "Add transaction".
  add_label?: string;
  // The row's own buttons after Edit, such as History.
  row_actions?: (row: Row) => ReactNode;
  // What the table says while it has no rows, under its control row, such as "No grocery items yet".
  empty?: string;
}

// Wraps an inline record editor so Escape outside inputs returns to the table.
function InlineEditor({ on_close, children }: { on_close: () => void; children: ReactNode }) {
  use_escape_back(on_close);
  return <>{children}</>;
}

// The width that holds a row's icon buttons on one line: Halon's row-height squares, the gap between them and the cell's
// padding, for a fitted table that cannot size the column by its buttons.
function actions_width_for(buttons: number): number {
  return 24 + 28 * buttons + 12 * (buttons - 1);
}

// A table of records shown as text, each opening its form in a dialog or inline, so a row stays one line and fits on a phone.
// Keep columns the same array between draws, as with DataTable.
export function SpecRecords<Row extends object>({
  columns,
  row_label,
  form,
  can_save,
  on_save,
  edit_mode = "modal",
  dialog,
  editor,
  editor_actions,
  new_row,
  add_label = "Add row",
  row_actions,
  actions_width,
  empty,
  ...rest
}: SpecRecordsProps<Row>) {
  const [editing, set_editing] = useState<{ row: Row | null; adding: boolean } | null>(null);
  const latest = useRef({ row_label, row_actions, on_save });
  latest.current = { row_label, row_actions, on_save };
  const inline = edit_mode === "inline" || Boolean(editor);
  const close = () => set_editing(null);
  const drawn = useMemo(
    () =>
      columns.map((column): TableColumn<Row> => {
        const text = (row: Row) => shown_text(column, row, undefined);
        const value = (row: Row) => (column.kind === "computed" ? text(row) : get(row, column.key));
        // A switch saves the moment it is ticked, the one field changed, without opening the form. An empty value shows
        // a dash, so it reads as empty rather than missing; its text stays empty for search, tiles and phone cards.
        const cell =
          column.kind === "switch"
            ? (row: Row) => control(column as Control<Row>, row, (patch) => void latest.current.on_save?.({ ...row, ...patch }, patch, false), undefined, undefined, { name: `${latest.current.row_label(row)} ${column.label.toLowerCase()}` })
            : column.kind === "computed" && column.cell
              ? column.cell
              : (row: Row) => text(row) || "—";
        return {
          label: column.label,
          id: column.id ?? (column.kind === "computed" ? column.label : column.key),
          width: column.width,
          card_label: column.card_label,
          align: column.align,
          ...(column.kind === "computed" && column.tree_paths ? { tree_paths: column.tree_paths } : {}),
          cell,
          text,
          sort: (row) => {
            const each = value(row);
            return typeof each === "number" ? each : String(each ?? "").toLocaleLowerCase();
          },
        };
      }),
    [columns],
  );
  const buttons = useMemo(
    () => (row: Row) => (
      <>
        <RowActionButton icon={EditIcon} label={`Edit ${latest.current.row_label(row)}`} title="Edit" on_click={() => set_editing({ row, adding: false })} />
        {latest.current.row_actions?.(row)}
      </>
    ),
    [],
  );

  async function save(saved: Row): Promise<void> {
    if (!editing) return;
    const before = (editing.row ?? {}) as Record<string, unknown>;
    const changes = Object.fromEntries(Object.entries(saved).filter(([key, value]) => editing.adding || before[key] !== value)) as Partial<Row>;
    await on_save?.(saved, changes, editing.adding);
    set_editing(null);
  }

  const list = (
    <>
      <DataTable<Row>
        {...rest}
        columns={drawn}
        row_label={(row) => latest.current.row_label(row)}
        row_actions={buttons}
        actions_width={actions_width ?? actions_width_for(1 + (row_actions ? 1 : 0) + (rest.on_remove ? 1 : 0))}
        on_row_click={(row, event) => !(event.target as Element).closest("button, a, input, select") && set_editing({ row, adding: false })}
        on_add={dialog || editor ? () => set_editing({ row: null, adding: true }) : new_row && (() => set_editing({ row: new_row(), adding: true }))}
        add_label={add_label}
      />
      {empty && rest.rows.length === 0 && !rest.groups && <Empty title={empty} />}
    </>
  );

  return (
    <>
      {inline ? <div hidden={Boolean(editing)}>{list}</div> : list}
      {editing && inline && editor && <InlineEditor on_close={close}>{editor(editing.row, close)}</InlineEditor>}
      {editing && inline && !editor && form && editing.row && (
        <InlineEditor on_close={close}>
          <PageHeading level={2} title={editing.adding ? add_label : `Edit ${row_label(editing.row)}`} actions={!editing.adding ? editor_actions?.(editing.row, close) : undefined} />
          <SpecForm spec={form} initial={editing.row} can_save={can_save} on_save={save} on_cancel={close} />
        </InlineEditor>
      )}
      {editing && !inline && dialog && dialog(editing.row, close)}
      {editing && !inline && !dialog && form && editing.row && (
        <SpecDialog title={editing.adding ? add_label : `Edit ${row_label(editing.row)}`} spec={form} initial={editing.row} can_save={can_save} on_save={save} on_cancel={close} />
      )}
    </>
  );
}
