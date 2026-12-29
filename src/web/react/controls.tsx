// React controls drawn like the page's own: segmented choices, switches, search fields, selects, file buttons, and date, colour and tree pickers.

import { createElement, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { format_day, format_month, format_week, is_day, is_month, relative_day_label, shift_day, shift_month, this_month, this_week, today, week_of } from "../../dates.ts";
import { unit_name } from "../../units.ts";
import { in_tree_order, path_names, type TreeItem } from "../tree.ts";
import { read_picked } from "../files.ts";
import { Suggestions, type FieldProps } from "./suggestions.tsx";

// ── Choices ──────────────────────────────────────────────────────────────────

interface SegmentedProps<Value extends string> {
  label: string;
  choices: { value: Value; label: string }[];
  value: Value;
  on_change: (value: Value) => void;
  // An extra class, such as one that shows the control only on phones.
  class_name?: string;
}

// One of a few choices side by side; the chosen one takes the accent.
export function Segmented<Value extends string>({ label, choices, value, on_change, class_name }: SegmentedProps<Value>) {
  return (
    <div className={class_name ? `segmented ${class_name}` : "segmented"} role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <button key={choice.value} type="button" role="radio" aria-checked={value === choice.value} onClick={() => on_change(choice.value)}>
          {choice.label}
        </button>
      ))}
    </div>
  );
}

// Whether a choice in a settings or form row is a segmented button: two or three options are, four or more are a select.
export function is_segmented(options: number): boolean {
  return options >= 2 && options <= 3;
}

// Buttons joined into one control, such as zoom out, zoom in and fit.
export function ButtonGroup({ label, children }: { label: string; children: ReactNode }) {
  return <div className="segmented" role="group" aria-label={label}>{children}</div>;
}

// ── Switches ─────────────────────────────────────────────────────────────────

interface SwitchProps {
  label: string;
  checked: boolean;
  // Resolves false, or throws, when the change did not take, which flips the switch back.
  on_change: (on: boolean) => Promise<boolean | void> | boolean | void;
  disabled?: boolean;
  // Shows the label beside the switch; otherwise it only names the switch to screen readers.
  show_label?: boolean;
}

// The words on the switch's two halves.
export const switch_words = { off: "Off", on: "On" };

// An on/off value as one Off/On switch: one button with role="switch", one tab stop, flipped by Space, Enter or a click on either half.
export function Switch({ label, checked, on_change, disabled = false, show_label = false }: SwitchProps) {
  // The value shown while a change is being saved; back to checked once it is done, which flips back a change that failed.
  const [pending, set_pending] = useState<boolean | null>(null);
  const on = pending ?? checked;

  // A click while a change is still being saved does nothing; the switch keeps its focus meanwhile, which disabling it would take.
  async function flip(): Promise<void> {
    if (pending !== null) return;
    set_pending(!on);
    try {
      await on_change(!on);
    } finally {
      set_pending(null);
    }
  }

  const button = (
    <button type="button" role="switch" className="off-on" aria-checked={on} aria-label={label} disabled={disabled} aria-busy={pending !== null} onClick={() => void flip()}>
      <span aria-hidden="true">{switch_words.off}</span>
      <span aria-hidden="true">{switch_words.on}</span>
    </button>
  );
  if (!show_label) return button;
  return <label className="check">{button}<span>{label}</span></label>;
}

// ── Filters ──────────────────────────────────────────────────────────────────

interface SearchBoxProps {
  label: string;
  value: string;
  // Hands on the text as it is typed, once typing pauses, for a list filtered live.
  on_input?: (value: string) => void;
  // Hands on the text when Enter is pressed or the button is clicked, and "" once a submitted search is cleared.
  on_submit?: (value: string) => void;
  // Takes a whole paste instead of the field, such as a link that opens straight away; true means it did.
  on_paste?: (text: string) => boolean;
  // A button beside the field that submits it, such as "Search".
  submit_label?: string;
  // Empties the field once submitted, such as a search that leads to another page.
  clear_on_submit?: boolean;
  // Takes focus when it first shows, such as on a page where searching comes first.
  auto_focus?: boolean;
  // Searches to offer under the field for the text so far, such as past ones; taking one searches it at once.
  suggestions?: (text: string) => string[] | Promise<string[]>;
}

