---
title: The app's schema
description: Every key of the one define_app object, its entities, field types, commands, pages, widgets and functions, with what each means and its default.
sidebar:
  order: 1.6
---

Every key an app's `define_app` object takes, with its default. [An app as one object](./manifest.md) introduces the
object and shows how it is built; this page is for looking things up. A test in X-App fails when a key is added or
removed and this page is not, and TypeScript reports a wrong key, field, event or page name in the app itself.

A key marked **required** has no default. Every other key may be left out.

## A full example

A small app that uses most parts, in one file:

```tsx
// src/app.tsx
import { define_app } from "@x-tech-laboratories/x-app";

import { Week } from "./week.tsx";

export default define_app({
  id: "x-chores",
  name: "X-Chores",
  description: "Chores and who does them",
  summary: "Serves X-Chores as a web app and syncs its devices.",
  instructions: "X-Chores holds chores, each in a room. Start with list_chores.",
  data_name: "chores",
  ports: { server: 7850, sync: 27851 },
  server_example: "https://chores.example.org",

  entities: {
    room: {
      label: "Room",
      add_with: ["name"],
      order: "name",
      fields: { name: { type: "text", required: true, title: true, hint: "The room's name." } },
    },
    chore: {
      label: "Chore",
      add_with: ["title"],
      body: "notes",
      order: "due, title",
      fields: {
        title: { type: "text", required: true, title: true, hint: "What to do." },
        room_id: { type: "link", to: "rooms", nullable: true, label: "Room", hint: "The room it is in." },
        effort: { type: "choice", options: ["small", "large"], hint: "How much work it is." },
        due: { type: "date", nullable: true, hint: "The day it is due." },
        done: { type: "boolean", hint: "Whether it is done." },
        notes: { type: "markdown", hint: "How to do it." },
      },
    },
    // Part of its chore: kept in the chore's history and deleted with it.
    step: {
      label: "Step",
      add_with: ["chore_id", "text"],
      part_of: "chore_id",
      fields: {
        chore_id: { type: "link", to: "chores", on_delete: "cascade", label: "Chore", hint: "The chore it is a step of." },
        text: { type: "text", required: true, title: true, hint: "The step." },
      },
    },
  },

  commands: (command) => ({
    finish_chore: command({
      does: "Marks a chore done.",
      takes: { id: "text" },
      run: ({ entities }, { id }) => entities.chore.update(id, { done: true }),
    }),
  }),

  pages: {
    chores: { label: "Chores", shows: "chore" },
    week: { label: "Week", shows: "week", contained: true },
    rooms: { label: "Rooms", shows: "room" },
    history: { label: "History", shows: "history" },
  },

  widgets: {
    due: {
      name: "Due chores",
      shows: "chore",
      fields: ["title", "due"],
      filter: { field: "done", op: "is", value: 0 },
      sort: [{ field: "due" }],
      limit: 8,
      sizes: ["medium", "tall"],
      places: ["sidebar", "home_screen"],
    },
  },

  daemon: {
    schedules: {
      tidy: { cron: "0 3 * * *", run: ({ entities }) => entities.chore.list({ done: 1 }).forEach((chore) => entities.chore.remove(chore.id)) },
    },
    on: {
      "chore.changed": ({ notify }, chore) => {
        if (chore.done) notify({ kind: "chore_done", key: chore.id, title: "Chore done", body: chore.title, url: "" });
      },
    },
  },

  web: {
    views: { week: ({ commands }) => <Week load={commands.list_chores} finish={commands.finish_chore} /> },
    shortcuts: { "mod+n": ({ open }) => open("chores") },
  },

  dev: { seed: ({ commands }) => void commands.add_chore("Water the plants") },
});
```

## Who the app is

| Key | What it says | Default |
| --- | --- | --- |
| `id` | Such as `x-notes`. It names the app's links, files, folder and variables. | **required** |
| `name` | Such as `X-Notes`. | **required** |
| `description` | One line on what the app is, for menus and packages. | **required** |
| `summary` | One sentence for the server's `--help`. | **required** |
| `instructions` | What an MCP client is told first. | **required** |
| `data_name` | The data in plain words, such as "notes", used in Sync and Backups. | **required** |
| `ports` | `server`, the web server's; `sync`, the one other devices sync on, from 10000 to 32767; `mcp`, the desktop's own MCP endpoint, for an app that has one. | **required** |
| `server_example` | A server address shown as an example. | **required** |

