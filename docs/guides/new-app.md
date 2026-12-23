---
title: A new app
description: What x-app-new writes, the scripts it sets up, the config presets and the development database.
sidebar:
  order: 1
---

`x-app-new` writes a new X-app that already runs on the web, the desktop and Android from its first commit. The app
it writes is small: one `define_app` call, one example feature, one line per entry point and configs that each call a
preset. Everything else comes from X-App.

## Writing the app

```sh
npx x-app-new X-Notes
```

The name must be an X-app name, `X-` and one or more capitalised words joined by hyphens, such as `X-Notes` or
`X-Media-Tracker`. From it the command works out the app's id (`x-notes`), its variables' prefix (`X_NOTES`) and its
Android application id (`com.xtechlaboratories.xnotes`).

| Option | What it does |
| --- | --- |
| `--port <port>` | The web server's port, 7800 unless given. The sync port is worked out from it (27801 for 7800). |
| `--folder <folder>` | Where the app is written, `./<X-Name>` unless given. A folder that already holds a `package.json` is refused. |
| `--no-desktop` | Leaves out the desktop app: the daemon, the window, the preload and their configs. |
| `--no-android` | Leaves out the Android app: the Capacitor config, its Vite config and its packages. |

It then prints the next steps: `git init && npm install`, `nix flake lock ./nix`, `npm run icons` and `npm test`.

## What it writes

```
src/
  app.ts                   define_app: the app's name, ports, files and features
  shared/notes/store.ts    the example feature: its table, its calls and their api spec
  server/main.ts           run_server(app, { web_folder })
  server/hash_password.ts  adds a user's line to the accounts file
  daemon/main.ts           run_daemon(app)                       (desktop)
  main/index.ts            run_desktop(app, electron, { main_dir }) (desktop)
  preload/index.ts         run_preload(app, { contextBridge, ipcRenderer }) (desktop)
  web/                     index.html, main.tsx (render_app), api.ts, pages.tsx, notes/NotesView.tsx, app.css
tests/
  app.test.ts              adds a note and lists it, on an in-memory database
  conformance.test.ts      X-App's checks against the Application Standard
config/                    tsconfigs and tool configs, each from an X-App preset
nix/                       app.nix, flake.nix and shell.nix, on X-App's Nix lib
.github/                   CI, Dependabot, auto-merge and the weekly X-App upgrade issue
resources/icon.svg, src/web/public/icon.svg
config.example.json, capacitor.config.json (Android), package.json, tsconfig.json
README.md, AGENTS.md, CLAUDE.md (a link to AGENTS.md), LICENSE, .oxlintrc.json, .gitignore
```

The app's own code is `src/app.ts`, its features under `src/shared/` and its pages under `src/web/`. The rest is
written once and changes only when X-App's presets do.

The example feature is a notes table with three calls. It shows the whole shape of a feature: migrations, the synced
tables, the calls and their descriptions.

```ts
export const notes_feature = define_feature({
  id: "notes",
  // Each step runs once, in order; a released step is never edited, only followed by a new one.
  migrations: ["CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)"],
  tables: [{ name: "notes", key_columns: ["id"] }],
  methods: {
    list_notes: (database: SqlDatabase): Note[] => database.prepare("SELECT id, title FROM notes ORDER BY title").all() as unknown as Note[],
    add_note: (database: SqlDatabase, title: string): string => {
      const id = crypto.randomUUID();
      database.prepare("INSERT INTO notes (id, title) VALUES (?, ?)").run(id, title.trim() || "Note");
      return id;
    },
    remove_note: (database: SqlDatabase, id: string): void => void database.prepare("DELETE FROM notes WHERE id = ?").run(id),
  },
  api: {
    list_notes: { description: "Every note, by title.", params: [] },
    add_note: { description: "Adds a note and gives its id.", params: [{ name: "title", schema: { type: "string", description: "The note's title." } }] },
    remove_note: { description: "Removes a note.", params: [{ name: "id", schema: { type: "string", description: "The note's id, as list_notes gives it." } }] },
  },
});
```

The other guides grow this example app.

## The scripts

