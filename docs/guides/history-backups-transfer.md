---
title: History, backups and import and export
description: Versions of every item, named backups of the data, and catalogues written to and read from files.
sidebar:
  order: 7
---

Three things keep an app's data safe and free to leave: a history of every item's versions, which can bring any of
them back; backups of the whole database; and import and export of the data as files. An app gets backups and import
and export without declaring anything, and declares which items keep a history.

## Item history

A history records a version of each item after every write that touches it, however the write was made, and syncs the
versions like any other rows. Any version can be restored, and a deleted item brought back.

### The quickest way: an entity

An entity with `history: true` has its history ready; the feature lists it in `histories` (see
[Entities and tables](./entities.md)).

### Items made of several tables

`item_history_feature(kinds)` keeps a history of items whose rows span tables, such as a workout with its exercises
and sets. Each kind names its tables level by level, and the feature adds the calls `list_item_history(kind, item_id)`,
`list_recent_changes(limit)` and `restore_item_version(kind, version_id)` with their descriptions:

```ts
import { item_history_feature } from "@x-tech-laboratories/x-app/app/item_history";

export const history_feature = item_history_feature([{
  kind: "note",
  label: "Note",
  item_table: "notes",
  levels: [{ table: "notes", column: "id" }],
  watches: [{ table: "notes", item_columns: ["id"] }],
  name_of: (snapshot) => String(snapshot.notes?.[0]?.title ?? "Note"),
  summary: () => "",
}]);
```

A level reads the rows whose `column` holds the item's id, or with `from: { level, column }` a value from an earlier
level's rows. `watches` names every table whose writes change the item. On the page, `HistoryView` lists the latest
changes, and `HistoryButton` or `open_item_history(kind, item_id, name)` opens one item's versions, each restorable after
a confirm.

### A history of its own

`create_history` is the part under both, for an app that reads and puts back its items itself. From X-Tasks:

```ts
export const task_history = create_history<TaskSnapshot>({
  name: "task",
  item_table: "tasks",
  item_column: "task_id",
  watches: [
    { table: "tasks", item_columns: ["id"] },
    { table: "task_tags", item_columns: ["task_id"] },
    { table: "task_dependencies", item_columns: ["task_id", "depends_on_id"] },
  ],
  read: read_snapshot,
  apply: apply_snapshot,
  is_same: is_same_snapshot,
  created_at: (snapshot) => snapshot.created_at,
  // A deleted task comes back with the subtasks deleted along with it.
  parent_of: (snapshot) => snapshot.parent_id,
});
```

`item_lookup` names the item for a table that reaches it only through another, and `history_methods` gives the page's
calls `list_versions`, `list_recent_versions` and `restore_version`.

### What X-App does

Once a history is in a feature's `histories`, X-App installs its triggers when the database opens, records a version
after every write (and after what opening changed), syncs the versions as rows that never change, and records each
version only on the device that made the change. It prunes versions older than the `history_days` setting, 365 unless
the app sets `history_days`, each item keeping its newest; 0 keeps them all. `history_days` is a synced setting, and
Settings shows it by itself as a History section beside Sync: a "Delete old history" switch (off keeps every version)
and the days kept while it is on, from 1 to 3650. Switching it on sets the app's `history_days`, or 365 for an app whose
default keeps everything. `render_app`'s `history_hint` words the section's hint, such as "Every change to a task is
kept as a version you can compare and restore." The section shows only in an app whose features keep a history, and
not where the app draws its own section with the id `history`.

Text that saves itself while it is typed would keep a version of every pause. `fold_within_ms`, on `create_history` or
an item kind, folds versions that each only add to the one before into one in that long; one that takes anything away is
always kept.

## Backups

Every app backs up its database with nothing declared. The names come from `backup_prefix`, such as
`notes-2026-06-10T09-30-00Z-auto.db` (`backup_suffix` changes the `.db`).

X-App takes a backup:

- every day, keeping the last 14 automatic ones (`default_backup_schedule`); backups made by hand stay;
- before migrations run on a database that has steps to run;
- before an import writes anything new;
- by hand, from the Backups section of Settings or the `create_backup` call.

The server and the desktop daemon keep them in a folder beside the database; a phone keeps them in a folder the user
picks once in its storage. Settings' Backups section lists them and restores, removes and makes them, and sets this
device's schedule, kept in the `backup_schedule` setting, which never syncs. Restoring, removing and changing the
schedule are the user's alone: a token is refused them. After a restore, sync asks again which copy wins.

`backups` holds the parts for an app with backups of its own: `backup_naming(prefix, extension)`, `backups(naming,
store)` over any `BackupStore` and `keep_backing_up(kept, schedule)`.

## Import and export

Each feature with synced tables is a catalogue, exported and imported as a whole, with nothing declared. A feature
names its catalogue with `catalogue: { label }`, or keeps its tables out with `catalogue: false`.

Every catalogue has two formats:

- **JSON**: one file, `{ app, kind, version, exported_at, tables }`, refused when another app, another catalogue or a
  newer version made it.
- **CSV**: one file per table under a header row; the file itself for one table and a zip for more (`csv`, `zip`).

Rows and columns kept on one device are left out. An import goes through the same steps whatever the format:
`get_import_preview` says how many rows are new, how many are kept alike and each row that differs, field by field,
writing nothing; `import_catalogue` then adds the new rows and, for a row that differs, keeps `"mine"` or `"theirs"`, for
all or row by row. An import with differing rows and no choice is refused. Rows the file lacks are left alone. Settings'
Import and export section draws all of it, with the settings file beside the catalogues.

### Formats of the app's subject

A format another program reads, such as iCalendar for tasks, is an import or export plugin, never code in the app.
The app ships its own in `transfer_plugins`; anyone can add others under Settings, Plugins. From X-Tasks:

```ts
import { define_transfer_plugin } from "@x-tech-laboratories/x-app/transfer_plugins";

export const icalendar_plugin = define_transfer_plugin({
  id: "x-tasks.icalendar",
  name: "iCalendar",
  version: "1.0.0",
  kind: "export",
  description: "Exports tasks as iCalendar to-dos, which calendars, CalDAV servers and other task apps read.",
  start(context) {
    context.provide("export_format", "icalendar", {
      catalogue: "tasks",
      label: "iCalendar",
      description: "Tasks as to-dos a calendar or another task app reads, with their dates, repeats, subtasks and tags.",
      extension: "ics",
      media_type: "text/calendar",
      write: (tables, format_context) => write_icalendar(tables, format_context),
    });
  },
});

// In define_app:
transfer_plugins: [icalendar_plugin],
```

An export format's `write(tables, context)` turns the catalogue's rows into a file. An import format (`kind: "import"`,
at `import_format`) gives `extensions` and `read(file, context)`, which turns a file into rows; `context.kept()` is a
copy of the rows kept now, so it can match another program's records by name and reuse the ids kept here. A format
never touches the database. Its formats follow JSON's and CSV's in `list_transfer_formats`, `export_catalogue` and the
import calls; one turned off under Settings, Plugins is left out, and the ids `json` and `csv` are refused.

`csv` (`parse_csv`, `csv_records`, `tsv_records`, `write_csv`, `write_csv_records`) and `zip` (`zip_text_files`,
`unzip_text_files`, `is_zip`) are there for formats that need them.

## Rules

The Application Standard's rules on history, backups and leaving with one's data are on
[Data](https://x-tech-laboratories.github.io/standards/application/data/).

## Modules

- `history`
- `app/item_history`
- `app/web/item_history`
- `backups`
- `catalogues`
- `transfer_plugins`
- `csv`
- `zip`
- `app/define`
