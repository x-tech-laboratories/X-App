# X-App as a low-code framework

This is the plan. What it has become is documented in [the app's schema](guides/schema.md).

X-App already runs an app everywhere from one `define_app`: the server, the desktop daemon and window, the phone, sync,
backups, accounts, MCP and the Shell. What an app still writes by hand is its data and its UI: the tables and their
migrations, the calls that change them, the lists, forms, filters and settings pages. This plan has X-App generate those
from a description of the app's data and settings, and consolidate the features the apps have each grown into one
version of each, so the apps look and behave alike and carry less code.

The examples it learns from are Frappe's DocTypes, NocoDB and Appsmith. It is not a move onto any of them: they are
server-centric and would drop local-first data, sync, the desktop and phone apps, host agents and MCP (see
[decisions](decisions.md#x-app-becomes-our-own-low-code-framework)).

## Why

The apps repeat the same shapes. X-Tasks has a 769-line `task_database.ts`, `TaskTable`, `TaskDetail`, `FilterDialog`,
a 1,248-line `SettingsPage` of hand-written rows and a 1,951-line `App.tsx`; the other apps have their own tables,
pickers, filters, category trees and settings pages. A layer that generates the common parts, and one version of each
shared feature, puts a fix in one place.

What it will not do is turn an app into declarations alone. Of X-Tasks' some forty calls, about six are plain field
setters; the rest are the app's own commands, such as `set_task_done` writing the completions log or `tag_task` keeping
one tag per group. About 220 lines of `task_database.ts` are released migrations, which stay. The saving in an app like
X-Tasks is its plumbing and its generic UI, not its domain.

## Which apps each layer reaches

| Layer | Apps |
| --- | --- |
| Entities and generated views | The apps that keep synced tables of their own records: X-Tasks, X-Budget, X-Fitness, X-Media-Tracker, X-Dev, CODEX and part of X-Control |
| Settings page, saved views, consolidated widgets and helpers | Every app on X-App, including X-Monitor, X-Nix, X-Backups, X-Stream, X-Chat and X-DE, which keep no synced entity tables |
| Escape hatches | Every app, for what does not fit |

X-Music is still on `@x-tech-laboratories/x-libs` 0.90 and moves onto X-App first.

## Consolidate and distil every generic feature

This is the plan's main aim (see [decisions](decisions.md#consolidate-and-distil-every-generic-feature)). The apps have
grown overlapping versions of the same things: tables, pickers, filters, category trees, caches, importers. Each version
has something the others lack. The framework keeps one version of each, distilled from all of them. The aim is less
code overall, not a framework that holds every app's code side by side.

- **Group by capability, not by app.** [The inventory](low-code-inventory.md) lists each capability once, such as
  "category tree" or "table with grouping", with every variant the apps and X-App have of it.
- **Compare the variants.** For each capability, a table of its variants against their behaviours (each marked used or
  unused by an app today), lines, tests, phone layout, whether their data is synced, and open defects. The best feature
  and the best design are taken from each comparison.
- **Start from the cleanest base.** The merged version starts from the variant with the cleanest data model and tests,
  not the one with the most features, and takes the others' behaviours onto it.
- **Combine what complements, choose only what conflicts.** Where variants do the same job in different ways that can
  live together, the merged version offers both. Only where two designs exclude each other does the comparison pick one.
  To keep this from bloating, each behaviour carried over must be one an app uses today. A behaviour is dropped only
  after the user has agreed to it: the consolidation lists what it would drop and asks first, and what was dropped is
  recorded in the inventory row.
- **Could another app ever use it.** Code belongs in X-App unless it will always be tied to one app's subject, judged
  piece by piece: the question is whether another app could ever use it, not how many use it today. A piece with one
  user names its expected next user in its README row. Where two or more apps have a variant, the variants are
  consolidated as below.
- **Distil before adding.** A capability goes into the framework only in its merged form, generalized from the app's own
  names, given its place in the metadata (a field type, a view, an action, a setting) where it has one, with tests and a
  README row.
- **Retire the losers.** The pull request that adds the merged version also moves at least two apps onto it and deletes
  their copies; the remaining apps get a dated row in the inventory. X-App's own superseded module goes at its next
  breaking release. A capability's row is closed only when no variant is left.
- **Measure net lines.** Each consolidation is judged by the lines it removes across all the repositories against what
  it adds to X-App. One that adds more than it removes fails, unless it fixes a defect named in its row.
- **Stateless first.** Widgets and helpers with no stored data move first. Anything whose data is stored or synced, such
  as rules, saved views or category trees, needs a migration of the users' data and moves later.
- **Integrations stay out of the core.** Clients of outside services (catalogues, backup tools, Bluetooth, registries)
  become their own packages under `packages/`, as the agent package is.
- X-App's open issues for shared pieces fold into the inventory as variants to compare.

### Example: a table column's filter

- X-Tasks gives each column its own filter (`filter_of` in `src/web/TaskTable.tsx`): a list of choices that fits the
  column, such as the tags of a group with Any and None, date ranges, durations or streaks, picked one at a time.
- X-Nix uses `DataTable`'s own filter: a search box that keeps the rows whose words in that column match what is typed.

Each lacks the other, and both are used. The merged filter has both, and its kind comes from the field type, so no app
writes one:

- a search box on top, which filters the rows by typed text at once and narrows the list below;
- the values present in the column below it, each with its count of rows, ticked to keep several at once, with Any and
  None (no value);
- the field type's own presets above the values where it has them, such as Today, This week or Overdue for a date and
  ranges for a number or a duration;
- every choice kept as a condition in the `filter` tree, so the column filters are part of a saved view and show as
  chips in `FilterStack`.

X-Tasks' `filter_of` and its `TableFilters`, and the typed-only filter in `DataTable`, then go.

## X-Tasks is the reference look

Every generated view, and every consolidated widget, looks and behaves as close to X-Tasks as it can (see
[decisions](decisions.md#x-tasks-is-the-reference-look)). X-Tasks' list view is the model for lists: its spacing,
padding, row layout, where the controls sit and how they are grouped. Other apps' lists, such as CODEX's, are judged
against it and move towards it, not the other way round.

- When a consolidation compares variants of a UI piece, X-Tasks' design is the base unless another variant does
  something X-Tasks lacks; that behaviour is added in X-Tasks' style.
- The look lives in Halon and X-App, not in X-Tasks, so every app gets it. The open X-Tasks look differences
  (an X-App issue) are part of this.
- The checklist a generated view passes before it replaces a hand-written one starts with a side-by-side screenshot
  against the same view in X-Tasks, at desktop and phone width.

## Definitions are code-first metadata

An app's entities, views and actions are plain data in its own repository, written in TypeScript next to the rest of its
code (see [decisions](decisions.md#app-definitions-are-code-first-metadata)):

- they are reviewed, versioned and released through pull requests and Nix like the rest of the app;
- X-App reads them when the app runs, with their types inferred from the definition, so the only generated files are
  migrations;
- a definition carries the version of the definition format it was written for.

Computed fields and triggers are code, so a later visual builder edits the plain parts and leaves those to the app. The
builder places no other constraint on today's design.

## Apps declare their UI; X-App draws it

When the work is done, no app builds its UI in JSX. An app hands X-App data: specs that say which components a page
holds and the data matrices they show, the way a low-code framework's app is a set of definitions. X-App draws every
form, list, dialog, dashboard and settings page from them, with one look (Halon) and one behaviour (X-App's widgets).
What an app still writes in code is its domain: its calls, its rules, its services and the rare component that fits no
spec, which it registers by name (see Escape hatches) rather than placing by hand.

Settings already work this way: an app lists `SettingSpec`s and `SettingRows` draws them. The rest follow in this order,
each one landing in X-App with an app moved onto it in the same pass:

1. **Forms.** A `FormSpec` is a list of sections, each a heading and its fields. A field is a key into the record and a
   kind, each kind drawn by the widget already settled for it: text, description (one line, a table column too) and
   notes (rich text), number (with a unit, or a choice of units, and bounds), choice, combo with suggestions, switch,
   date and time, tags (`TagPicker`), picture (`ImagePicker`), a search that fills the form in from a lookup, a computed
   read-only line (such as a recipe's per-serving totals), and a table of sub-rows (a form table whose columns are field
   kinds again, with +, ×, grips, and a dialog per row for a sub-row too rich for a line). A field may have a hint, be
   hidden or disabled by a rule over the record, and check its value. `SpecForm` draws it on a page or in a dialog with
   Save, Cancel and Delete, and hands the record to the app's call. X-Fitness's food, exercise, recipe and session forms
   move first.
2. **Lists.** A `ListSpec` is a page of records: its toolbar (add, search, category filter, group toggle), its table's
   columns (field kinds again: text, quantity, date, state word, tags, picture), its row actions and the form a row
   opens. It replaces each app's list page, the X-Fitness tabs first.
3. **Records and pages.** A record's page (its form beside its child lists) and the app's pages and navigation in
   `define_app`, each a list of views (table, board, tree, cards, calendar, dashboard; see Views).
4. **Dialogs and confirmations**, the history dialog, rename and the like, as specs where they are not already widgets.
5. **Entities.** Once the specs carry the apps, the entity layer below generates them from an entity's fields, so a
   field declared once gives its column, its form row and its table column.

Each spec kind is plain data, typed in TypeScript, with no JSX inside it; a callback is allowed where data cannot say
it (saving, a rule, a lookup). Defaults come from the framework, and an app overrides one only with a comment saying why.

## The layers

### Settings

`SettingSpec` (`src/settings.ts`) says how a setting is stored but not how it is shown. It gains a label, a hint, a type
with its control (switch, number with bounds, choice, text, secret, list) and a section, so one generic settings page
draws every app's settings and the hand-written settings pages go. This reaches every app and touches no synced data.

### Entities

`define_entity` describes one kind of record. It starts from the closest thing the apps already have: X-Music's field
descriptor catalogue (`src/shared/fields.ts`), which keeps fields as data with a type, a storage kind (column, set,
extra, media, computed), flags (filterable, groupable, sortable, editable, searchable) and a stable id, and builds its
filter catalogue and search language from them (`src/shared/query/`). Its set values are stored once per field and
joined in order, and fields a user adds go in a side table, so a new field never alters the main table
(`src/shared/library/values.ts`). That design, generalized, is the base of the entity layer.

It adopts the tables the apps already have, as they are:

```ts
export const task = define_entity({
  id: "task", label: "Task", plural: "Tasks",
  table: "tasks",
  fields: {
    title:    { type: "text", required: true, title: true },
    notes:    { type: "markdown" },
    done:     { type: "boolean", column: "is_done", writable: false },
    due:      { type: "date", column: "due_at" },
    repeat:   { type: "recurrence" },
    estimate: { type: "duration", column: "estimate_minutes", unit: "minutes" },
    parent:   { type: "link", to: "task", tree: true, on_delete: "cascade" },
    tags:     { type: "tags", to: "tag", table: "task_tags" },
  },
  order: "position",
  history: true,
  search: ["title", "notes"],
});
```

- **Adopting a table.** `table`, `column` and a join table's name map the definition onto the live schema. A check
  compares the definition with the live schema and passes only when they match with no migration, so an app moves onto
  the entity layer without touching its users' data. Names are not changed for tidiness.
- **Renames and units.** `renamed_from` on a field or an entity makes a rename one migration step. `duration` and
  `money` say the unit they are stored in.
- **Links.** Each link declares what happens when the record it points to goes (`cascade`, `clear` or `refuse`), since
  sync removes rows left pointing at nothing. The order the synced tables are sent in, parents first, comes from the
  links.

From it X-App provides:

- its migrations, written by a command at development time from the change in the definition and committed to the app
  like a hand-written one, never worked out on a device; a change the command cannot make safely, such as a type
  change, asks for a written migration;
- the entity's entry in the synced tables, and its history when `history` is set, read and applied from the entity and
  its child tables;
- the calls `list_`, `get_`, `add_`, `update_`, `remove_` and `move_` with their `api_spec`, so REST, OpenAPI and MCP
  offer them; `list_` takes a filter, a page and the links to include;
- its `item_calls` answers, from `title`, `search` and the fields marked as snippet or status;
- its filter catalogue (`filter`, `filter_sql`), so every field can be filtered, sorted and grouped;
- CSV import and export (`csv`).

**Calls.** `update_(id, changes)` writes only the fields given. Sync's update trigger stamps only the columns that
changed, so a patch merges between devices exactly as a narrow setter does; X-Budget's `update_columns` already works
this way. A form sends only the fields the user changed. A field a command owns, such as `done` (whose command also
writes the completions log) or `position`, is `writable: false`, so `update_` refuses it, and the command stays an
ordinary call of the app's feature beside the entity. Where an app's existing call names are public, in MCP, REST or a
token scope, they stay as aliases of the generated calls for a stated period.

Built, each for the entity or field that asks for it: text with `not_blank: true` is trimmed and refused when empty; a
text field with `created: true` holds the time `add_` added the record, and one with `changed: true` the time it was
last changed; a choice is typed as its options and refuses any other value; an entity with `given_id: true` has `add_`
take the record's id from its caller; an entity with a `key` is kept under those fields in place of an id, in its table,
its calls and sync, and has no page, widget, history or item; a boolean or JSON field with `parsed: true` is
read and written as true or false, or as the value itself, and a JSON one with a `check` refuses a value of another
shape; nullable text with `blank_as_null: true` is trimmed and stored as null when empty; `remove_` on a tree takes the
records under the one removed; and an entity with `must_exist: true` has `update_` and
`remove_` refuse an id no record has (see [Fields](guides/schema.md#fields)).

**Field types.** The first ones cover what the apps already keep: text, markdown, number, money, boolean, date, date and
time, duration, recurrence, choice, link, tags, category tree, child table (rows owned by a record), file
(`synced_files`), colour and JSON. A field type brings its storage, its control, its cell and its filter operators, so a
new type works in every view at once. Each type's SQL is frozen by a test, so a new X-App cannot quietly change an app's
schema. A list that two devices may add to at once is kept as rows, as `tags` is, not as one JSON value, which keeps only
the last write; JSON fields whose keys change separately are split per key (`map_columns`).

**Fields users add.** X-Music already lets a user add fields at run time, kept in its side table and treated like
built-in ones; the entity layer keeps that, as an entity option, since it changes no table and so no layout sync checks.

**Computed fields** are expressions the filter catalogue can evaluate both in SQL and in memory, so the two keep giving
the same answers as `filter` promises; raw SQL that cannot be matched in memory is not offered.

### Sync semantics

Generated entities follow the sync engine's rules, which the plan states rather than hides:

- **Newest write per field wins.** Two devices editing different fields of a record both keep their edits; the same
  field keeps the later one.
- **Rules are checked when a call writes, not when sync applies.** `required`, status flows and rules such as one tag
  per group are kept by the calls, but two valid edits on two devices can merge into a record that breaks them. An
  entity may give a repair step (on `after_apply`) that puts such a record right after sync.
- **No unique indexes on synced tables**, since two devices can each add a row that is valid alone.
- **Order.** Positions written by two devices at once can collide (`MAX(position) + 1`); `move_` uses one rule for
  positions and one tie-break, by id, everywhere. This is built: an entity whose `order` names a number field with
  `writable: false` gets `move_`, and a link with `tree: true` refuses a cycle (see
  [Entities kept in an order](guides/schema.md#entities-kept-in-an-order)).
- **Data migrations.** Whether a migration's `UPDATE` is stamped as a fresh write in sync, which would let a device that
  upgrades later overwrite real edits, is checked before the first generated migration ships, and the rule written here.
- **Layouts.** Two devices whose data layouts differ never trade changes: each feature's migration count is its layout
  version, and any difference stops sync with a plain "update it to sync" (`schema_problem`, `src/sync_peer.ts`). Each
  device keeps its own edits and sync resumes once both run the same version. Syncing across an added column was ruled
  out (see [decisions](decisions.md#sync-only-between-devices-on-the-same-data-layout)).

### Views

Generic views over any entity, built on the widgets X-App already has:

| View | Built on |
| --- | --- |
| Table | `DataTable` |
| Board | `web/react/board` |
| Tree | `web/react/tree`, `file_tree` |
| Cards | `card_grid` |
| Calendar and day grid | `web/react/day`, `charts` `DayGrid` |
| Form and detail | `forms`, the field types' controls |
| Dashboard | `dashboard`, with the entity as a `DataSet` |

Two apps already draw pages from specs, and the views layer starts from them: X-Monitor's `UI_SPEC`
(`src/shared/ui_spec.ts`, `page_view.ts`), where an item declares rows of cells (value cards, gauges, strips, charts,
tables with filters, toggle cells, row actions and dialogs) that one generic body draws, with formatters and colour
rules named in a registry (`ui_registry.ts`); and X-Backups' field specs (`src/server/config.ts`,
`web/views/config_form.tsx`), which build grouped forms, read-only views and per-kind lists from each entity's fields.

Each view offers saved views with their own filter, grouping, sort and columns. A generated view is held to a checklist
before it replaces a hand-written one: a screenshot beside X-Tasks' version, keyboard use, phone layout, empty, loading and failed states, and undo.

**One filter model.** X-App's `filter` tree and X-Tasks' `RuleCondition` (`src/web/rules.ts`, stored in the synced
`tags.rule` and in its saved views) are two models today. CODEX has a third (`src/shared/tags/rules.ts`). They become one: the `filter` tree, gaining the
tree-aware operators X-Tasks and CODEX need (in a subtree, unfiled, a tag held by the item or an ancestor, open subtasks,
depth), taken from CODEX's predicates, with a migration of the rules both apps have stored. The rule
builder in X-Tasks' `FilterDialog` becomes the editor for the tree.

### Actions and triggers

- **Actions**: buttons on a record or a selection that run a call, such as "Mark done" running the app's command.
- **Status flows**: a choice field's allowed moves, such as open to done, shown as actions and refused by the calls;
  sync can still merge a move that skips one (see Sync semantics).
- **Triggers**: `after_change` on an entity, and scheduled work through `cron`.

### Pages

`define_app` lists pages made of views, such as a Tasks page with Table and Board, and a record's page with its form and
its child tables.

### Escape hatches

Not every app fits forms and tables: X-Music's player, X-Tasks' Glass deck, X-Backups' map or X-Monitor's hosts. So:

- a page, a view or a field kind may be the app's own React component, registered by name and placed by a spec like
  any other, given the entity's calls and store; it is the exception, kept for what no spec kind can draw;
- a field type may be the app's own, with its control, cell and SQL;
- an app keeps its own `define_feature` calls, services and host tables beside its entities.

A generated app and a hand-written one sit in the same Shell, so an app moves one entity and one page at a time.

## Performance

- `list_` pages; no generated view loads a whole table it does not show.
- The phone saves its whole WASM database to IndexedDB after a change, and `sync_cells` keeps a row per cell, so the
  size an app's data may reach on a phone is measured and stated before entities ship.
- Search uses full-text search only where the phone's SQLite has it, and says so where it does not.

## Versioning across the apps

X-App changes daily and the apps run many versions of it (0.127 to 0.145 today), so:

- a CI job builds and tests every app against X-App's `main`;
- a check fails when an app keeps a second copy of a name the framework has retired;
- a definition format change comes with a codemod or a stated way to move.

## Testing

- Each field type's SQL is frozen by a test.
- Each generated entity has a two-device convergence test: concurrent edits, a delete against an edit, and a new field
  syncing after a generated migration.
- An app's own tests pass unchanged when it moves onto the generated calls.

## Risks

- **Migrations under sync.** See Sync semantics; migrations are generated at development time and reviewed.
- **The inner-platform trap.** If definitions try to cover every case, they turn into a worse React. The escape hatches
  stay cheap, and a capability enters the metadata only by the two-variants-or-two-users test.
- **Look and feel.** Generated views must be as good as the hand-written ones they replace, held to the checklist above.

## Order

1. **Inventory**, time-boxed: the capabilities and their variants across the X-apps, with the comparison tables.
2. **Wins that need no entities**, reaching every app: `SettingSpec` with labels and controls and the generic settings
   page; saved views with table layouts; the stateless widgets and helpers from the inventory, such as the column filter
   above.
   The UI specs (see Apps declare their UI) start here too: `FormSpec` with X-Fitness's forms, then `ListSpec`, since
   neither needs entities.
3. **The smallest proof**: X-Budget's `budget_transactions` alone. The entity adopts the table with no migration;
   its calls, API spec, Table and Form are generated; X-Budget's tests pass unchanged; a two-device convergence test
   passes; one added field syncs through a generated migration. The lines removed and the change in the API are recorded.
4. **X-Tasks' tags and tag groups** (a tree, ordered, coloured), with the one filter model and the migration of its
   rules; then its tasks, entity by entity.
5. **The other entity apps**, entity by entity, with actions, status flows and triggers as they need them.
6. An `example/` app in X-App built only from definitions, kept as the reference.
7. Later, a visual builder over the same definitions.

Consolidation runs alongside every step: each port merges the app's variants into the framework's version and deletes
them, and capabilities the steps above do not reach are consolidated by themselves.

## Not now

Field-level and row-level permissions (an install has one owner, with no users or roles), a formula language, a workflow engine, a page layout language beyond a list of views, and translating an app's own words: X-App has a
[message catalogue](guides/translations.md), but only its shortcuts window and the theme's rows in Settings use it, and the labels in `define_app` stay English.
