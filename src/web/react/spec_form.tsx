// Forms declared as data and drawn the one X-App way: a FormSpec lists sections of fields, each field a key into the
// record and a kind, and SpecForm draws them as setting rows in card sections with Save and Cancel, so an app writes
// no form JSX of its own.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useId, useState, type FormEvent, type ReactNode } from "react";

import type { TreeItem } from "../tree.ts";
import { TagPicker } from "./chip_field.tsx";
import { NumberField, Select, Switch } from "./controls.tsx";
import { Dialog } from "./dialog.tsx";
import { DialogButtons, FormButtons } from "./forms.tsx";
import { EditIcon } from "./icons.tsx";
import { ImagePicker } from "./image_picker.tsx";
import { FormRow, FormSection, SettingRow } from "./layout.tsx";
import { LookupPanel } from "./lookup.tsx";
import { RowActionButton } from "./row_actions.tsx";
import { ComboField } from "./suggestions.tsx";
import { DataTable, type TableColumn } from "./table.tsx";

// ── Specs ────────────────────────────────────────────────────────────────────

// A value that is fixed or worked out from the record as it stands.
export type FromRecord<R, Value> = Value | ((record: R) => Value);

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

// Longer text on a row of its own under its label.
export interface NotesField<R> extends FieldBase<R> {
  kind: "notes";
  key: string;
  label: string;
  placeholder?: string;
  rows?: number;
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
}

export interface ChoiceField<R> extends FieldBase<R> {
  kind: "choice";
  key: string;
  label: string;
  options: FromRecord<R, readonly (readonly [value: string, text: string])[]>;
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

// A read-only line worked out from the record, such as a recipe's totals per serving.
export interface ComputedField<R> extends FieldBase<R> {
  kind: "computed";
  label: string;
  text: (record: R) => string;
}

// A search that fills the form in from what it finds, on a row of its own with no label.
export interface LookupField<R, Result = unknown> extends FieldBase<R> {
  kind: "lookup";
  label: string;
  search: (query: string) => Promise<{ results: Result[]; errors?: string[] }>;
  key_of: (result: Result) => string | number;
  row: (result: Result, pick: () => void) => ReactNode;
  on_pick: (record: R, result: Result) => Partial<R>;
  failure_text?: (reason: string) => string;
  empty_text?: string;
}

// A column of a table field: a field kind drawn bare in each cell, or read-only text.
export type ColumnSpec<Row> =
  | ((Omit<TextField<Row>, "hint" | "hidden"> | Omit<NumberSpec<Row>, "hint" | "hidden"> | Omit<ChoiceField<Row>, "hint" | "hidden">) & { width?: number; card_label?: false })
  | { kind: "computed"; label: string; text: (row: Row) => string; width?: number; card_label?: false };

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
  row_form?: { title: (row: Row, adding: boolean) => string; spec: FormSpec<Row>; can_save?: (row: Row) => boolean };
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
}

// ── Values ───────────────────────────────────────────────────────────────────

function resolve<R, Value>(value: FromRecord<R, Value>, record: R): Value {
  return typeof value === "function" ? (value as (record: R) => Value)(record) : value;
}

function get(record: unknown, key: string): unknown {
  return (record as Record<string, unknown>)[key];
}

// ── Controls ─────────────────────────────────────────────────────────────────