// A search field that hands on what was typed once typing pauses and submits it on Enter; Escape clears it; the field keeps its own text, so a redraw never wipes typing, and shows a value changed from outside, such as one cleared.
export function SearchBox({ label, value, on_input, on_submit, on_paste, submit_label, clear_on_submit = false, auto_focus = false, suggestions }: SearchBoxProps) {
  const field = useRef<HTMLInputElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const handed_on = useRef(value);
  const submitted = useRef(value);
  // The text as it stands, which the suggestions follow; only kept when there are suggestions.
  const [text_now, set_text_now] = useState(value);
  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (value === handed_on.current || !field.current) return;
    clearTimeout(timer.current);
    handed_on.current = value;
    submitted.current = value;
    field.current.value = value;
    set_text_now(value);
  }, [value]);

  function hand_on(text: string): void {
    clearTimeout(timer.current);
    if (text === handed_on.current) return;
    handed_on.current = text;
    on_input?.(text);
  }

  function submit(): void {
    const text = field.current?.value ?? "";
    hand_on(text);
    submitted.current = clear_on_submit ? "" : text;
    on_submit?.(text);
    if (clear_on_submit && field.current) {
      field.current.value = "";
      handed_on.current = "";
      set_text_now("");
    }
  }

  function clear(): void {
    if (!field.current) return;
    field.current.value = "";
    set_text_now("");
    hand_on("");
    if (submitted.current !== "") {
      submitted.current = "";
      on_submit?.("");
    }
  }

  function typed(event: ChangeEvent<HTMLInputElement>): void {
    clearTimeout(timer.current);
    const text = event.currentTarget.value;
    if (suggestions) set_text_now(text);
    // An emptied field goes straight back to everything, taking back what was submitted.
    if (text === "") return clear();
    if (!on_input) return;
    timer.current = window.setTimeout(() => hand_on(text), 200);
  }

  function keyed(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    } else if (event.key === "Escape" && event.currentTarget.value !== "") {
      event.preventDefault();
      clear();
    }
  }

  function pasted(event: ClipboardEvent<HTMLInputElement>): void {
    if (on_paste?.(event.clipboardData.getData("text"))) event.preventDefault();
  }

  // A suggestion taken fills the field and searches it.
  function take(text: string): void {
    if (!field.current) return;
    field.current.value = text;
    set_text_now(text);
    submit();
  }

  const draw = (tied?: FieldProps<HTMLInputElement>) => (
    <input
      ref={field}
      type="search"
      className="filter"
      placeholder={label}
      aria-label={label}
      defaultValue={value}
      autoFocus={auto_focus}
      {...tied}
      onChange={typed}
      onKeyDown={tied?.onKeyDown ?? keyed}
      onPaste={on_paste && pasted}
    />
  );
  const input = suggestions
    ? (
      <Suggestions<string, HTMLInputElement>
        value={text_now}
        source={suggestions}
        key_of={(item) => item}
        render={(item) => item}
        on_take={take}
        label={`${label} suggestions`}
        on_key_down={keyed}
        open_on_focus
      >
        {draw}
      </Suggestions>
    )
    : draw();
  if (!submit_label) return input;
  return (
    <form className="search-box" role="search" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      {input}
      <button type="submit" className="accent solid">{submit_label}</button>
    </form>
  );
}

// Options under a heading, drawn as an optgroup; an option may sit under several headings.
export interface OptionGroup<Value extends string | number> {
  label: string;
  options: [value: Value, text: string][];
}

interface SelectProps<Value extends string | number> {
  label: string;
  // Drawn first, outside any group, such as an empty "Pick one…" choice.
  options: [value: Value, text: string][];
  // Drawn after the options, each under its heading; a group with no options is left out.
  groups?: OptionGroup<Value>[];
  value: Value;
  on_change: (value: Value) => void;
  // Only the select, named by label, such as inside a SettingRow that shows the label itself.
  bare?: boolean;
  id?: string;
  disabled?: boolean;
  // A field that narrows the options as it is typed into, for a long list, in place of the native select; groups become headings over their options.
  searchable?: boolean;
  // Shown in the searchable field while its value matches no option.
  placeholder?: string;
}