The other names come from the id. An app older than the one object gives the names it already uses:

| Key | What it says | Default for `x-notes` |
| --- | --- | --- |
| `env_prefix` | The start of its environment variables. | `X_NOTES` |
| `database_file` | The database's file name. | `notes.db` |
| `backup_prefix` | The start of each backup's name. | `notes` |
| `link_scheme` | The scheme of its links. | `x-notes` |
| `migrations_owner` | The name `migrations/` is counted under in the database. | `notes` |

## Entities

`entities` holds each kind of entity under its name in calls. `chore` gives `list_chores`, `get_chore`, `add_chore`,
`update_chore` and `remove_chore` (and `move_chore` where it is [kept in an order](#entities-kept-in-an-order)), the synced table `chores`, a history, the [item calls](./items.md) other programs
read, and a page and widgets that can show it.

| Key | What it says | Default |
| --- | --- | --- |
| `label` | Its name on screen, such as `Chore`. | **required** |
| `plural_label` | The plural on screen. | The usual English ending |
| `plural` | The plural in calls. | The name and an `s` |
| `table` | Its table. | `plural` |
| `fields` | Its [fields](#fields), by key. Every record also has an `id`, unless the entity has a `key`. | **required** |
| `add_with` | The fields `add_` takes, in order. Every `required` field is among them. | None |
| `order` | How `list_` orders them, as SQL; or the field holding each record's place, which [keeps them in an order](#entities-kept-in-an-order). | `id` |
| `body` | The text field that is its content, for search and snippets. A `single` record needs one. | None |
| `single` | The app keeps only one, there from the start. It has `get_` and `update_` alone, and no field may be `required`. | `false` |
| `part_of` | The link field naming the entity [it is part of](#entities-that-are-part-of-another). | None |
| `calls` | The calls the page and other programs may make, out of `list`, `get`, `add`, `update` and `remove`, and `move` for an entity [kept in an order](#entities-kept-in-an-order). The app's own commands may make every one. | All it has |
| `aliases` | Older names of its calls, kept for other programs, such as `{ delete_chore: "remove" }`. | None |
| `must_exist` | `update_` and `remove_` refuse an id no record has, with `No chore <id>` as `get_` does. Without it they do nothing for such an id. A `single` record, which is always there, cannot ask for it. | `false` |
| `given_id` | `add_` takes the record's id from its caller, as its first value before those of `add_with`, where it otherwise makes one: `add_chore("bins", "Take out the bins")`. It refuses an id that is not text or is blank, with `Chore needs an id`, and one a record already has, with `There is already a chore bins`, so it never writes over a record. The record takes its place in an order or a tree as any other. The page has no Add button and no adding link for such an entity, since a form has no id to give: a command of the app adds its records. A `single` record, which is never added, cannot ask for it. | `false` |
| `key` | The fields that form the record's key, one or more, in place of the generated `id`: `key: ["chore_id", "tag"]`. The table has no `id` column, and its primary key is these fields' columns in this order (one field: that column's primary key), which `create_sql`, `schema_problems` and `drizzle_table` agree on, so a table an app already keeps under such a key is adopted as it is. `get_`, `update_` and `remove_` take the key's values in its order where they otherwise take an id, and `add_` takes them first, before the values of `add_with`, which names none of them: `add_chore_tag("c1", "garden", "a note")`. `add_` gives back nothing, refuses a key value that is missing or blank, with `Chore tag needs its tag`, and a key a record already has, with `There is already a chore tag c1/garden`, so it never writes over a record. With a key of several fields it also refuses a text value of the key that contains `/`, with `Tag cannot contain /, which separates the values of a chore tag's key`, since sync names a record by its key values joined with `/`; a key of one field takes any text. `update_` refuses a field of the key, with `Tag is not changed this way`: a record is given another key by removing it and adding it again. An entity whose fields are all part of its key has no `update_`. A key field is `text`, `integer`, `link` or `choice`, not `nullable`, and may itself be named `id`. Sync exchanges the records by the same key. Refused with a `key`: `given_id`, `history: true`, `item: true`, `single`, `part_of`, a `tree` link, an `order` naming a place field (so no `move_`), and any link, of this entity or another, to its table, since a link holds one id. Such an entity is kept in no history and is no item, has no events (`on` takes no `<record>.changed` or `<record>.removed` for it), and no page or widget may show it, except a page drawn by a view of the app's own under its name: the app reads and writes it through its calls and commands. `entity_migration` writes no step that gives an entity a key or another key: that migration is written by hand. | None |
| `indexes` | Named indexes on its columns, such as `{ chores_by_due: ["due"] }`. | None |
| `history_name` | Its history's name in the database, where an older version chose another. | `<name>_history` |
| `history` | Set `false` to omit this record from automatic item history. | `true` |
| `history_name_of` | Custom display title for a history version snapshot. | The title field |
| `history_summary` | Custom one-line summary for a history version snapshot. | Clipped body |
| `item` | Set `false` to omit this record from cross-app `search_items` / `list_item_kinds`. | `true` |
| `item_fields` | Custom cross-app item fields (`title`, `snippet`, `status`, `detail`) for a row or snapshot. | Title and body |

`npm run db:generate` writes a migration after a change to the fields; see [Migrations](./entities.md#migrations).

### Fields

| Key | What it says | Default |
| --- | --- | --- |
| `type` | One of the [types](#field-types) below. | **required** |
| `hint` | What it holds, in words a person or a model reads. The API describes it by this. | **required** |
| `label` | Its name on screen. | Its key in sentence case |
| `title` | It names the record, on screen and in history. | `false` |
| `required` | Every record is given a value when it is added; `add_with` must name it. | `false` |
| `default` | The column's default. | The type's own |
| `nullable` | A `date` or `link` may be empty, which reads as null. | `false` |
| `options` | The values a `choice` takes. `add_` and `update_` refuse any other, with `Effort must be one of small, large, not "huge"`, and where the options are written out in the declaration the field has them as its type in the calls, `"small" \| "large"`, instead of `string`. | **required** for a `choice` |
| `places` | A `money` field's decimal places, a number or a function of the database. | 2 |
| `to` | The table a `link` points at. | **required** for a `link` a page picks |
| `must_exist` | The record a `link` names must be there when it is written. | `false` |
| `on_delete` | `"cascade"` deletes the record along with the one its `link` names. | Left as it is |
| `tree` | The record a `link` names is the one this record sits under, which makes the entity [a tree](#entities-kept-in-an-order). The link is `nullable` and points at the entity's own table. | `false` |
| `placeholder` | What the empty text of a `single` record shows, such as "Write anything". | None |
| `synced_file` | Marks a text column that holds a `synced_files` SHA-256 hash so `referenced` collects it automatically. | `false` |
| `column` | Its column, where that is not its key. | Its key |
| `writable` | `false` refuses it in `update_` and leaves it off forms, for a field only a command writes. | `true` |
| `not_blank` | A `text` or `markdown` field loses the spaces around it, and `add_` and `update_` refuse one left empty, with `Name cannot be empty`. The field must be in `add_with`, unless it is `nullable` or has a `default`, since `add_` would store it empty. A `single` record, saved as it is typed, cannot have one. | `false` |
| `created` | A `text` field holds the time the record was added, as ISO 8601 text such as `2027-01-01T12:00:00.000Z`. `add_` sets it and cannot take it, `update_` refuses it, and it is left off forms. It may be `required` without being in `add_with`. A single record, which is never added, cannot have one. | `false` |
| `changed` | A `text` field holds the time the record was last changed, as ISO 8601 text. `add_` sets it, to the same instant as a `created` field, and so does every `update_` that writes a field; one that is refused, or that changes nothing because it gives no field the record takes, leaves it. Neither takes a value for it: `add_` cannot have it in `add_with`, `update_` refuses it, and it is left off forms. `move_` does not set it, since a move changes a record's place and not the record; an `update_` that takes a tree's records along to another scope sets it on each of them. It may be `required` without being in `add_with`. Not together with `created`, `not_blank` or `blank_as_null`. | `false` |
| `parsed` | `list_` and `get_` give a `boolean` as `true` or `false` and a `json` as the value its text holds, such as a list, and `add_`, `update_` and the filter of `list_` take the same. The column is stored as before. Without it they give 1 or 0 and the text. | `false` |
| `blank_as_null` | A `nullable` `text` or `markdown` field loses the spaces around it, and one left empty is stored as `null`, by `add_` and `update_`. Not together with `not_blank`. A `single` record, saved as it is typed, cannot have one. | `false` |
| `check` | A `parsed` `json` field's shape, as a function that tells whether a value has it, such as `(value): value is Rule => ...`. `add_` and `update_` refuse a value it turns down, with `Not a rule: <the value>`, and the field has that type in the calls instead of `unknown`. `list_` and `get_` give `null` in place of a stored value that does not fit, or the field's `default` where it is not `nullable`. A check that throws turns the value down, and the refusal shows no more than the value's first 200 characters. A `default` the check turns down is refused when the entity is declared, and so is a field that is not `nullable` whose check turns down `[]`, what it starts as, and that gives no `default` that fits: a read never gives another shape. | none |

An entity has none of these unless it says so, and its table is the same either way. A tag group and its tags, kept in
an order, use all of them together:

```ts
tag_group: {
  label: "Tag group",
  add_with: ["name", "is_rule", "is_single_choice"],
  order: "position",
  must_exist: true,
  fields: {
    name: { type: "text", required: true, not_blank: true, title: true, hint: "What the group is called." },
    is_rule: { type: "boolean", parsed: true, hint: "Whether its tags are given by rules." },
    is_single_choice: { type: "boolean", parsed: true, hint: "Whether a thing takes only one of its tags." },
    position: { type: "integer", writable: false, hint: "Its place among the groups." },
    created_at: { type: "text", required: true, created: true, hint: "When it was added." },
  },
},
tag: {
  label: "Tag",
  add_with: ["group_id", "name", "parent_id", "rule"],
  order: "position",
  must_exist: true,
  fields: {
    group_id: { type: "link", to: "tag_groups", on_delete: "cascade", must_exist: true, hint: "The group it is in." },
    parent_id: { type: "link", to: "tags", nullable: true, tree: true, hint: "The tag it sits under." },
    name: { type: "text", required: true, not_blank: true, title: true, hint: "What the tag is called." },
    color: { type: "text", nullable: true, blank_as_null: true, hint: "Its colour, when it has one." },
    rule: { type: "json", nullable: true, parsed: true, check: is_rule, hint: "The rule that gives the tag, when it has one." },
    position: { type: "integer", writable: false, hint: "Its place among the tags beside it." },
    created_at: { type: "text", required: true, created: true, hint: "When it was added." },
  },
},
```

`add_tag(group_id, " Invoices ", null, { all: [] })` stores the name `Invoices`, the rule as JSON text and the time, and
`get_tag` gives the rule back as `{ all: [] }`. `update_tag(id, { color: "  " })` stores the colour as `null`. A `parsed` `json` field always holds JSON, so a text given to it is
stored as a JSON string, and `null` is taken only when the field is `nullable`. Text in the column that is not JSON is
given as it is. The `check` here, `is_rule`, is `(value: unknown): value is Rule`, so `get_tag` gives the rule as a
`Rule | null` and `add_tag` refuses `{ any: 1 }` with `Not a rule: {"any":1}`; a library's schema
serves through its own test, such as `(value): value is Rule => rule_schema.safeParse(value).success`. A widget filters and sorts such a field by what is stored: 1 or 0, and the JSON text.

### Field types

| Type | Holds | Reads as | Default | On a page |
| --- | --- | --- | --- | --- |
| `text` | One line of text | string | Empty | Text box, column |
| `markdown` | Long text | string | Empty | Rich text at the form's end, no column |
| `number` | Any number | number | 0 | Number box, column |
| `integer` | A whole number | number | 0 | Number box, column |
| `money` | An amount, rounded to `places` | number | 0 | Number box, column |
| `boolean` | Yes or no; written as `true` or `false` | 1 or 0 | 0 | Switch in the form and the table |
| `date` | A day, `2026-12-27` | string or null | None | Date box, column |
| `link` | Another record's id | string or null | None | A choice of the records it points at |
| `choice` | One of `options` | one of `options` | The first option | A choice, column |
| `json` | Text holding JSON, such as a list | string | `[]` | Not shown |

A value a field does not take is refused by `add_` and left out by `update_`, except one that is not among a
`choice`'s options, which `update_` refuses too. A `date` or `link` that is not `nullable` and has no `default` must be
in `add_with`.

### Entities that are part of another

A chore's steps are records of their own, with their own table and calls, but a person thinks of them as the chore.
`part_of` names the link that says so, which must have `on_delete: "cascade"`:

- Adding, changing or removing a step makes a version of its chore. Restoring one brings back the chore and its steps.
- A step has no history of its own, and other programs find the chore, not the step.
- A part may have parts of its own, such as a workout's exercises and their sets.
- Events come under the part's own name: `step.changed`, not `chore.changed`.

A record that links to its own table with `on_delete: "cascade"`, such as a budget line under another line, is deleted
with the one above it and restored with it too. That needs no `part_of`.

A table with no `id` of its own, such as one that only joins two others, is not a record. Keep it in a
[feature](#moving-an-older-app).

### Entities kept in an order

An entity is kept in an order when `order` names one field that holds each record's place: an `integer` or `number`
with `writable: false`. A link with `tree: true` makes it a tree as well:

```ts
step: {
  label: "Step",
  add_with: ["chore_id", "title"],
  order: "position",
  fields: {
    chore_id: { type: "link", to: "chores", on_delete: "cascade", hint: "The chore it is a step of." },
    title: { type: "text", required: true, title: true, hint: "What to do." },
    parent_id: { type: "link", to: "steps", nullable: true, tree: true, hint: "The step it sits under." },
    position: { type: "integer", writable: false, hint: "Its place among the steps beside it." },
  },
},
```

- A record has its place among those of its scope: the records with the same `tree` link and the same links with
  `on_delete: "cascade"`. Here that is the steps of one chore under one step.
- `add_step` puts a step last in its scope, and cannot take `position`.
- `list_steps` gives them by place, then by id where two devices gave two steps the same place. With no filter it
  sorts by place alone, so the steps of every scope come mixed: give the scope's links, such as
  `{ chore_id, parent_id }`, to read one scope in its order.
- `move_step(id, position, parent_id)` gives a step another place. Places count from 0, and the others are numbered
  again with no gaps. With no `position`, `null` or one past the end, it goes last. `parent_id` is there only for a
  tree: it puts the step under another first, or at the top level with `null`, and both scopes are numbered again.
- `update_step` with another `chore_id` or `parent_id` puts the step last where it lands and closes the gap it leaves.
- A step cannot go under itself or under one below it, and the step it goes under must exist. `move_step` and
  `update_step` both refuse it.
- The step it goes under must be in the same scope but for the `tree` link: here, a step of the same chore. `add_step`,
  `move_step` and `update_step` all refuse another.
- `update_step` with another `chore_id` takes the steps under it along, at every depth, in one step. The step itself
  goes to the top level unless the same call gives it a `parent_id` of that chore.
- `remove_step` removes the steps under it too, at every depth, in one step and each as a removal of its own, so
  history, sync and what cascades from each see every one. The steps beside it keep their places, with a gap until the
  next `move_step`. An id no step has removes nothing, unless the entity is `must_exist`, which refuses it.
- On screen, the move a [`Tree`](./lists.md) hands over carries `place`, the whole place among the records it lands
  beside, next to its sort key `position`: `move_step(id, move.place, move.parent_id)`.

A `tree` link alone, with no such `order`, still refuses a cycle and a parent of another scope, and still takes the
records under one along. An `order` naming a place field that is writable is
plain SQL: the entity has no `move_` and `add_` leaves the place at its default.

## Commands

`commands` is a function given `command`, which makes each call: `commands: (command) => ({ finish_chore: command({ … }) })`.

| Key | What it says | Default |
| --- | --- | --- |
| `does` | What it does, in words a person or a model reads before using it. | **required** |
| `takes` | Its arguments: a kind, or `{ type, hint, optional }`. | None |
| `destructive` | It deletes or overwrites data, so an MCP client asks first. | `false` |
| `page_only` | Only the user may make it, at the app's own page. | `false` |
| `run` | The function, given `{ database, entities }` and the arguments as one object. | **required** |

An argument's kinds are `text`, `number`, `integer`, `boolean`, `date` and `json`. A command whose name starts with
`list_`, `get_`, `search_`, `lookup_` or `export_` only reads; any other is a write, kept in history and told to every
page. It cannot take the name of a call its entities offer, but may take one an entity's `calls` leaves out.

## Pages

`pages` lists the sidebar's rows in order, each under the first part of its route: `chores` is `#/chores`.

| Key | What it says | Default |
| --- | --- | --- |
| `label` | Its name in the sidebar and as its heading. | **required** |
| `shows` | A record's name, `"history"` for the latest changes to every record, or one of `web.views`. | **required** |
| `subtitle` | A line under the heading, on a record's page and the history's. | None |
| `icon` | Its row's icon. Once one page has one, give every page one. | None |
| `in_sidebar` | `false` for a page reached only by its route. | `true` |
| `active_as` | The page whose row lights up while this one is open. | Itself |
| `contained` | Only the page scrolls, not the window, for a page that fills it. | `true` for a `single` record |

A record's page is its table, with a form to add and edit, search, each row's history and deleting it. It offers only
what the record's `calls` allow. A `single` record's page is its text, saving itself.

## Widgets

`widgets` holds each [widget](./widgets.md) under its id.

| Key | What it says | Default |
| --- | --- | --- |
| `name` | What the user picks it by. | **required** |
| `sizes` | Out of `small`, `medium`, `tall` and `fill`, the usual one first. | **required** |
| `places` | Out of `sidebar`, `lock_screen`, `glass` and `home_screen`. | **required** |
| `lock_screen` | `"safe"` when it shows nothing private; the lock screen needs it. | Not on the lock screen |
| `shows` | The record it shows, which `home_screen` needs. One without is drawn by `web.widget_views`. | None |
| `fields` | The fields shown, in order. | All that show |
| `filter` | Which records, such as `{ field: "done", op: "is", value: 0 }`. | All |
| `sort` | Their order, such as `[{ field: "due", descending: true }]`. | The record's own |
| `limit` | How many at most. | All |
| `empty` | What it says with nothing to show. | The field's `placeholder` for a `single` record |

## The daemon and the server

`daemon` runs wherever the app's daemon does: on a computer, on a phone and in the web server. `server` takes the same
parts and runs in the web server alone, beside `daemon`'s.

| Key | What it says |
| --- | --- |
| `schedules` | Work done over and over, each by its name. |
| `on` | Functions run after a change, by event: `<record>.changed` is given the record, `<record>.removed` its id. An entity with a `key` has no events. |
| `services` | Work that runs as long as the host does. Each starts with it and may give back a function that stops it, or its hooks. |
| `tables` | What answers the app's `host_tables`, by name. |
| `routes` | The app's own [routes](./services-and-jobs.md) beside its calls. Only one of `daemon` and `server` may have them. |

A schedule says one of `every` and `cron`:

| Key | What it says |
| --- | --- |
| `every` | How long between runs, such as `15m`. The first is as the daemon starts. |
| `cron` | A cron expression, such as `0 3 * * *`. |
| `run` | The function. |

A service that does more than stop gives back an object with any of these, and the host waits for each:

| Key | What it does |
| --- | --- |
| `stop` | Stops it as the host stops. |
| `before_restore` | Runs before a restore replaces the database, such as to finish writing. One that throws refuses the restore: the data stays as it was, and `after_restore` does not run. |
| `after_restore` | Runs after the database reopens on the restored copy. |

Every one of these functions is given:

| Key | What it is |
| --- | --- |
| `host` | `"desktop"` for a computer's or a phone's own daemon, `"server"` for the web server. |
| `commands` | Every call the app answers. The app's own commands take one object of arguments. |
| `entities` | The same calls by entity, such as `entities.chore.update(id, { done: true })`. |
| `calls_as` | `commands` and `entities` again, made as another caller: `calls_as("engine")` for the app's own assistant or background work. The ones above are made as the page. |
| `notify`, `withdraw` | Shows a [notification](./notifications.md), and takes one back by its key. |
| `context` | The rest of what the host gives, its [`HostContext`](./services-and-jobs.md). |

## The page

`web` holds what only the page runs.

| Key | What it says |
| --- | --- |
| `views` | The app's own components by name, for what no record's page shows. Each is given the page's tools and the route's parts after its page. |
| `page_parts` | [More of a page](#more-of-a-page) by its id, for what takes a function. |
| `shortcuts` | Functions by their keys, such as `"mod+n"`, or `{ run, label, group, when, over_overlays, keep_default }`. |
| `link_adds` | How [links that add something](./items.md#links) add what X-App's own do not, by kind. |
| `widget_views` | What draws each widget that shows no record. |
| `use_chrome` | A hook for what the app shows around its pages, such as a tree in the sidebar or a side pane. |
| `default_page` | The page an empty route opens. The first page unless set. |
| `default_page_setting` | A setting naming that page, so the user picks it. |
| `general_settings` | The app's own sections under Settings, General. |
| `settings_categories` | Settings categories of the app's own. |
| `brand_icon` | The icon the sidebar and sign-in show; `icon.svg` unless set. |
| `plugins` | The app's [plugins](./plugins.md) host, for the Plugins section of Settings. |
| `remote_access_reach` | What other devices can do once let connect, for the switch's hint. |
| `exports_secrets` | Offers "Include keys and tokens" when settings are exported. |
| `history_hint` | What the History setting's hint says is kept. |

Views and shortcuts are given `commands` and `entities`, whose calls answer with a promise here, and `open(route)`.

### More of a page

What a page says with a function goes in `web.page_parts`, by the page's id, so that no other host's build carries it:

| Key | What it says |
| --- | --- |
| `use_badge` | A hook giving what its row shows beside its label, such as how many wait. |
| `children` | Its own pages, as rows folding open under it: `[{ id, label }]`. |
| `use_items` | A hook giving its items as such rows, such as each device. |
| `title` | The window's title for the route's parts, such as "Job 12". |
| `view_key` | What names one view among the route's parts, so moving between parts that share it keeps its state. |
| `settings` | Its sections on the Settings page. |
| `dashboard` | [Dashboards](./pages.md) each person arranges on it. |

## The desktop, Android and packages

`desktop` is the window and the tray; see [The desktop](./the-desktop.md).

| Key | What it says |
| --- | --- |
| `default_size`, `min_size` | The window's sizes, `{ width, height }`. The default may be a function of the screen's free area. |
| `external_schemes` | Links the window hands to other apps, with their colon, such as `"steam:"`. |
| `tray` | A function giving the tray's own rows and tooltip. |
| `route_of_link` | The page a link opens, where that is not the link's own path. |
| `daemon_env` | More of the daemon's environment. |

`android` is the phone app's; see [The phone](./the-phone.md).

| Key | What it says | Default |
| --- | --- | --- |
| `app_id` | Android's application id. | `com.xtechlaboratories.<id without hyphens>` |
| `min_runtime_version` | The oldest X-Tech Node runtime it runs on, by its version code. | 14 |
| `handlers` | The app's own Java handlers for the daemon's bridge. | None |
| `permissions` | Android permissions it asks for. | None |
| `components` | Components added to Android's manifest. | None |
| `shared_text` | Where [text from other apps](./the-phone.md#text-from-other-apps) goes, such as `{ entity: "note", field: "title" }`, or `false` to take none. | The first page's entity that one text is enough to add |

`package` is for the Linux packages and Nix:

| Key | What it says | Default |
| --- | --- | --- |
| `categories` | freedesktop.org categories, such as `["Office"]`. | `Utility` |
| `flatpak_permissions` | What else the Flatpak may reach, such as `"--socket=pulseaudio"`. | None |
| `launcher_actions` | What a right click on the app's icon offers, such as `[{ label: "Inbox", opens: "inbox" }]`. | The first five pages in the sidebar |
| `nix` | More of what X-App's `nix/lib.nix` reads, below. | None |

`package.nix` is copied into `app.json` as it is. Its keys are listed at the top of
[`nix/lib.nix`](https://github.com/x-tech-laboratories/X-App/blob/main/nix/lib.nix), such as
`desktop_path: ["libnotify", "mpv"]`, the nixpkgs programs the desktop app runs, `native_modules: ["better-sqlite3"]`,
`state_name` for a server whose data folder has an older name, and `x_de: true` for
[the package X-DE loads](./the-desktop.md#inside-x-de).

## Security and development

| Key | What it says |
| --- | --- |
| `security` | `images_from`, other sites the page may show pictures from, such as `["https:"]`; and `headers`, the server's own [headers](./the-server.md) where that is not enough. |
| `dev` | `seed`, a function that fills a new development database, given `commands` and `database`; and `server_config`, the server's config keys beside its database and backups folder, which [`x-app dev server`](./manifest.md#the-servers-config) runs with. |

## Other options

These work as they did in the older `define_app`, each covered by its guide.

| Key | What it says | Guide |
| --- | --- | --- |
| `settings` | The app's settings, by key. | [Settings](./settings.md) |
| `settings_descriptions` | What each settings call says of itself to other programs. | [Settings](./settings.md) |
| `setting_key_example` | A setting's key as an example, for the same. | [Settings](./settings.md) |
| `settings_knows` | Whether an import takes a key that has no setting declared. | [Settings](./settings.md) |
| `icon_count` | The call whose answer is the [count on the app's icon](./notifications.md#a-count-on-the-apps-icon). | [Notifications](./notifications.md) |
| `desktop_settings` | The desktop app's own switches, kept on the computer. | [Settings](./settings.md) |
| `synced_theme` | Deprecated: every app that syncs has a synced theme; kept by an app whose devices already shared one. | [Settings](./settings.md) |
| `sync` | `false` for an app whose one server is the only copy of its data. | [Sync](./sync.md) |
| `synced_files` | Files kept beside the database that travel with sync. | [Sync](./sync.md) |
| `require_peer_schema` | Refuses to sync with a device too old to say which migrations it has run. | [Sync](./sync.md) |
| `history_days` | Days of history kept until the user chooses; 365. | [History](./history-backups-transfer.md) |
| `backup_suffix` | The end of each backup's name; `.db`. | [History](./history-backups-transfer.md) |
| `transfer_plugins` | The import and export formats the app ships. | [History](./history-backups-transfer.md) |
| `tools` | What MCP offers in place of the page's calls. | [Calls](./calls.md) |
| `mcp_listing` | Whether MCP lists every call, `"all"`, or a search over them, `"search"`, which is the default. | [Calls](./calls.md) |
| `page_only_refusal` | What a program is told when it makes a `page_only` call. | [Calls](./calls.md) |
| `host_tables` | Tables of calls the hosts answer themselves; `daemon.tables` and `server.tables` answer them. | [Services](./services-and-jobs.md) |
| `outside` | Outside sites the page may reach. | [Other services](./other-services.md) |
| `plugin_kinds` | The app's own kinds of plugin. | [Plugins](./plugins.md) |
| `plugin_manifests` | The manifests of the plugins it ships. | [Plugins](./plugins.md) |
| `remote_access` | Offers "Let other devices connect" on the desktop. | [The desktop](./the-desktop.md) |
| `account_prefs` | The preferences each person keeps on the server. | [The server](./the-server.md) |
| `token_prefix` | The start of the server's access tokens; `xt`. | [The server](./the-server.md) |
| `token_scopes` | Deprecated: use a token's grants. | [The server](./the-server.md) |
| `declared_tokens` | Tokens a server's config declares. | [The server](./the-server.md) |
| `permission_scopes` | Parts of each permission domain granted apart. | [The server](./the-server.md) |
| `upgrade_layout` | Brings a database an older version laid out its own way in line, before any migration. | [Moving an older app](#moving-an-older-app) |

## Moving an older app

`features` takes parts written with `define_feature`, as they are, so an app moves onto the object at once and turns
them into `entities` and `commands` one at a time. [The guide](./manifest.md#moving-an-app-onto-it) has the steps. For
data already on people's devices:

- **Names.** `table`, `column`, `plural` and `aliases` keep an entity on the table and the calls it has.
- **Migrations.** `migrations_owner` is the id of the feature the entities were, so its released steps count as run.
- **History.** `history_name` keeps the versions a device holds. Versions kept by `item_history_feature`, or by an
  entity with `history: true`, are read as they are. `extra_history_kinds` merges non-`id` tables (such as date- or
  key-keyed tables) alongside manifest entities, and `history_item_id_description` customises the `item_id` parameter
  description. An app that shaped its versions itself with `create_history` keeps that feature.
- **The phone.** Data an older version kept in its page moves to the daemon by itself; see
  [The phone](./the-phone.md#data-an-older-version-kept-in-the-page).
- **Older layouts.** `upgrade_layout` is `{ needed, run }`, each given the open database. The database is backed up
  first. This is also where settings an older version kept elsewhere are moved.

Two options have no place here, since the app runs its own daemon on the desktop and the phone alike: `desktop` as
`"portal"` and `phone`.

## Modules

- `@x-tech-laboratories/x-app` (`app/manifest`)
- `entity`: `EntityField`, `FieldType`
