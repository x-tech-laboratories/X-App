---
title: Entities and tables
description: The tables an app keeps, their migrations, records described as data, typed queries and ids every device can make.
sidebar:
  order: 3
---

An app keeps its data in one SQLite database, the same on the server, the desktop daemon and the phone. It describes
each table once, as an entity: a record described as data, from which X-App makes the table, its migrations, its calls
and their descriptions. A table that is no record of its own, such as one that joins two others, is a Drizzle table. An
app writes no SQL by hand, apart from a migration that only moves data; what neither can express is added to X-App.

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

## Records in the app's object

A new app describes its records under `records` in its one object, and X-App makes the entity, the table, the feature
and the history from each. [The app's schema](./schema.md#records) lists what a record and its fields say. The rest of
this page is what lies under that: entities and features written by hand, for an app not yet one object, and queries
and ids for any app.

## An entity

`define_entity` describes one kind of record:

```ts
import { define_entity } from "@x-tech-laboratories/x-app/entity";
import { drizzle_table } from "@x-tech-laboratories/x-app/entity_drizzle";

export const note_entity = define_entity({
  name: "note",
  plural: "notes",
  label: "Note",
  table: "notes",
  fields: { title: { type: "text", required: true, title: true, hint: "The note's title." } },
  add_with: ["title"],
  order: "title",
});

// The table drizzle-kit writes the migrations from; `npm run db:generate` after a change to the fields above.
export const notes = drizzle_table(note_entity);
```

From the description it gives:

- **The calls**: `list_notes(where?)`, `get_note(id)`, `add_note(title)`, `update_note(id, changes)` and
  `remove_note(id)`, in `methods`, and their descriptions for other programs in `api`. `add_` makes the id with
  `crypto.randomUUID()`. `update_` writes only the fields it is given, so two devices changing different fields of
  one record both keep theirs. A value a field does not take is refused by `add_` and left out by `update_`.
- **The synced table**, `synced_table`, keyed by `id`.
- **Its history** with `history: true`, as `history`, keeping every version of each record.
- `label_of(key)`, `title_of(row)` and `plural_label` for showing records.

A feature is then put together from those parts, with the migrations made from the entity ([below](#migrations)):

```ts
export const notes_feature = define_feature({
  id: "notes",
  migrations: migrations.map((migration) => migration.statements),
  tables: [note_entity.synced_table],
  methods: note_entity.methods,
  api: note_entity.api,
});
```

With `history: true` the feature also takes `histories: [note_entity.history!]`.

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

A one-object app marks such a record `single`. A feature of its own that keeps one record, such as a scratchpad, describes
it with `single_entity_feature` and gets the whole feature: the table, `get_<name>()`, `update_<name>(changes)`, the history calls and the item calls.

```ts
// schema.ts
export const pad = {
  table: "pads",
  fields: { text: { type: "markdown", hint: "What is written on the pad, as Markdown." } },
} as const;

export const pads = drizzle_table(pad);

// pad.ts
export const pad_feature = single_entity_feature({
  ...pad,
  name: "pad",
  label: "Pad",
  text_field: "text",
  migrations: migrations.map((migration) => migration.statements),
  link_scheme: "x-pad",
});
```

Its row has the record's name as its id on every device. The first change makes it, so a new device's empty record never
syncs over a filled one; until then `get_` gives each field's default, and no field can be `required`. Its page is
`text_page` from `app/web/text_page` ([Pages](./pages.md#a-page-that-is-one-text)), and its `entity` is what a
[widget](./pages.md#widgets-for-sidebars-home-screens-and-glass) shows.

`update_<name>(changes, typed_on, save_id)` is for a save nobody is typing for, such as another try. Both arguments after the
changes may be left out.

- `typed_on` lists the hashes (`text_hash` from `text_index`) of the texts the new body was written on. When the record's body
  is another text by then, nothing is changed and the call is refused (`is_changed_since_typed` from `typed_on` tells that
  refusal, a 409 over HTTP, and `refused_over` the hash of the text it was refused over). When it is the new text already,
  only the other fields given are changed.
- `save_id` is a name of the save's own, the same on every try and at most 100 characters long. The store remembers the last
  10,000 it made, in a table of its own that it makes when it opens and that never syncs. A save it has made is neither made
  again nor refused, whatever the text is since, even one it was typed on that somebody put back. So a try whose answer was
  lost, or that arrives late, does no harm. The same id with other changes is refused with 400.

Both are for a page. They are marked `unlisted` in the call's spec, so neither MCP nor the OpenAPI document offers them.

A server older than these ignores them when they are given in order. Give them by name to be refused instead:
`update_pad(by_name({ changes, typed_on, save_id }))`, with `by_name` from `api_spec`, which any call of a page takes.

## Migrations

drizzle-kit writes an app's migrations, and they are committed with the change that made them. After changing a
record's fields, run:

```sh
npm run db:generate
```

In a one-object app this is `x-app db`: it writes what changed in `records` as a new folder under `migrations/`, holding
the SQL and a snapshot of the tables, and each build reads that folder. Run with nothing changed, it writes nothing,
which shows that the records and their migrations match.

An app not yet one object has a `drizzle.config.ts` and a `schema.ts` for each feature, and `x-app-bundle-migrations`
turns the folders into the `migrations/index.ts` that the server, the desktop app and the phone's page all import.

- A released migration is never edited: devices that already ran it will not run it again. Sync compares the steps each
  device has run and refuses to trade changes until both have run the same ones.
- A new `required` field, or a link or date that is not `nullable`, needs a value for the records already there: give it
  a `default`, or make it `nullable`.
- A migration that only moves data is written by hand, in the file `npx drizzle-kit generate --custom --config
  out/entries/drizzle.config.ts` makes for it after a run of `x-app db`. An app not yet one object names the feature's own
  `drizzle.config.ts`.
- `schema_problems(database)` lists any difference between a live table and its entity.

An app whose released steps are SQL in its code keeps them as they are and puts the generated ones after them, or, when
drizzle-kit's first migration makes the very same tables, puts that in the first step's place: devices that ran the old
step count it as run.

## Typed queries with Drizzle

An app that wants typed queries builds them from `drizzle`, which re-exports Drizzle's schema builders and query
operators so the app never imports Drizzle itself. `drizzle_of(database)` gives the queries on a connection, running
synchronously so they share its transactions and sync triggers. `synced_tables(tables, options)` reads the sync list
from the tables' primary keys.

`drizzle_table(entity)` is the entity's table for these queries too, each field the same column as the entity's SQL, so
there is one definition per table. Indexes go in `extra`. From X-Fitness:

```ts
import { index } from "@x-tech-laboratories/x-app/drizzle";
import { drizzle_table } from "@x-tech-laboratories/x-app/entity_drizzle";

export const body_photos = drizzle_table(body_photo_entity, { extra: (table) => [index("body_photos_by_date").on(table.date)] });
```

A `link` with `on_delete: "cascade"` names its target column in `references`.
Outside a feature, `migrate_drizzle(database, owner, migrations)` runs a bundled list of migrations.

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