// The searchable select's rows: loose options first, then each group's heading with its options under it.
interface SelectRow extends TreeItem {
  text: string;
  value: string | number | null;
}

function select_rows<Value extends string | number>(options: [Value, string][], groups: OptionGroup<Value>[]): SelectRow[] {
  return [
    ...options.map(([value, text], index): SelectRow => ({ id: `o:${String(value)}`, parent_id: null, position: index, text, value })),
    ...groups.flatMap((group, group_index): SelectRow[] => [
      { id: `h:${group_index}`, parent_id: null, position: options.length + group_index, text: group.label, value: null },
      ...group.options.map(([value, text], index): SelectRow => ({ id: `g:${group_index}:${String(value)}`, parent_id: `h:${group_index}`, position: index, text, value })),
    ]),
  ];
}

export function Select<Value extends string | number>({ label, options, groups = [], value, on_change, bare = false, id, disabled = false, searchable = false, placeholder = "" }: SelectProps<Value>) {
  const shown_groups = groups.filter((group) => group.options.length > 0);
  if (searchable) {
    const rows = select_rows(options, shown_groups);
    const chosen = rows.find((row) => row.value !== null && String(row.value) === String(value));
    const picker = (
      <TreePicker
        label={label}
        items={rows}
        name_of={(row) => row.text}
        value={chosen?.id ?? ""}
        placeholder={placeholder}
        heading_ids={rows.filter((row) => row.value === null).map((row) => row.id)}
        id={id}
        disabled={disabled}
        on_change={(row_id) => {
          const row = rows.find((each) => each.id === row_id);
          if (row && row.value !== null) on_change(row.value as Value);
        }}
      />
    );
    if (bare) return picker;
    return (
      <label className="field">
        <span className="field-label">{label}</span>
        {picker}
      </label>
    );
  }
  const change = (event: ChangeEvent<HTMLSelectElement>) => {
    const text = event.currentTarget.value;
    const every = [...options, ...shown_groups.flatMap((group) => group.options)];
    on_change((every.find(([option]) => String(option) === text)?.[0] ?? text) as Value);
  };
  const select = (
    <select id={id} value={value} aria-label={bare ? label : undefined} disabled={disabled} onChange={change}>
      {options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
      {shown_groups.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
        </optgroup>
      ))}
    </select>
  );
  if (bare) return select;
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {select}
    </label>
  );
}

// ── Fields ───────────────────────────────────────────────────────────────────

type CommitInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "defaultValue" | "onChange"> & {
  value: string | number;
  on_commit: (event: { currentTarget: HTMLInputElement }) => void;
};

// A field that saves once it is left or Enter is pressed, as a native change event does, and shows the saved value again whenever that changes.
export function CommitInput({ value, on_commit, onBlur, onKeyDown, ...rest }: CommitInputProps) {
  return (
    <input
      {...rest}
      key={String(value)}
      defaultValue={value}
      onBlur={(event) => { onBlur?.(event); on_commit(event); }}
      onKeyDown={(event) => { onKeyDown?.(event); if (event.key === "Enter") event.currentTarget.blur(); }}
    />
  );
}

interface NumberFieldProps {
  label: string;
  value: number | null;
  // Gets null when the field is emptied, and the value kept within min and max.
  on_change: (value: number | null) => void;
  min?: number;
  max?: number;
  // How far the buttons and arrow keys move it; 1 unless set.
  step?: number;
  // The number's unit, such as "kg", spelled out after the stepper ("kilograms") in a box as wide as the stepper where
  // the field fills its column; with units and on_unit_change it is the one picked from a dropdown in the same place.
  unit?: string;
  units?: readonly string[];
  on_unit_change?: (unit: string) => void;
  // Only the field, named by label, such as inside a table row.
  bare?: boolean;
  // What 0 means, such as "Off" or "Never", shown in the field in place of the digit; typing the word or 0 gives 0.
  zero_word?: string;
}

// The digits a number without a max is given room for.
const unbounded_digits = 4;

