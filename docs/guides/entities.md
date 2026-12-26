---
title: Entities and tables
description: The tables an app keeps, their migrations, records described as data, typed queries and ids every device can make.
sidebar:
  order: 3
---

An app keeps its data in one SQLite database, the same on the server, the desktop daemon and the phone. It describes
each table once: as plain SQL migrations, or as an entity, a record described as data from which X-App makes the
table, its calls and their descriptions. Drizzle adds typed queries on top for an app that wants them.

## The connection

Every store call takes a `SqlDatabase` first: `exec`, `prepare` and `close`, the part of a synchronous SQLite
connection that Node's `node:sqlite` and SQLite compiled to WebAssembly both have. So one store's code runs on every
host. `sql` also gives:

- `migrate(database, steps, { owner })`: runs each step once, in order, each in its own transaction. A step is a
  statement, a list of statements, or a function given the database. With an `owner` the version is kept in its own
  row of `schema_versions`; X-App passes each feature's `id`.
- `in_transaction(database, work)`: runs the work as one transaction, rolled back if it throws.
- `tidy_database(database)`: refreshes the query planner's statistics and rewrites the file smaller once a tenth of it
  is empty. The base app runs it on opening, after a restore and daily.

## Tables written as SQL

The feature `x-app-new` writes keeps its table as a migration and names it as synced:

```ts
migrations: ["CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)"],
tables: [{ name: "notes", key_columns: ["id"] }],
```

A later change is a new step at the end of the list. A released step is never edited: devices that already ran it will
not run it again. Sync compares the steps each device has run and refuses to trade changes until both have run the
same ones.

## An entity

`define_entity` describes one kind of record. The same notes table as an entity:

```ts
import { define_entity, item_text_fields } from "@x-tech-laboratories/x-app/entity";

export const note_entity = define_entity({
  name: "note",
  plural: "notes",
  label: "Note",
  table: "notes",
  fields: {
    title: { type: "text", required: true, title: true, hint: "The note's title." },
  },
  add_with: ["title"],
  order: "title",
  history: true,
});
```

Its `create_sql` makes the same table the example feature already made, `notes` with `id TEXT PRIMARY KEY` and
`title TEXT NOT NULL`, so the entity adopts that table as it is. `schema_problems(database)` lists any difference between the
live table and the entity; none means they match.

From the description it gives:

- **The calls**: `list_notes(where?)`, `get_note(id)`, `add_note(title)`, `update_note(id, changes)` and
  `remove_note(id)`, in `methods`, and their descriptions for other programs in `api`. `add_` makes the id with
  `crypto.randomUUID()`. `update_` writes only the fields it is given, so two devices changing different fields of
  one record both keep theirs. A value a field does not take is refused by `add_` and left out by `update_`.
- **The synced table**, `synced_table`, keyed by `id`.
- **Its history** with `history: true`, as `history`, keeping every version of each record.
- `label_of(key)`, `title_of(row)` and `plural_label` for showing records.

A feature is then put together from those parts:

```ts
export const notes_feature = define_feature({
  id: "notes",
  migrations: ["CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)"],
  tables: [note_entity.synced_table],
  histories: note_entity.history ? [note_entity.history] : [],
  methods: note_entity.methods,
  api: note_entity.api,
});
```

### Fields

Each field has a `type` and a `hint`, which the API's descriptions use. The types are `text`, `markdown`, `number`,
`integer`, `money`, `boolean`, `date`, `link`, `choice` and `json`; each is stored as a fixed column type, and a test in
X-App freezes that SQL so a new X-App never changes an app's schema.

| Option | What it does |
| --- | --- |
| `required` | Stored `NOT NULL` with no default; `add_with` must then include it. |
| `default` | The column's default in place of the type's own (empty text, 0, the first choice, `[]` for json). |
| `nullable` | A `date` or `link` with no value is null. |
| `options` | The values a `choice` takes, the first being the default. |
| `to`, `must_exist`, `on_delete: "cascade"` | A `link`'s table, whether the record must exist, and deleting with it. |
| `places` | A `money` field's decimal places, fixed or read from the database. |
| `title` | The field that names a record. |
| `label`, `column`, `writable: false` | Its name on screen, its column when that differs, and refusing it in `update_`. |