// A field's control alone, named by its label for screen readers, such as inside a table cell or a joined row.
function control<R>(field: TextField<R> | NumberSpec<R> | ChoiceField<R>, record: R, change: (patch: Partial<R>) => void, id?: string): ReactNode {
  const set = (value: unknown) => change({ [field.key]: value } as Partial<R>);
  if (field.kind === "text") {
    const value = String(get(record, field.key) ?? "");
    const suggestions = field.suggestions && resolve(field.suggestions, record);
    if (suggestions) return <ComboField id={id} label={field.label} placeholder={field.placeholder} value={value} options={[...suggestions]} on_change={set} />;
    return <input id={id} type="text" aria-label={field.label} placeholder={field.placeholder} value={value} onChange={(event) => set(event.currentTarget.value)} />;
  }
  if (field.kind === "number") {
    const stored = Number(get(record, field.key) ?? 0);
    const shown = field.to_shown ? field.to_shown(stored, record) : stored;
    const units = field.units && resolve(field.units, record);
    const on_unit = field.on_unit;
    return (
      <NumberField
        label={field.label}
        bare
        min={field.min}
        max={field.max}
        step={field.step}
        value={shown}
        unit={field.unit && resolve(field.unit, record)}
        units={units}
        on_unit_change={units && on_unit ? (unit) => change(on_unit(record, unit)) : undefined}
        on_change={(next) => set(next === null ? field.blank ?? 0 : field.to_stored ? field.to_stored(next, record) : next)}
      />
    );
  }
  const options = resolve(field.options, record).map(([value, text]): [string, string] => [value, text]);
  return <Select<string> id={id} label={field.label} bare options={options} value={String(get(record, field.key) ?? "")} on_change={set} />;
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
    case "choice":
      return <FormRow label={field.label} id={id} hint={field.hint}>{control(field, record, change, id)}</FormRow>;
    case "number":
      return <SettingRow label={field.label} hint={field.hint}>{control(field, record, change)}</SettingRow>;
    case "notes":
      return (
        <FormRow label={field.label} id={id} hint={field.hint} wide>
          <textarea id={id} rows={field.rows ?? 3} placeholder={field.placeholder} value={String(get(record, field.key) ?? "")} onChange={(event) => change({ [field.key]: event.currentTarget.value } as Partial<R>)} />
        </FormRow>
      );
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
          <div className="joined">{field.parts.filter((part) => !part.hidden?.(record)).map((part) => <span key={part.key} style={{ display: "contents" }}>{control(part, record, change)}</span>)}</div>
        </SettingRow>
      );
    case "computed":
      return (
        <SettingRow label={field.label} hint={field.hint}>
          <span role="status" aria-label={field.label}>{field.text(record)}</span>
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
            row={field.row}
            on_pick={(result) => change(field.on_pick(record, result))}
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
    if (field.row_form) return { ...common, cell: (row: Row) => shown_text(column, row) };
    return { ...common, cell: (row: Row) => control(column as TextField<Row> | NumberSpec<Row> | ChoiceField<Row>, row, (patch) => set_row(row, patch)) };
  });

  const form = field.row_form;
  function keep(row: Row): void {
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
        on_add={() => (form ? set_editing({ row: field.new_row(record), adding: true }) : set_rows([...rows, field.new_row(record)]))}
        add_label={field.add_label}
        on_remove={(row) => set_rows(rows.filter((each) => each !== row))}
        on_reorder={field.reorder === false ? undefined : (next) => set_rows(next)}
        row_actions={form ? (row) => <RowActionButton icon={EditIcon} label={`Edit ${field.row_label(row)}`} title="Edit" on_click={() => set_editing({ row, adding: false })} /> : undefined}
        actions_width={form ? field.actions_width ?? 96 : field.actions_width}
      />
      {form && editing && (
        <SpecDialog title={form.title(editing.row, editing.adding)} spec={form.spec} initial={editing.row} can_save={form.can_save} on_save={(row) => keep(row)} on_cancel={() => set_editing(null)} />
      )}
    </div>
  );
  if (!field.label) return <div className="setting-row list" id={id}>{table}</div>;
  return <FormRow label={field.label} id={id} hint={field.hint} wide>{table}</FormRow>;
}

// A cell's value as text for a row edited in a dialog.
function shown_text<Row>(column: ColumnSpec<Row>, row: Row): string {
  if (column.kind === "computed") return column.text(row);
  const value = get(row, column.key);
  if (column.kind === "choice") return resolve(column.options, row).find(([option]) => option === value)?.[1] ?? String(value ?? "");
  if (column.kind === "number") {
    const shown = column.to_shown ? column.to_shown(Number(value ?? 0), row) : Number(value ?? 0);
    const unit = column.unit && resolve(column.unit, row);
    return unit ? `${shown} ${unit}` : String(shown);
  }
  return String(value ?? "");
}

// ── Forms ────────────────────────────────────────────────────────────────────

// The sections of a form for a record, every field drawn by its kind; change merges a patch into the record.
export function SpecFields<R>({ spec, record, change }: { spec: FormSpec<R>; record: R; change: (patch: Partial<R>) => void }) {
  const base = useId();
  return (
    <div className="form-sections">
      {spec.sections.map((section, index) => (
        <FormSection key={index} heading={section.heading}>
          {section.fields.map((field, place) => (
            <FieldRow key={place} field={field} record={record} change={change} id={`${base}-${index}-${place}`} />
          ))}
        </FormSection>
      ))}
    </div>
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

// A form in a dialog: the sections, then Cancel and Save in the dialog's buttons.
export function SpecDialog<R>({ title, subtitle, spec, initial, on_save, on_cancel, can_save, wide = true }: SpecFormProps<R> & { title: string; subtitle?: string; wide?: boolean }) {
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
    <Dialog title={title} subtitle={subtitle} wide={wide} on_close={on_cancel} buttons={<DialogButtons can_save={!saving && (can_save ? can_save(record) : true)} on_save={() => void save()} on_cancel={on_cancel} />}>
      <SpecFields spec={spec} record={record} change={change} />
    </Dialog>
  );
}