// The characters a number field has room for: the longest number its min, max and step allow, or its zero word if longer.
export function number_field_chars({ min, max, step = 1, zero_word }: { min?: number; max?: number; step?: number; zero_word?: string }): number {
  const decimals = (String(step).split(".")[1] ?? "").length;
  const whole = (bound: number | undefined) => (bound === undefined ? unbounded_digits : String(Math.trunc(Math.abs(bound))).length + (bound < 0 ? 1 : 0));
  const digits = Math.max(whole(max), min !== undefined && min < 0 ? whole(min) : 1) + (decimals ? decimals + 1 : 0);
  return Math.max(digits, zero_word?.length ?? 0);
}

function round_to_step(value: number, step: number): number {
  const decimals = (String(step).split(".")[1] ?? "").length;
  return Number(value.toFixed(decimals));
}

// A number typed with a phone's number keys or moved by a step with the − and + buttons or the arrow keys; it saves once left or on Enter.
export function NumberField({ label, value, on_change, min, max, step = 1, unit, units, on_unit_change, bare = false, zero_word }: NumberFieldProps) {
  const clamp = (next: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next));

  function commit(text: string): void {
    const trimmed = text.trim().replace(",", ".");
    if (trimmed === "") return on_change(null);
    if (zero_word !== undefined && trimmed.toLowerCase() === zero_word.toLowerCase()) return on_change(clamp(0));
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) on_change(clamp(parsed));
  }

  function nudge(direction: 1 | -1): void {
    on_change(clamp(round_to_step((value ?? min ?? 0) + direction * step, step)));
  }

  function keyed(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter") event.currentTarget.blur();
    else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      nudge(event.key === "ArrowUp" ? 1 : -1);
    }
  }

  // The field's width, on the outermost box so the sheet can size the control by it; a unit word is hidden while the zero word shows.
  const width = { "--number-chars": number_field_chars({ min, max, step, zero_word }) } as CSSProperties;
  const showing_zero_word = value === 0 && zero_word !== undefined;
  const choosing = units !== undefined && units.length > 1 && on_unit_change !== undefined;
  const unit_part = choosing ? (
    <Select label={`${label} in`} bare options={units.map((each): [string, string] => [each, unit_name(each)])} value={unit ?? units[0]!} on_change={on_unit_change} />
  ) : unit ? (
    <span className="joined-text unit" title={unit} aria-hidden={showing_zero_word || undefined}>{unit_name(unit)}</span>
  ) : null;
  const stepper = (
    <div className="number-field-inputs" style={unit_part ? undefined : width}>
      <button type="button" aria-label={`Less ${label.toLowerCase()}`} disabled={value !== null && min !== undefined && value <= min} onClick={() => nudge(-1)}>−</button>
      <input
        key={String(value)}
        type="text"
        inputMode="decimal"
        aria-label={label}
        style={{ minWidth: "calc(var(--number-chars, 5) * 1ch + 1.5rem)" }}
        defaultValue={showing_zero_word ? zero_word : (value ?? "")}
        onBlur={(event) => commit(event.currentTarget.value)}
        onKeyDown={keyed}
      />
      <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value !== null && max !== undefined && value >= max} onClick={() => nudge(1)}>+</button>
    </div>
  );
  const inputs = unit_part ? <div className={showing_zero_word && !choosing ? "joined number-unit zero-word" : "joined number-unit"} style={width}>{stepper}{unit_part}</div> : stepper;
  if (bare) return inputs;
  return (
    <div className="field number-field">
      <span className="field-label">{label}</span>
      {inputs}
    </div>
  );
}

interface DateTimeFieldProps {
  label: string;
  // A local day such as "2026-06-10", or a day and time such as "2026-06-10T09:30".
  value: string | null;
  on_change: (value: string | null) => void;
  // Whether a time input appears once a day is set.
  allow_time?: boolean;
}

// A local date with an optional time and a clear button; clearing the date clears the time.
export function DateTimeField({ label, value, on_change, allow_time = true }: DateTimeFieldProps) {
  const [day = "", time = ""] = (value ?? "").split("T");
  const join = (next_day: string, next_time: string) => on_change(next_day ? (next_time && allow_time ? `${next_day}T${next_time}` : next_day) : null);

  return (
    <div className="field date-time-field">
      <span className="field-label">{label}</span>
      <div className="date-time-inputs">
        <input type="date" aria-label={`${label} date`} value={day} onChange={(event) => join(event.currentTarget.value, time)} />
        {day && allow_time && <input type="time" aria-label={`${label} time`} value={time} onChange={(event) => join(day, event.currentTarget.value)} />}
        {day && <button type="button" className="icon remove" aria-label={`Clear ${label.toLowerCase()} date`} onClick={() => on_change(null)}>×</button>}
      </div>
    </div>
  );
}

