---
title: A new app
description: What x-app-new writes, the scripts it sets up, the config presets and the development database.
sidebar:
  order: 1
---

`x-app-new` writes a new X-app that already runs on the web, the desktop and Android from its first commit. The app
it writes is one object in `src/app.ts`, with an example record. Everything else comes from X-App.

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

It then prints the next steps: `git init && npm install`, `nix flake lock ./nix` and `npm test`.

## What it writes

```
src/app.ts                 the whole app: one object, with an example record, its page and the history's
app.json                   its names and ports, which Nix reads (npm run facts)
migrations/                the example record's first migration, as drizzle-kit writes it
nix/flake.nix              one call into X-App's Nix lib
.github/                   CI, Dependabot and its auto-merge, the Nix cache and lock update, the weekly X-App upgrade issue and code analysis
resources/icon.svg
package.json, tsconfig.json
README.md, AGENTS.md, CLAUDE.md (a link to AGENTS.md), LICENSE, .oxlintrc.json, .gitignore
```

It has no test config, conformance test, server config or icon sizes: X-App [does the work of
those](./manifest.md#what-the-app-still-has).

The app's own code is `src/app.ts`; [An app as one object](./manifest.md) says what goes in it, and
[the app's schema](./schema.md) lists every key. The example keeps notes,
each a title and a text. The workflows, `nix/flake.nix`, `AGENTS.md`'s shared part and the like stay X-App's:
[`npx x-app files`](./manifest.md#the-files-x-app-writes) writes them again when X-App changes them. The rest is written
once.

The other guides grow this example app. Where one shows a file of an entry point or a feature, that is an app still on
the older `define_app`.

## The scripts

| Script | Runs |
| --- | --- |
| `dev` | The desktop app, rebuilt as its code changes, with its data in `dev-data/desktop` (desktop) |
| `dev:server` | The server, started again as its code changes, with [the config from the manifest](./manifest.md#the-servers-config) and `dev-data/password.hash` unless the variables say otherwise |
| `dev:web` | The page in Vite, which sends `/api/` and `/login` to the running server |
| `build` | `tsc`, then the page into `out/web` and the server into `out/server` |
| `build:desktop` | `tsc`, then the desktop app (desktop) |
| `build:android` | `tsc`, then the phone's page, its daemon and the Android project (Android) |
| `start` | The built server |
| `typecheck` | `tsc` |
| `test`, `coverage` | `x-app test`: the app's tests and X-App's checks of the app, without and with coverage |
| `lint` | oxlint with X-App's preset |
| `hash-password` | Adds or replaces the owner's line in the accounts file, asking at a terminal |
| `facts` | `x-app facts`, which writes `app.json` after a change to the app's names or ports |
| `db:generate` | `x-app db`, which writes what changed in the records as a migration |
| `seed` | `x-app seed`, which makes a development database from the manifest's `dev.seed` |

The script names are the Application Standard's; see
[Delivery](https://x-tech-laboratories.github.io/standards/application/delivery/).

## The config presets

`x-app` calls these itself. An app not yet one object calls them from its own `config/`:

- `config/vite`: `web_vite_config({ port })` builds the page from `src/web` into `out/web` with relative paths, and its
  dev server sends `/api/` and `/login` to the server on `port` (or `PORT`). `android_vite_config()` builds the phone's
  page into `out/android` with the phone's own content policy. Both stand in for Capacitor where the app has none.
- `config/electron_vite`: `desktop_vite_config()` builds the window's main process, the daemon (`src/daemon/main.ts`
  unless `daemon` names another entry, or `null` for none), the preload and the page.
- `config/vitest`: `vitest_config()` runs `tests/**/*.test.ts(x)` in UTC and reports coverage of `src/` to the terminal.
  The app merges its own coverage floor into it, or a one-object app names it in `package.json`. The floor rises by itself (`coverage_ratchet`) once a run beats it by
  two points, to one below the run's whole percent.
- `config/electron_builder`: `electron_builder_config({ id, name, app_id, comment })` is the AppImage and Flatpak bundle.
  `categories`, `link_scheme`, `copyright` and `flatpak_permissions` are optional.
- `config/tsconfig/app.json`: the whole of a one-object app's `tsconfig.json`, as its `extends`. `base.json`,
  `node.json`, `web.json` and `tests.json` are for an app that checks each target apart.

## A development database

`app/seed` fills a database with example data through the app's own calls, so it is laid out as the app keeps it.
A one-object app says it in `dev.seed`; an app not yet one object has a script of its own:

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

The server, the desktop daemon and window and the phone all run from the one object. `npm test` checks the app's description against the parts of the Application Standard it
shows. The CI jobs call X-App's actions: `app-ci` for tests and change checks, `app-nix` for the Nix packages, and on
every push to `main` that ships something, `app-android`, `app-linux` and `app-release` for a release. Each job in the workflow states its
own `permissions:`, the least its action needs: `contents: read` for all but `app-release`, which writes the release
and so takes `contents: write`, and `app-ci`, which also takes `pull-requests: read` to check the pull request's title.
A job that states none gets the repository's default token, which code scanning reports as an alert.

## Modules

- `config/vite`
- `config/electron_vite`
- `config/vitest`
- `config/electron_builder`
- `config/tsconfig/app.json`, `config/tsconfig/base.json`, `config/tsconfig/node.json`, `config/tsconfig/web.json`, `config/tsconfig/tests.json`
- `app/seed`
- `app/conformance`
- `app/define`