| Script | Runs |
| --- | --- |
| `dev:server` | The server with `node --watch`, against `config.example.json` and `dev-data/password.hash` unless the variables say otherwise |
| `dev:web` | The page in Vite, which sends `/api/` and `/login` to the running server |
| `dev` | The desktop app in electron-vite, with its data in `dev-data/desktop` (desktop) |
| `build` | `tsc -b`, then the page into `out/web` |
| `build:desktop` | `tsc -b`, then the desktop app (desktop) |
| `build:android` | `tsc -b`, the phone's page into `out/android`, then `x-app-android` (Android) |
| `start` | The server in production |
| `start:desktop` | The built desktop app (desktop) |
| `typecheck` | `tsc -b` |
| `test`, `coverage` | Vitest with the app's config, without and with coverage |
| `lint` | oxlint with X-App's preset |
| `hash-password` | Adds or replaces a user's line in the accounts file, asking at a terminal |
| `icons` | `x-app-icons`, which draws the app's icons from `resources/icon.svg` |

The script names are the Application Standard's; see
[Delivery](https://x-tech-laboratories.github.io/standards/application/delivery/).

## The config presets

Every tool's config sits in `config/` and is a call into a preset, so the app has nothing to keep in step by hand.

- `config/vite`: `web_vite_config({ port })` builds the page from `src/web` into `out/web` with relative paths, and its
  dev server sends `/api/` and `/login` to the server on `port` (or `PORT`). `android_vite_config()` builds the phone's
  page into `out/android` with the phone's own content policy. Both stand in for Capacitor where the app has none.
- `config/electron_vite`: `desktop_vite_config()` builds the window's main process, the daemon (`src/daemon/main.ts`
  unless `daemon` names another entry, or `null` for none), the preload and the page.
- `config/vitest`: `vitest_config()` runs `tests/**/*.test.ts(x)` in UTC and reports coverage of `src/` to the terminal.
  The app merges its own coverage floor into it. The floor rises by itself (`coverage_ratchet`) once a run beats it by
  two points, to one below the run's whole percent.
- `config/electron_builder`: `electron_builder_config({ id, name, app_id, comment })` is the AppImage and Flatpak bundle.
  `categories`, `link_scheme`, `copyright` and `flatpak_permissions` are optional.
- `config/tsconfig/base.json`, `node.json`, `web.json` and `tests.json`: the app's `config/tsconfig.<target>.json` extends
  its own `tsconfig.base.json` and one of these. The root `tsconfig.json` holds only the references.

```ts
// config/vite.config.ts
import { defineConfig } from "vite";
import { web_vite_config } from "@x-tech-laboratories/x-app/config/vite";

export default defineConfig(web_vite_config({ port: 7800 }));
```

## A development database

`app/seed` fills a database with example data through the app's own calls, so it is laid out as the app keeps it.
`x-app-new` does not write a seed script; an app adds one as a file of its own:

```ts
// src/dev/seed_database.ts, run as: node src/dev/seed_database.ts <file> [--reset]
import { run_seed } from "@x-tech-laboratories/x-app/app/seed";

import { app, type AppMethods } from "../app.ts";

run_seed(app, (calls: AppMethods) => {
  for (const title of ["Groceries", "Ideas", "Reading list"]) calls.add_note(title);
});
```

`run_seed` reads `<file> [--reset]` from the command line. It makes the file afresh with the app's schema and hands the
seed the app's calls, made as the page makes them. A file already there is refused without `--reset`, which also removes
its `-wal` and `-shm` files. The desktop app's real database, `~/.config/<id>/<database_file>`, is always refused,
whatever path leads there. `seed_app_database(app, { file, reset, seed })` is the same without the command line.

## What X-App does from here

The entry points are one call each, so the server, the desktop daemon and window and the phone all run from the
`app` object. The conformance test checks the app's description against the parts of the Application Standard it
shows. The CI jobs call X-App's actions: `app-ci` for tests and change checks, `app-nix` for the Nix packages, and on
every push to `main`, `app-android`, `app-linux` and `app-release` for a release. Each job in the workflow states its
own `permissions:`, the least its action needs: `contents: read` for all but `app-release`, which writes the release
and so takes `contents: write`, and `app-ci`, which also takes `pull-requests: read` to check the pull request's title.
A job that states none gets the repository's default token, which code scanning reports as an alert.

## Modules

- `config/vite`
- `config/electron_vite`
- `config/vitest`
- `config/electron_builder`
- `config/tsconfig/base.json`, `config/tsconfig/node.json`, `config/tsconfig/web.json`, `config/tsconfig/tests.json`
- `app/seed`
- `app/conformance`
- `app/define`