interface PeriodStepperProps {
  label: string;
  // A day steps "2026-06-10" a day at a time, a week its Monday "2026-06-08" a week at a time, a month "2026-06" a month at a time.
  period: "day" | "week" | "month";
  value: string;
  on_change: (value: string) => void;
  // The clock Today or This month goes back to; the device's own unless set.
  now?: Date;
  locale?: string;
}

// A day, week or month stepped back and forward, picked from the calendar, or brought back to the current one, named in words beside.
export function PeriodStepper({ label, period, value, on_change, now, locale }: PeriodStepperProps) {
  const current = period === "day" ? today(now) : period === "week" ? this_week(now) : this_month(now);
  const shift = (steps: number) => on_change(period === "day" ? shift_day(value, steps) : period === "week" ? shift_day(value, steps * 7) : shift_month(value, steps));
  // A week is picked as any of its days.
  const pick = (text: string) => {
    if (period === "month" ? is_month(text) : is_day(text)) on_change(period === "week" ? week_of(text) : text);
  };
  const back = period === "day" ? "Today" : period === "week" ? "This week" : "This month";
  // On the current day the button already says Today, so the label names the date instead.
  const words = period === "day" ? (value === current ? format_day(value, locale) : relative_day_label(value, now, locale)) : period === "week" ? format_week(value, locale) : format_month(value, locale);

  return (
    <div className="stepper" role="group" aria-label={label}>
      <div className="date-time-inputs">
        <button type="button" aria-label={`Previous ${period}`} onClick={() => shift(-1)}>‹</button>
        <input type={period === "month" ? "month" : "date"} aria-label={`Pick a ${period}`} value={value} onChange={(event) => pick(event.currentTarget.value)} />
        <button type="button" aria-label={`Next ${period}`} onClick={() => shift(1)}>›</button>
      </div>
      <button type="button" disabled={value === current} onClick={() => on_change(current)}>{back}</button>
      <span className="muted">{words}</span>
    </div>
  );
}

interface PathInputProps {
  label: string;
  value: string;
  on_change: (value: string) => void;
  // Opens the app's file or folder picker and gives back the path chosen, or null when the user cancelled; without it,
  // such as in a browser that cannot reach the daemon's files, the path is only typed.
  pick?: (current: string) => Promise<string | null>;
  placeholder?: string;
  disabled?: boolean;
  browse_label?: string;
}

// A path typed by hand or picked through a Browse button, when the app has a picker.
export function PathInput({ label, value, on_change, pick, placeholder, disabled = false, browse_label = "Browse…" }: PathInputProps) {
  const [picking, set_picking] = useState(false);

  async function browse(): Promise<void> {
    if (!pick) return;
    set_picking(true);
    try {
      const chosen = await pick(value);
      if (chosen !== null) on_change(chosen);
    } finally {
      set_picking(false);
    }
  }

  return (
    <span className="path-row">
      <input type="text" aria-label={label} spellCheck={false} placeholder={placeholder} disabled={disabled} value={value} onChange={(event) => on_change(event.currentTarget.value)} />
      {pick && <button type="button" disabled={disabled || picking} onClick={() => void browse()}>{browse_label}</button>}
    </span>
  );
}

// ── Pickers ──────────────────────────────────────────────────────────────────

interface ColorPickerProps {
  label: string;
  value: string | null;
  swatches: string[];
  on_change: (color: string | null) => void;
  // Whether a No colour choice comes first.
  allow_none?: boolean;
}

