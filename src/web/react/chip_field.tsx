// A list of short values, such as tags or muscles, as removable chips with a field under them that suggests more and
// an Add button beside it; the field takes free text as well as a suggestion. TagPicker does the same for items of a
// tree, such as nested categories: the chips sit in the field itself, each showing its whole path.

import { Fragment, useMemo, useState } from "react";
import { path_names, type TreeItem } from "../tree.ts";
import { Chip, Chips } from "./badges.tsx";
import { TreePicker } from "./controls.tsx";
import { ChevronRightIcon, Icon } from "./icons.tsx";
import { ComboField } from "./suggestions.tsx";

interface ChipFieldProps {
  label: string;
  values: string[];
  on_change: (values: string[]) => void;
  // Values to suggest; those already chosen are left out.
  suggestions: string[];
  // The text being typed, when the form keeps it, such as to save a value still in the field with with_draft; the
  // field keeps its own otherwise.
  draft?: string;
  on_draft?: (draft: string) => void;
  // false lists suggestions only once something is typed.
  list_on_focus?: boolean;
  placeholder?: string;
  add_label?: string;
  // Shown in place of the chips while there are none.
  empty_text?: string;
  // Lets a form's own <label htmlFor> name the field.
  id?: string;
}

export function ChipField({ label, values, on_change, suggestions, draft, on_draft, list_on_focus = true, placeholder, add_label = "Add", empty_text = "None.", id }: ChipFieldProps) {
  const [own_draft, set_own_draft] = useState("");
  const text = draft ?? own_draft;
  const set_text = (next: string) => (on_draft ? on_draft(next) : set_own_draft(next));
  const unused = useMemo(() => suggestions.filter((item) => !values.includes(item)), [suggestions, values]);

  const add = (value: string) => {
    const trimmed = value.trim();
    if (trimmed && !values.includes(trimmed)) on_change([...values, trimmed]);
    set_text("");
  };

  return (
    <div className="chip-field" role="group" aria-label={label}>
      <Chips>
        {values.length === 0 && <span className="muted small">{empty_text}</span>}
        {values.map((value) => (
          <Chip key={value} on_remove={() => on_change(values.filter((item) => item !== value))} remove_label={`Remove ${value}`}>
            {value}
          </Chip>
        ))}
      </Chips>
      <div className="chip-field-add">
        <ComboField id={id} label={label} value={text} options={unused} list_on_focus={list_on_focus} placeholder={placeholder} on_change={set_text} on_take={add} on_enter={() => add(text)} />
        <button type="button" disabled={!text.trim()} onClick={() => add(text)}>
          {add_label}
        </button>
      </div>
    </div>
  );
}

// The values with a draft still in the field taken in, such as when a form is saved before Add is pressed.
export function with_draft(values: string[], draft: string): string[] {
  const trimmed = draft.trim();
  return trimmed && !values.includes(trimmed) ? [...values, trimmed] : values;
}

// ── Trees ────────────────────────────────────────────────────────────────────

interface TagPickerProps<Item extends TreeItem> {
  label: string;
  items: Item[];
  name_of: (item: Item) => string;
  // An item's own colour for its chip, such as a tag's.
  color_of?: (item: Item) => string | undefined;
  // The chosen items' ids; a value naming no item, such as text still to be made into one, shows as it is.
  values: string[];
  on_change: (values: string[]) => void;
  placeholder?: string;
  // Lets the typed text be added as a value of its own when no name matches it.
  can_create?: boolean;
  // Lets a form's own <label htmlFor> name the field.
  id?: string;
}

// A chip's whole path, the parents fainter and parted by chevrons; screen readers hear "Parent › Name".
function TagPath({ names }: { names: string[] }) {
  return (
    <span className="tag-path">
      {names.map((name, index) => (
        <span key={index} className={index < names.length - 1 ? "tag-parent" : undefined}>
          {index > 0 && (
            <Fragment>
              <Icon icon={ChevronRightIcon} />
              <span className="visually-hidden"> › </span>
            </Fragment>
          )}
          {name}
        </span>
      ))}
    </span>
  );
}

// Chosen items of a tree, such as tags or nested categories, as chips inside one field box that is also the search:
// typing opens the tree below, where the chosen ones are ticked and a pick takes one on or off.
export function TagPicker<Item extends TreeItem>({ label, items, name_of, color_of, values, on_change, placeholder = "Add…", can_create = false, id }: TagPickerProps<Item>) {
  const item_by_id = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const names_of = (value: string) => {
    const item = item_by_id.get(value);
    return item ? path_names(item, items, name_of) : [value];
  };
  const toggle = (value: string) => on_change(values.includes(value) ? values.filter((each) => each !== value) : [...values, value]);
  const add = (value: string) => {
    if (value && !values.includes(value)) on_change([...values, value]);
  };

  return (
    <div className="tag-picker" role="group" aria-label={label}>
      <div className="tag-picker-box">
        {values.map((value) => {
          const item = item_by_id.get(value);
          const color = item && color_of ? color_of(item) : undefined;
          return (
            <Chip key={value} color={color} on_remove={() => on_change(values.filter((each) => each !== value))} remove_label={`Remove ${names_of(value).join(" › ")}`}>
              <TagPath names={names_of(value)} />
            </Chip>
          );
        })}
        <TreePicker id={id} label={label} items={items} name_of={name_of} value="" placeholder={values.length === 0 ? placeholder : ""} checked_ids={values} on_change={toggle} on_create={can_create ? add : undefined} />
      </div>
    </div>
  );
}

// The earlier name for TagPicker, kept for the apps that still use it.
export function TreeChipField<Item extends TreeItem>(props: TagPickerProps<Item> & { empty_text?: string }) {
  const { empty_text: _empty_text, ...rest } = props;
  return <TagPicker {...rest} />;
}
