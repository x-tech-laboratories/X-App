---
title: Sync
description: What an app declares for sync, synced files, and what X-App does to keep every device alike.
sidebar:
  order: 6
---

Every device keeps its own copy of an app's data and syncs it with the devices it is linked to, with no server needed.
Sync lives in X-App: an app declares which tables it keeps and its sync port, and gets the sync engine, linking,
discovery and the Sync section from X-App. How devices are linked, reach each other and sign in to a server is in
[Connecting devices](../connecting.md).

## What the app declares

This is the whole of an app's sync surface, the sync contract:

| Field | What it says |
| --- | --- |
| `ports.peer` | The app's sync port, from 10000 to 32767, fixed per app. |
| `features[].tables` and `migrations` | The synced tables and how they got their shape. A released step is never edited. |
| `synced_files` | Files that travel with sync: their folder and the ones the data still names. |
| `sync: false` | No sync at all, for an app whose one server holds the only copy. |
| `data_name` | The data in plain words, such as "notes", for the Sync section. |
| `sync_port` in `nix/app.nix` | The NixOS module's default sync port, the same number as `ports.peer`. |

Until 1.0, X-App promises nothing of its API except this contract; see
[The sync contract](../connecting.md#the-sync-contract) for what it promises.

### Synced tables

Each entry in a feature's `tables` is a `SyncedTable`, listed parents before children so a batch adds a row before the
rows that point at it:

```ts
tables: [{ name: "notes", key_columns: ["id"] }],
```

| Field | What it does |
| --- | --- |
| `name`, `key_columns` | The table, and the columns whose values name a row the same way on every device. |
| `local_columns` | Columns kept only on this device, such as a local row number. |
| `local_keys` | Rows kept only on this device, by key, such as a setting for this device alone. |
| `map_columns` | JSON object columns whose keys sync one by one, so two devices adding different keys keep both. |
| `rows_never_change` | Rows written once, such as saved versions: one version for the whole row instead of one per column. |
| `device_column` | The column naming the device a row is about, which has the row through its domain's scope `own` ([Permissions](../permissions.md)). |
| `device_writes_only` | With `device_column`: only the device a row names may write it, whatever another device holds, and a row travels only from that device, never passed on. |

An entity's `synced_table` and Drizzle's `synced_tables(tables, options)` give these entries from the table's key.
A row two devices may make at once needs an id both work out alike; see [Entities and tables](./entities.md).

## What X-App does

- **Stamps every write.** The sync engine sets triggers on the synced tables, so the app's own writes need no change.
  Each value of a row carries its own stamp, and the newest write of each value wins, so two devices changing
  different fields of one row both keep theirs.
- **Moves the changes.** Each device sends its linked devices its changes within seconds, takes theirs in the same
  round trip, and passes on what it took from the others, so devices that never reach each other still end up alike.
- **Checks the layout.** Two devices compare the migration steps each has run, and a device on an older layout is
  refused with a message saying to update it, never merged wrongly. `require_peer_schema: true` also refuses a device
  too old to say which steps it has run.
- **Keeps the device's own apart.** Rows and columns marked local, settings marked `local`, and a device's keys and
  list of linked devices are never sent.
- **Records history once.** A history's versions sync like rows; each is recorded by the device that made the change,
  never on arrival.
- **Tells the pages.** A change from another device reaches every open page like a local one.
- **Draws the Sync section** on the Settings page and the sync button in the sidebar's foot.

The app's services can follow changes too: `after_change(change)` runs after every change the pages hear of,
whoever made it, and `after_remote_change()` only after changes that came by sync.

## Asking another device

Work only one device can do, such as locking a phone or running a backup on a host, is a command the app offers in
`define_app` (or a feature) beside its scopes. Its handler runs on the daemon or server of the device asked, after that
device checked its own list:

```ts
define_app({
  permission_scopes: { commands: { lock: { label: "Lock the screen", wait: "7d" } } },
  commands: { lock: { scope: "lock", handler: async (_args, { from }) => lock_screen(from) } },
});
```

A handler is told `from`, the asking device's id, and `from_name`, its name in this device's own list of devices
(undefined when the list has none), never a name the asker sent; and `device` and `device_name` for this device.

The page asks through the device's calls, which no token reaches: `ask_device(device, command, args, wait)` sends the request at once and
gives its state, and `get_request(id)` gives it again (waiting, done, refused, failed or ran out, with the result on
the device that asked). `ask_and_follow` and `follow_request` (`web/requests`) follow one to its end, and
`use_request(client, id)` (`web/react/requests`) keeps a component's copy current. Every app has `ping`, which the
Access dialog's Ping button asks. How the request travels and is checked: [Permissions](../permissions.md), Commands.

## A live stream to another device

Work that is a conversation rather than one answer, such as a pointer moved from another device or a file read in
chunks, is a command declared with `stream` instead of `handler`, in the same place and under the same scopes:

```ts
define_app({
  permission_scopes: { commands: { files: { sensitive: true, label: "Browse files" } } },
  commands: {
    read_file: {
      scope: "files",
      stream: async (stream, args) => {
        for await (const chunk of createReadStream(allowed_path(args), { highWaterMark: 64 * 1024 })) await stream.send(chunk);
      },
    },
  },
});

// In the services of the device that asks:
const stream = await context.open_stream!(device, "read_file", { path: "notes.txt" });
for await (const chunk of stream) await file.write(chunk as Uint8Array);
```

- `send(message)` takes JSON, or bytes as a `Uint8Array`, at most 256 KiB each, and resolves once the other end has
  room. Await it: that is what keeps a fast sender from filling memory. `receive()` gives the next message, or
  `undefined` once the other end has nothing more; a `for await` loop does the same.
- `close()` says nothing more comes from this end, and what the other still sends can be read. The stream is over when
  the command returns. `cancel(reason?)`, leaving the loop early, or the `signal` given to `open_stream` stops both ends
  at once. `stream.signal` aborts once it is over, so a command that waits on something else can stop.
- What goes wrong is a `DeviceStreamError` whose `state` says what: `refused` (with the other device's reason),
  `unreachable`, `failed` (the command threw; its message), `cancelled`, `lost` (the connection dropped) or `closed`.
- Nothing is queued: a device that is off is `unreachable` at once. Work that should wait for it is a request.
- A connection that drops ends the stream. Open it again to go on; the app says where from, such as a file's offset.
- Every app has the stream `echo`, which sends back what it is sent, to try a connection with.

A page opens one through its own daemon, with the same methods:

```ts
import { open_device_stream } from "@x-tech-laboratories/x-app/web/device_stream";

const stream = await open_device_stream(page().device!, device, "pointer");
await stream.send({ dx: 4, dy: -2 });
```

Its messages go to the daemon in the page's ordinary calls and come back in reads the page holds open, so none is shown
to other windows. The daemon lets a stream go a minute after it last heard from the page. How a stream is checked and
sealed, and which connections carry one: [Permissions](../permissions.md), Streams.

## Synced files

A picture or other large file does not belong in a row that syncs with every change. `synced_files` keeps such files
beside the database, each named by the SHA-256 of its bytes, and a synced column holds the name. From X-Books:

```ts
// In define_app:
synced_files: { folder: "covers", referenced: referenced_covers },

// Every cover file a book row still names.
export function referenced_covers(database: SqlDatabase): string[] {
  const db = drizzle_of(database);
  return tables.flatMap((table) => db.select({ file: table.cover_file }).from(table).where(ne(table.cover_file, "")).all().map((row) => row.file));
}
```

`referenced(database)` names every file the data still uses. After each exchange, sync sends each linked device the
named files it lacks and fetches those this device lacks, a few at a time, and refuses bytes that do not match their
name.

The page stores and shows them on every host:

```ts
const name = await page().put_file!(bytes);   // keep the bytes, store the name in a row
const src = await page().file_src!(name);     // where an <img> shows it from; "" until this device has it
```

On the server and the desktop daemon the files sit in a folder beside the database, served at `/api/files/<name>` to
those signed in; the desktop window shows them through its own scheme, and the phone keeps them in IndexedDB. The
app's services keep them through `context.files`. Plugins added on the Plugins page travel the same way, so every app
has synced files, in a `files` folder unless it names its own.

## The app's choices

- `sync: false` for an app whose server holds the only copy: the server keeps no sync peer and Settings shows no Sync
  section.
- `require_peer_schema: true` for a release whose layout an older device would sync wrongly.
- `local_keys`, `local_columns`, `map_columns` and `rows_never_change` on a table, as above.

## Rules

The Application Standard's rules on sync are on
[Data](https://x-tech-laboratories.github.io/standards/application/data/), and those on the daemon and its sync port
on [Building](https://x-tech-laboratories.github.io/standards/application/building/).

## Modules

- `sync_engine`
- `sync_peer`
- `sync_files`
- `node_file_store`
- `app/define`
- `app/services`
- `app/web/page`