// Swatches, a None choice, and the system colour chooser for any other colour.
export function ColorPicker({ label, value, swatches, on_change, allow_none = true }: ColorPickerProps) {
  const is_swatch = value !== null && swatches.some((swatch) => swatch.toLowerCase() === value.toLowerCase());
  const custom = value !== null && !is_swatch;

  return (
    <div className="color-picker" role="radiogroup" aria-label={label}>
      {allow_none && <button type="button" role="radio" className="color-swatch none" aria-checked={value === null} aria-label="No colour" onClick={() => on_change(null)} />}
      {swatches.map((swatch) => (
        <button
          key={swatch}
          type="button"
          role="radio"
          className="color-swatch"
          style={{ "--swatch-color": swatch } as CSSProperties}
          aria-checked={value !== null && swatch.toLowerCase() === value.toLowerCase()}
          aria-label={swatch}
          title={swatch}
          onClick={() => on_change(swatch)}
        />
      ))}
      <input type="color" className={custom ? "color-custom chosen" : "color-custom"} aria-label="Other colour" value={value ?? "#888888"} onChange={(event) => on_change(event.currentTarget.value)} />
    </div>
  );
}

interface TreeSelectProps<Item extends TreeItem> {
  label: string;
  items: Item[];
  name_of: (item: Item) => string;
  // The chosen item's id, or "" for the blank choice.
  value: string;
  blank_label: string;
  // Shown greyed, keeping their children in place.
  disabled_ids?: readonly string[];
  on_change: (id: string) => void;
  // A TreePicker that narrows the tree as it is typed into, for a long tree, in place of the native select; the blank choice is its first row.
  searchable?: boolean;
}

// Chromium's customizable select draws an option's own markup; elsewhere, such as in Firefox, an option is plain text.
function can_style_options(): boolean {
  return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("appearance", "base-select");
}

// A select listing a tree indented, each choice's whole path on hover and, where options can be styled, in the closed select.
export function TreeSelect<Item extends TreeItem>({ label, items, name_of, value, blank_label, disabled_ids = [], on_change, searchable = false }: TreeSelectProps<Item>) {
  if (searchable) {
    return <TreePicker label={label} items={items} name_of={name_of} value={value} placeholder={blank_label} blank_label={blank_label} disabled_ids={disabled_ids} on_change={on_change} />;
  }
  const depth_of = (item: Item) => path_names(item, items, name_of).length - 1;
  const path_of = (item: Item) => path_names(item, items, name_of).join(" › ");
  const chosen = items.find((item) => item.id === value);
  const styled = can_style_options();

  // Where options are plain text, the name is indented with spaces that do not collapse.
  const option_content = (item: Item) =>
    styled ? (
      <>
        <span className="tree-option-name">{name_of(item)}</span>
        <span className="tree-option-path">{path_of(item)}</span>
      </>
    ) : (
      `${"\u00a0\u00a0\u00a0".repeat(depth_of(item))}${name_of(item)}`
    );

  // The open list indents each name by its depth, and the closed face shows the picked choice's whole path.
  return (
    <select className="tree-select" aria-label={label} value={value} title={chosen ? path_of(chosen) : undefined} onChange={(event) => on_change(event.currentTarget.value)}>
      {styled && <button type="button">{createElement("selectedcontent")}</button>}
      <option value="">{blank_label}</option>
      {in_tree_order(items).map((item) => (
        <option key={item.id} value={item.id} disabled={disabled_ids.includes(item.id)} title={path_of(item)} style={{ "--depth": depth_of(item) } as CSSProperties}>
          {option_content(item)}
        </option>
      ))}
    </select>
  );
}

interface TreePickerProps<Item extends TreeItem> {
  label: string;
  items: Item[];
  name_of: (item: Item) => string;
  // The chosen item's id, or "" for none.
  value: string;
  // Shown in the empty field while nothing is chosen, such as "Choose a task…".
  placeholder: string;
  // Shown greyed and passed over, keeping their children in place.
  disabled_ids?: readonly string[];
  // Ticked in the list, for a picker that keeps several, such as the tag picker; picking one hands it over again to take
  // it off, and the list stays open to pick more.
  checked_ids?: readonly string[];
  auto_focus?: boolean;
  on_change: (id: string) => void;
  // Offers the typed text as a new item when no name matches it exactly, such as a new category.
  on_create?: (text: string) => void;
  create_label?: (text: string) => string;
  // A first row that picks "", such as "None", shown while nothing is typed or its label holds the text.
  blank_label?: string;
  // Items drawn as headings over the items inside them, such as a select's option groups: never picked, and never matched by their own names.
  heading_ids?: readonly string[];
  id?: string;
  disabled?: boolean;
}