`item_text_fields(subject)` gives an item its standard `description` (one line) and `notes` (Markdown) fields.

### The entity's choices

- `calls`: only some of the five calls, such as `["remove"]` where the app's own call adds records under rules of its own.
- `aliases`: older names of the calls kept working, such as `{ delete_note: "remove" }`.
- `plural_label`: the plural on screen where the usual English endings get it wrong.

### The one record

An app or a feature that keeps a single record, such as a scratchpad, describes it with `single_entity_feature` and gets
the whole feature: the table, `get_<name>()`, `update_<name>(changes)`, the history calls and the item calls.

```ts
export const pad_feature = single_entity_feature({
  name: "pad",
  label: "Pad",
  table: "pads",
  fields: { text: { type: "markdown", hint: "What is written on the pad, as Markdown." } },
  text_field: "text",
  migrations: ["CREATE TABLE pads (id TEXT PRIMARY KEY, text TEXT NOT NULL DEFAULT '')"],
  link_scheme: "x-pad",
});
```

Its row has the record's name as its id on every device. The first change makes it, so a new device's empty record never
syncs over a filled one; until then `get_` gives each field's default, and no field can be `required`. Its page is
`text_page` from `app/web/text_page` ([Pages](./pages.md#a-page-that-is-one-text)), and its `entity` is what a
[widget](./pages.md#widgets-for-sidebars-home-screens-and-glass) shows.

### Adding a field

`entity_migration(before, after)` writes the step that adds new fields, as `ALTER TABLE ... ADD COLUMN`. It is run at
development time and its output committed as a new step, like a hand-written one. A removed, renamed or retyped field,
or a new `NOT NULL` field with no default, is refused: that step is written by hand.

## Typed queries with Drizzle

An app that wants typed queries builds them from `drizzle`, which re-exports Drizzle's schema builders and query
operators so the app never imports Drizzle itself. `drizzle_of(database)` gives the queries on a connection, running
synchronously so they share its transactions and sync triggers. `synced_tables(tables, options)` reads the sync list
from the tables' primary keys.

`entity_drizzle` keeps one definition per table: `drizzle_table(entity)` is the entity's table for Drizzle, each field
the same column as the entity's SQL. From X-Fitness:

```ts
import { index } from "@x-tech-laboratories/x-app/drizzle";
import { drizzle_table } from "@x-tech-laboratories/x-app/entity_drizzle";

export const body_photos = drizzle_table(body_photo_entity, { extra: (table) => [index("body_photos_by_date").on(table.date)] });
```

A `link` with `on_delete: "cascade"` names its target column in `references`. drizzle-kit writes the migrations from
these tables; `x-app-bundle-migrations <folder>` turns its migration folders into an `index.ts`, and
`migrate_drizzle(database, owner, migrations)` runs them.

## Ids every device can make

A random id suits a record one person adds. A row two devices may make at once, such as a genre that a scan meets on
a laptop and on the server before they sync, needs the same id on both, or sync keeps two rows that clash on their
natural key. `derived_id(kind, ...parts)` gives that id: a UUID worked out from the kind and the parts, the same on
every device, which sits beside random ids in the same column.

```ts
import { derived_id } from "@x-tech-laboratories/x-app/derived_ids";

const id = derived_id("genre", "Science fiction");
```

## Rules

The Application Standard's rules on entities and the tables they own are on
[Shared code](https://x-tech-laboratories.github.io/standards/application/shared-code/).

## Modules

- `sql`
- `entity`
- `entity_drizzle`
- `app/single_entity`
- `drizzle`
- `drizzle_migrations`
- `derived_ids`
- `app/define`
