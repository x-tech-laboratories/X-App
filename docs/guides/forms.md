---
title: Forms and settings
description: Forms written as a FormSpec, the field kinds, records as a table, an entity's default views and settings rows.
sidebar:
  order: 10
---

# Forms and settings

An X-app writes no form markup. A form is a `FormSpec`: sections of fields, each a key into the record and a kind.
X-App draws every field as a labelled row in card sections, with Save and Cancel. Settings work the same way: a
setting's spec says how it is shown, and `SettingRows` draws its rows. How forms and settings look and behave is set in
[UI design](../ui-design.md#forms-and-settings).

## A form from a spec

```ts
import { SpecDialog, type FormSpec } from "@x-tech-laboratories/x-app/web/react/spec_form";

interface Note {
  id: string;
  title: string;
  pinned: boolean;
  body: string;
}

const note_form: FormSpec<Note> = {
  sections: [
    { heading: null, fields: [
      { kind: "text", key: "title", label: "Title" },
      { kind: "switch", key: "pinned", label: "Pinned", hint: "Pinned notes stay at the top." },
    ] },
    { heading: "Text", fields: [{ kind: "notes", key: "body", label: "Text", alone: true, rich: true }] },
  ],
};

<SpecDialog title="Edit note" spec={note_form} initial={note} on_save={(saved) => calls().update_note(saved.id, saved)} on_cancel={close} />;
```

The form keeps the record while it is edited and merges each field's change into it. Save waits for `on_save`; while
that fails, the form stays open so the user can try again. `can_save` decides when Save is offered.

The same spec draws in four places:

- `SpecForm`: on a page, with Save and Cancel under it.
- `SpecDialog`: in a dialog, with Cancel and Save in its buttons, `actions` in its header and more `buttons` beside them.
- `SpecFields`: the sections alone, for a form the app holds itself.
- `SpecRecords`: a table of records shown as text, where a row opens the form (below).

## Field kinds

Every field takes `hint` (a line under the label) and `hidden` (a rule that leaves it out for some records). A value
marked "from the record" may be fixed or a function of the record as it stands.

- `text`: one line; `suggestions` (from the record) offers values while still taking any text typed.
- `date`: a day picked from a calendar; a cleared field is not taken, so the record always has a day.
- `notes`: longer text on a row of its own; `rows`, `alone` (the section heading names it), and `rich` for Markdown edited
  with formatting.
- `number`: a stepper with `min`, `max`, `step`, a `unit` or a list of `units` to pick from, `to_shown` and
  `to_stored` for a value shown in another unit, `blank` for what an emptied field stores, and `zero_word` such as "Off".
- `choice`: one of `options` as `[value, text]` pairs, or `groups` under headings, or a nested `tree`; `searchable`
  narrows a long list as it is typed into; `on_pick` changes more of the record than the value.
- `switch`: on or off.
- `tags`: items of a tree, such as tags, shown as chips; `can_create` takes new names, `color_of` colours each chip.
- `picture`: one picture; `read` turns the chosen file into the stored value, such as a shrunk data URL.
- `joined`: text, number and choice fields that make one value, drawn edge to edge in one row, such as an amount and
  its unit.
- `computed`: a read-only line worked out from the record; `tone: "bad"` makes it a warning.
- `lookup`: a search that fills the form in from what it finds; picking a result hands back the fields it fills.
- `table`: the record's list of sub-rows as a form table: + adds one, × removes one, grips move them. Its `columns` are
  text, date, number, choice, switch or computed fields; `row_form` opens a row too rich for a line in a dialog.
- `custom`: a control the app draws itself, given the record and a way to change it. Use it only where no kind fits.

A `FormSpec` may also carry a `footnote`, a small line under the sections, such as where looked-up data comes from.

## Records as a table

`SpecRecords` shows records as a table of text, one line per record, which fits on a phone. A click or the row's Edit
button opens the record's form in a dialog (`edit_mode: "modal"`, the default) or in place of the table
(`edit_mode: "inline"`, for an app's main records). `on_save` gets the record, the fields the user changed and
whether it is new. A switch column saves as soon as it is ticked. `new_row` gives the + button and the record it starts
from. `SpecTable` is the other way round: every cell is the field's control, edited in place.

Both stand on the table from the [lists](./lists.md) guide, so sorting, search, filters and grouping stay on.

## An entity's default views

An app that declares its records as an entity (see the guide on entities) gets their columns and form from the fields'
types. `entity_records` gives the columns, the form and the table's words in one call:

```ts
import { define_entity, type EntityRecord } from "@x-tech-laboratories/x-app/entity";
import { entity_records } from "@x-tech-laboratories/x-app/web/react/entity_views";
import { SpecRecords } from "@x-tech-laboratories/x-app/web/react/spec_form";

export const note_entity = define_entity({
  name: "note", plural: "notes", label: "Note", table: "notes",
  fields: {
    title: { type: "text", hint: "The note's title.", title: true },
    body: { type: "markdown", hint: "The note's text, in Markdown." },
  },
  add_with: ["title"],
  order: "title",
});
type Note = EntityRecord<typeof note_entity.fields>;

// Made once, so the columns stay the same array between draws.
const note_records = entity_records<Note>(note_entity);

<SpecRecords<Note>
  {...note_records}
  rows={notes}
  row_key={(note) => note.id}
  row_label={(note) => note.title}
  new_row={() => ({ id: "", title: "", body: "" })}
  on_save={(note, changes, adding) => (adding ? calls().add_note(note.title) : calls().update_note(note.id, changes))}
/>;
```

Each field type gets its kind: `text` and `date` as themselves, `number` and `integer` as `number` (`integer` with step
1), `money` as `number` with step 0.01, `choice` with its options, `boolean` as `switch`, and `markdown` as rich `notes`
under its own heading, on the form only. A `link` field shows only once the app gives its choices; `json` fields and
fields marked `writable: false` stay off. The words are "Notes" as the caption, "Add note" and "No notes yet".

To change a default, pass `fields` with the options to merge into a field, or `false` to leave it out, and `after` for
columns or fields placed after one. `entity_columns`, `entity_form_spec` and `entity_words` give each part alone.

## Settings rows

A setting declares how Settings shows it beside its default. `shown(label, control, hint)` writes the `show` part:

```ts
import { shown } from "@x-tech-laboratories/x-app/settings";

export const notes_settings = {
  "notes.sort": { default: "title", ...shown("Sort notes by", { kind: "segmented", choices: [{ value: "title", label: "Title" }, { value: "added", label: "Date added" }] }) },
  "notes.confirm_remove": { default: true, ...shown("Ask before removing a note", { kind: "switch" }) },
};
```

A feature lists these under `settings`. A page's `settings` then draws them by key:

```ts
import { SettingRows } from "@x-tech-laboratories/x-app/web/react/setting_rows";

settings: ({ settings, set_setting }) => [{
  id: "notes",
  heading: "Notes",
  content: <SettingRows specs={notes_settings} keys={["notes.sort", "notes.confirm_remove"]} settings={settings} set_setting={set_setting} />,
}],
```

The controls are `switch`, `select` (with `searchable`), `segmented` (two or three choices as a segmented button, more
as a select), `number` (bounds, `step`, `unit`, `zero_word`), `text`, `time` ("HH:MM") and `secret` (a key or token,
never shown again once set). Text and numbers save once the field is left. A failed save shows a toast and a switch
flips back. `enabled_when: { key }` greys a row out unless another setting holds a value.

`SettingRows` also takes `derive` (a row's label, hint, choices or unit worked out from the other settings), `load` (the
same, loaded from the app, such as a list of engines) and `on_change` (work done at once on the page beside saving).

Settings themselves, their sync and their export are covered in the settings guide. The Application Standard's rules on
settings are on its [data page](https://x-tech-laboratories.github.io/standards/application/data/).

## Modules

- `web/react/spec_form`: `FormSpec`, the field kinds, `SpecForm`, `SpecDialog`, `SpecFields`, `SpecRecords`, `SpecTable`
- `web/react/entity_views`: `entity_records`, `entity_columns`, `entity_form_spec`, `entity_words`
- `web/react/setting_rows`: `SettingRows`, `SecretRow`
- `settings`: `SettingSpec`, `SettingControl`, `shown`
- `web/react/forms`: the form buttons `SpecForm` and `SpecDialog` draw
- `web/react/layout`: `FormSection`, `FormRow`, `SettingRow`