interface TreePickerRow<Item> {
  item: Item;
  depth: number;
  // False for a parent shown only to place a match under it.
  is_match: boolean;
}

// The items whose names hold the search, in tree order with the parents above them.
function tree_picker_rows<Item extends TreeItem>(items: Item[], name_of: (item: Item) => string, search: string, heading_ids: readonly string[] = []): TreePickerRow<Item>[] {
  const words = search.trim().toLocaleLowerCase();
  const item_by_id = new Map(items.map((item) => [item.id, item]));
  const matched_ids = new Set(items.filter((item) => !heading_ids.includes(item.id) && name_of(item).toLocaleLowerCase().includes(words)).map((item) => item.id));
  const shown_ids = new Set(matched_ids);

  for (const id of matched_ids) {
    let parent_id = item_by_id.get(id)!.parent_id;
    while (parent_id !== null && item_by_id.has(parent_id) && !shown_ids.has(parent_id)) {
      shown_ids.add(parent_id);
      parent_id = item_by_id.get(parent_id)!.parent_id;
    }
  }

  return in_tree_order(items)
    .filter((item) => shown_ids.has(item.id))
    .map((item) => ({ item, depth: path_names(item, items, name_of).length - 1, is_match: matched_ids.has(item.id) }));
}

// Stand for the new item and the blank choice among the ids, which no real id is.
const create_id = "\u0000new";
const blank_id = "\u0000blank";

