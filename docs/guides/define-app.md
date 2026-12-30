---
title: Declaring an app
description: define_app and define_feature, what an app declares and what X-App runs from it.
sidebar:
  order: 2
---

A new app is [one object](./manifest.md), with no entry points and no features of its own to write. This guide is for an
app still on the older `define_app` of `app/define`, and for the options the two share.

An X-app describes itself once, with `define_app`, and X-App runs it everywhere from that one object: the web server,
the desktop daemon and window, and the phone. The app writes its features, each a set of tables, migrations and calls,
and its pages. X-App brings the rest: the database and its upgrades, sync, settings, backups, import and export, the
API, OpenAPI and MCP.

## What the app writes

An app is a `define_app` call with its features in it:

```ts
// src/app.ts
import { define_app, type AppMethodsOf } from "@x-tech-laboratories/x-app/app/define";

import package_json from "../package.json" with { type: "json" };
import { notes_feature } from "./shared/notes/store.ts";

export const app = define_app({
  id: "x-notes",
  name: "X-Notes",
  env_prefix: "X_NOTES",
  version: package_json.version,
  summary: "Serves X-Notes as a web app and syncs its devices.",
  instructions: "X-Notes holds notes. Start with list_notes.",
  data_name: "notes",
  database_file: "notes.db",
  backup_prefix: "notes",
  ports: { server: 7800, peer: 27801 },
  server_example: "https://notes.example.org",
  features: [notes_feature],
});

// Every call the page can make, as it makes them.
export type AppMethods = AppMethodsOf<typeof app>;
```

and one line per entry point:

```ts
await run_server(app, { web_folder: new URL("../../out/web", import.meta.url) }); // src/server/main.ts
await run_daemon(app);                                                          // src/daemon/main.ts
run_desktop(app, electron, { main_dir: import.meta.dirname });                  // src/main/index.ts
run_preload(app, { contextBridge, ipcRenderer });                               // src/preload/index.ts
void render_app({ app, pages });                                                // src/web/main.tsx
```

Moving onto one object takes all five away; see [An app as one object](./manifest.md#moving-an-app-onto-it).

## A feature

`define_feature` gives one feature its parts. Only the first five are needed:

| Field | What it is |
| --- | --- |
| `id` | The feature's name. Its migrations are counted under it, apart from every other feature's. |
| `migrations` | The steps that give its tables their shape, each run once, in order. A released step is never edited. |
| `tables` | Its synced tables, parents before children. Every table the page writes syncs unless it is only this device's. |
| `methods` | Its calls. Each takes the database first, then its own arguments. |
| `api` | What each call does and takes, for other programs. A call without one fails to compile. |
| `settings` | The settings it owns, by key. |
| `catalogue` | `{ label }` to name its tables' catalogue for import and export, or `false` to keep them out. |
| `histories` | The versions kept of its items. |
| `on_open` | Run each time the database opens, once it is up to date. |
| `after_write` | Run after every write, before its history is recorded, such as to update derived rows. |

A call whose name starts with `list_`, `get_`, `search_`, `lookup_` or `export_` only reads (`is_read_only`). Every
other call is a write: X-App records its versions and tells every page and device that the data changed.

## What the app declares

Beyond its features, `define_app` takes the app's identity and its choices. The required ones:

- `id`, `name`, `env_prefix`, `version`: such as `x-notes`, `X-Notes`, `X_NOTES`.
- `summary`: one sentence for the server's `--help`. `instructions`: what an MCP client is told first.
- `data_name`: the data in plain words, such as "notes", used in Sync and Backups.
- `database_file`, `backup_prefix`: the database's file name and the start of each backup's name.
- `ports`: `server`, the web server's port, and `peer`, the sync port, from 10000 to 32767. Any other `peer` throws.
- `server_example`: a server address shown as an example.

The optional ones, each covered in its own guide:

- `settings`: settings the whole app shares; see [Settings](./settings.md).
- `synced_files`, `sync: false`, `require_peer_schema`: see [Sync](./sync.md).
- `history_days`, `transfer_plugins`: see [History, backups and import and export](./history-backups-transfer.md).
- `link_scheme`: the app's `x-<app>://` links; see [Items for other apps](./items.md).
- `tools`, `mcp_listing`, `page_only_refusal`: see [Calls and the API](./calls.md).
- `host_tables`, `remote_access`, `desktop: "portal"`, `phone: "portal"`, `outside`, `local_mcp`, `desktop_settings`:
  work done beside the data, and what the desktop and phone apps do.
- `plugin_kinds`, `plugin_manifests`: the plugins the app takes.
- `account_prefs`, `token_prefix`, `declared_tokens`, `security_headers`: accounts, tokens and the server's headers.
- `synced_theme`: deprecated, kept by an app whose devices already shared one theme; see [Settings](./settings.md#theme).
- `upgrade_layout`, `settings_knows`, `backup_suffix`: for an app whose older versions kept their data another way.

## What X-App does with it

From the description, `define_app` builds what every host runs:

- **One database.** `open_store` brings it up to date each time it opens: each feature's migrations under its own id,
  then the sync and history triggers, then each feature's `on_open`. A database with steps still to run is backed up
  first (on a phone, once it has a backup folder).
- **Two features every app has.** A settings feature (`get_settings`, `set_setting`, `export_settings`,
  `import_settings`) and a transfer feature (`list_transfer_formats`, `export_catalogue`, `get_import_preview`,
  `import_catalogue`), listed before the app's own.
- **The calls.** `bind_methods` runs each call on the database as a caller, then runs `after_write`, records versions and
  announces the change. `api_spec` joins every feature's `api`. The server serves them at `POST /api/call/<method>`, in
  OpenAPI and over MCP; the desktop window reaches them through its daemon, and the phone runs them in its page.
- **Sync.** One sync engine over every feature's `tables` and every history's versions.
- **Backups.** Their names from `backup_prefix`, and this device's schedule, kept in a setting that never syncs.
- **The page's bridges**, named after the app's id, so the desktop window's preload and page agree on their names.

`AppMethodsOf<typeof app>` types the calls as the page makes them: without the database, each answering what the call
returns.

## Other capabilities

Each of these has a guide of its own:

- [A new app](./new-app.md): what `x-app-new` writes and the scripts.
- [Entities and tables](./entities.md): the tables, their migrations, and records described as data.
- [Calls and the API](./calls.md): describing calls and how other programs reach them.
- [Settings](./settings.md): settings, device-only and secret ones, and their rows on the Settings page.
- [Sync](./sync.md): what an app declares for sync, and synced files.
- [History, backups and import and export](./history-backups-transfer.md): versions, backups and files in and out.
- [Items for other apps](./items.md): the item calls, links, and reading another app.
- The pages and the page's layout, forms, lists and widgets have their own guides, as do accounts, plugins,
  notifications and the desktop and phone apps.

The Application Standard's rules for this part of an app are on
[Shared code](https://x-tech-laboratories.github.io/standards/application/shared-code/).

## Modules

- `app/define`
- `app/server`, `app/daemon`, `app/desktop`, `app/preload`
- `app/web/app_page`
- `app/web/page`