// A search field over a tree: typing narrows the indented list to matching names under their parents, and arrows and Enter pick one.
export function TreePicker<Item extends TreeItem>({
  label,
  items,
  name_of,
  value,
  placeholder,
  disabled_ids = [],
  checked_ids,
  auto_focus,
  on_change,
  on_create,
  create_label = (text) => `Add "${text}"`,
  blank_label,
  heading_ids = [],
  id,
  disabled = false,
}: TreePickerProps<Item>) {
  const list_id = useId();
  const anchor_name = `--tree-picker-${list_id.replace(/[^\w-]/g, "")}`;
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // The text typed since the field took focus, or null while the list is closed.
  const [search, set_search] = useState<string | null>(null);
  const [active_id, set_active_id] = useState("");

  const path_of = (item: Item) => path_names(item, items, name_of).join(" › ");
  const chosen = items.find((item) => item.id === value);
  const is_open = search !== null;
  const rows = is_open ? tree_picker_rows(items, name_of, search, heading_ids) : [];
  const can_pick = (row: TreePickerRow<Item>) => row.is_match && !disabled_ids.includes(row.item.id);
  const typed = search?.trim() ?? "";
  const can_create = on_create !== undefined && typed !== "" && !items.some((item) => !heading_ids.includes(item.id) && name_of(item).toLocaleLowerCase() === typed.toLocaleLowerCase());
  const shows_blank = is_open && blank_label !== undefined && blank_label.toLocaleLowerCase().includes(typed.toLocaleLowerCase());
  // The ids the arrows step through: the blank choice first, the new item last.
  const pickable = [...(shows_blank ? [blank_id] : []), ...rows.filter(can_pick).map((row) => row.item.id), ...(can_create ? [create_id] : [])];
  const chosen_id = value === "" ? blank_id : value;
  const active = pickable.find((each) => each === active_id) ?? pickable.find((each) => each === chosen_id) ?? pickable.find((each) => each !== blank_id) ?? pickable[0];
  const option_id = (each: string) => `${list_id}-${each === create_id ? "new" : each === blank_id ? "blank" : each}`;

  // The list hangs below the field in the top layer, so a dialog around it does not cut it off.
  useLayoutEffect(() => {
    if (!is_open || !field.current || !list.current) return;
    field.current.style.setProperty("anchor-name", anchor_name);
    list.current.style.setProperty("position-anchor", anchor_name);
    list.current.showPopover();
  }, [is_open]);

  useEffect(() => {
    if (active !== undefined) document.getElementById(option_id(active))?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  function open(): void {
    set_search("");
    set_active_id("");
  }

  function pick(picked: string): void {
    if (checked_ids && picked !== create_id) {
      set_search("");
      set_active_id(picked);
      on_change(picked);
      return;
    }
    set_search(null);
    if (picked === create_id) on_create?.(typed);
    else on_change(picked === blank_id ? "" : picked);
  }

  function key_down(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!is_open) return open();
      if (pickable.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const index = active === undefined ? -1 : pickable.indexOf(active);
      set_active_id(pickable[(index + step + pickable.length) % pickable.length]!);
      return;
    }
    if (event.key === "Enter" && is_open) {
      event.preventDefault();
      if (active !== undefined) pick(active);
      return;
    }
    if (event.key === "Escape" && is_open) {
      event.preventDefault();
      event.stopPropagation();
      set_search(null);
    }
  }

  // The closed field shows the chosen path; the open one searches, with that path left as its placeholder.
  return (
    <div className="tree-picker">
      <input
        ref={field}
        id={id}
        disabled={disabled}
        type="text"
        role="combobox"
        className="tree-picker-field"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={is_open}
        aria-controls={list_id}
        aria-activedescendant={active !== undefined ? option_id(active) : undefined}
        value={search ?? (chosen ? path_of(chosen) : "")}
        placeholder={chosen ? path_of(chosen) : placeholder}
        title={chosen ? path_of(chosen) : undefined}
        autoFocus={auto_focus}
        autoComplete="off"
        onFocus={open}
        onClick={() => !is_open && open()}
        onBlur={() => set_search(null)}
        onChange={(event) => {
          set_search(event.currentTarget.value);
          set_active_id("");
        }}
        onKeyDown={key_down}
      />
      {is_open && (
        <ul ref={list} id={list_id} popover="manual" role="listbox" aria-label={label} aria-multiselectable={checked_ids ? true : undefined} className={checked_ids ? "menu tree-picker-list checkable" : "menu tree-picker-list"}>
          {shows_blank && (
            <li
              id={option_id(blank_id)}
              role="option"
              className={value === "" ? "menu-item tree-picker-blank chosen" : "menu-item tree-picker-blank"}
              aria-selected={active === blank_id}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(blank_id);
              }}
            >
              {blank_label}
            </li>
          )}
          {rows.length === 0 && !can_create && !shows_blank && <li className="tree-picker-empty">No matches</li>}
          {rows.map((row) => heading_ids.includes(row.item.id) ? (
            <li key={row.item.id} role="presentation" className="tree-picker-heading" style={{ "--depth": row.depth } as CSSProperties}>
              {name_of(row.item)}
            </li>
          ) : (
            <li
              key={row.item.id}
              id={option_id(row.item.id)}
              role="option"
              className={row.item.id === value ? "menu-item chosen" : "menu-item"}
              aria-selected={row.item.id === active}
              aria-checked={checked_ids ? checked_ids.includes(row.item.id) : undefined}
              aria-disabled={can_pick(row) ? undefined : true}
              title={path_of(row.item)}
              style={{ "--depth": row.depth } as CSSProperties}
              onMouseDown={(event) => {
                event.preventDefault();
                if (can_pick(row)) pick(row.item.id);
              }}
            >
              {checked_ids && <input type="checkbox" className="menu-check" checked={checked_ids.includes(row.item.id)} readOnly tabIndex={-1} aria-hidden="true" />}
              {name_of(row.item)}
            </li>
          ))}
          {can_create && (
            <li
              id={option_id(create_id)}
              role="option"
              className="menu-item"
              aria-selected={active === create_id}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(create_id);
              }}
            >
              {create_label(typed)}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

// A button that asks for a file and hands over its text and its name; its picker is hidden, so it never takes focus or scrolls the page to where it sits.
export function FileButton({ label, accept, on_text, picker_label, disabled }: { label: ReactNode; accept: string; on_text: (text: string, name: string) => void; picker_label?: string; disabled?: boolean }) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={picker} type="file" accept={accept} hidden aria-label={picker_label ?? (typeof label === "string" ? label : "Pick a file")} onChange={(event) => { const name = event.currentTarget.files?.[0]?.name ?? ""; void read_picked(event).then((text) => { if (text !== null) on_text(text, name); }); }} />
      <button type="button" disabled={disabled} onClick={() => picker.current?.click()}>{label}</button>
    </>
  );
}
