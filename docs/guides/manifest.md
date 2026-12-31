---
title: An app as one object
description: The manifest, an app's entities, commands, pages, widgets and functions in one define_app object, and what X-App makes from it.
sidebar:
  order: 1.5
---

An app is one object. `src/app.ts` says who the app is, what it keeps, what it can do and what it shows, and holds its
own functions under where they run and what runs them. X-App makes everything else from it: the tables and their
calls, history, sync, the pages, the API and MCP, and the programs that run it on a server, a computer and a phone.
Every key it takes is in [the app's schema](./schema.md).

## A whole app

```ts
// src/app.ts
import { define_app } from "@x-tech-laboratories/x-app";

export default define_app({
  id: "x-pad",
  name: "X-Pad",
  description: "One scratchpad that saves itself",
  summary: "Serves X-Pad as a web app and syncs its devices.",
  instructions: "X-Pad holds one scratchpad. Read it with get_pad; update_pad replaces all of it.",
  data_name: "pad",
  ports: { server: 7830, sync: 27831, mcp: 3924 },
  server_example: "https://pad.example.org",

  entities: {
    pad: {
      label: "Pad",
      single: true,
      body: "text",
      fields: { text: { type: "markdown", hint: "What is written on the pad.", placeholder: "Write anything" } },
    },
  },
  pages: { pad: { label: "Pad", shows: "pad" }, history: { label: "History", shows: "history" } },
  widgets: { pad: { name: "Pad", shows: "pad", sizes: ["fill", "tall"], places: ["sidebar", "home_screen"] } },
});
```

The app has no entry points and no build configs. The other names it is known by, such as `X_PAD`, `pad.db` and
`x-pad://`, come from its id; an app older than the manifest gives its own in `env_prefix`, `database_file`,
`backup_prefix`, `link_scheme` and `migrations_owner`.

## Entities

Each key of `entities` is one kind of entity, named as its calls name it. `task` gives `list_tasks`, `get_task`,
`add_task`, `update_task` and `remove_task`, the table `tasks`, a history and the item calls other programs read.

Each says its `label`, its `fields` and, for most, which of them `add_` takes, `add_with`. An entity can also be the only
one of its kind (`single`), or part of another whose history then keeps it (`part_of`). [The app's
schema](./schema.md#entities) lists every key, field type and default.

`npm run db:generate` writes a migration into `migrations/` after a change to the fields. The build reads that folder,
so nothing imports it.

## Commands

A command is a call of the app's own, made by the page, the API and MCP alike. `commands` is given the function that
makes one, which types `run` by what the command takes:

```ts
commands: (command) => ({
  finish_task: command({
    does: "Marks a task done.",
    takes: { id: "text", note: { type: "text", hint: "What to add to its notes.", optional: true } },
    run: ({ entities, database }, { id }) => entities.task.update(id, { done: true }),
  }),
}),
```

One whose name starts with `list_`, `get_`, `search_`, `lookup_` or `export_` only reads. `destructive` makes an MCP
client ask first, and `page_only` keeps the command to the app's own page. The app's own functions call it with one
object, `commands.finish_task({ id })`.

## Functions, by where they run

```ts
daemon: {
  schedules: {
    sync_from_caldav: { every: "15m", run: ({ commands }) => read_calendar(commands) },
    tidy: { cron: "0 3 * * *", run: ({ entities }) => remove_old(entities) },
  },
  on: {
    "task.changed": ({ notify }, task) => remind(notify, task),
    "task.removed": (_tools, id) => forget(id),
  },
  services: {
    player: ({ context }) => {
      const player = start_player(context.profile);
      return () => player.stop();
    },
  },
},
web: {
  views: { deck: ({ commands }, parts) => <Deck load={commands.get_task_count} /> },
  shortcuts: { "mod+n": { label: "Show the tasks", run: ({ open }) => open("tasks") } },
},
```

- **`daemon`** runs wherever the app's daemon does: on a computer, on a phone and in the web server. `host` says which.
- **`server`** takes the same parts and runs in the web server alone, beside `daemon`'s.
- **`web`** is the page: `views` for what no entity's page shows, `page_parts` for what a page says with a function, such
  as its badge, `shortcuts`, and the rest of what `render_app` takes, such as `use_chrome` and `default_page`.
- **`desktop`** is the window and tray: `default_size`, `min_size`, `tray` and `external_schemes`.
- **`android`** is the phone's side: `shared_text`, where [text from other apps](./the-phone.md#text-from-other-apps) goes,
  and the daemon's `handlers`, `permissions` and `components`.
- **`package`** is what the packages say: `categories`, `flatpak_permissions`, and `launcher_actions`, what a right click
  on the app's icon offers, the first five pages of the sidebar unless given.
- **`dev.seed`** fills a development database, `npm run seed -- <file>`, and `dev.server_config` holds
  [the server's config keys](#the-servers-config) beside its database and backups folder.

A schedule with `every` runs as the daemon starts and then that often; one with `cron` runs at its times. No schedule
runs twice at once. An event comes after a change by anyone, on this device or by sync; what changed while the daemon
was stopped is not told of. A service starts with the daemon, and what it gives back stops it, or is an object of
[`stop`, `before_restore` and `after_restore`](./schema.md#the-daemon-and-the-server). A function that throws is said in
the log and the rest carry on, except that a `before_restore` that throws refuses the restore. Every device's daemon
runs them, so work that must happen once, such as writing to an outside calendar, has to bear being done by two devices.

Each function is handed `commands`, every call the app answers, and `entities`, the same calls by entity. In the page
they answer with a promise. The daemon's also get `notify`, `withdraw`, `context`, the whole
[`HostContext`](./services-and-jobs.md), and `calls_as`, which gives the same calls made as another caller, such as
`calls_as("engine").commands.finish_task({ id })` for the app's own assistant.

## Pages and widgets

`pages` lists the sidebar in order. `shows` names an entity, `"history"` or one of `web.views`. An entity's page is its
table with its form, where a link is picked from the entities it points at, or for a `single` one its text, saving
itself. A [widget](./widgets.md) shows an entity the same
way, with `fields`, `filter`, `sort` and `limit`.

## One file or many

An app can be one file. Each host's build takes only its own parts of the object, then the imports and the top-level
code only the other parts used, so a daemon's Node code can sit beside the page's React. An app that writes JSX in it
names the file `src/app.tsx`. A build that finds a Node module in a part the page runs says so.

Two rules let the build see the parts:

- The object is written out in `define_app({ … })`, and each part is named there: no spread and no computed name.
- `src/app.ts` exports it as its default.

Move a part to a file of its own where that reads better; how the app runs does not change. A function in its own file
takes its types from the entities and commands, so those are in files of their own by then too:

```ts
// src/entities.ts
export const entities = define_entities({ task: { … } });
// src/commands.ts
export const commands = define_commands(entities, (command) => ({ … }));
// src/deck.tsx
export function deck({ commands }: PageToolsOf<typeof entities, typeof commands>) { … }
// src/app.ts
export default define_app({ …, entities, commands, web: { views: { deck } } });
```

Write them with those functions: `define_commands` is how the page's build finds commands in another file and leaves
out what they run.

## What the app still has

`package.json`, `tsconfig.json`, `app.json`, `migrations/`, `resources/icon.svg`, `nix/flake.nix` with its lock,
`.github/`, its docs, and tests of its own functions. `app.json` holds the manifest's names and ports for Nix, which reads no TypeScript;
`npm run facts` writes it, and a build refuses one that is out of date. `src/app.css` and `src/public/` are used when
they are there.

X-App does the work of these files, and uses one the app has instead of its own:

| File | Without it |
| --- | --- |
| `config.example.json` | [The server's config](#the-servers-config) comes from the manifest. |
| `config/vitest.config.ts` | `x-app test` runs on X-App's preset, with the [coverage floor](./testing.md#the-coverage-floor) in `package.json`. |
| `tests/conformance.test.ts` | `x-app test` adds the test: `manifest_findings(app)`, which checks the app against the Application Standard, its migrations against its entities, and `app.json`. |
| `config/conformance-baseline.json` | [The baseline](./checks-and-releases.md#the-baseline) is empty. |
| `nix/shell.nix` | `nix develop ./nix` gives the same shell. |
| `resources/icon.png` | The desktop build draws it from `resources/icon.svg` into `out/main/icon.png`. |

A picture the docs show, such as `docs/public/icon.svg`, stays in the repository: a site that mounts the docs fetches
only their folder.

## The files X-App writes

GitHub, Nix and editors look for some files in the repository itself. `npx x-app files` writes them, from the same
templates as `x-app-new`, the name and desktop package in `app.json`, and whether `package.json` has the scripts
`build:desktop` and `build:android`. Run it after an update of X-App or a change to those, and commit what it writes.
`npx x-app files --check` lists what differs and writes nothing.

| File | What the app may add |
| --- | --- |
| `.github/workflows/ci.yml` | Inputs of `app-ci` and steps after it, steps of the `nix` job, and jobs |
| `.github/dependabot.yml` | Packages to ignore, then entries for other folders |
| `.gitignore` | Ignored paths |
| `nix/flake.nix` | Inputs, and outputs laid over X-App's |
| `AGENTS.md` | Anything above or below X-App's part |
| `.oxlintrc.json` | Anything; it only has to extend X-App's preset |
| `nix-cache.yml`, `nix-lock-update.yml`, `x-app-upgrade.yml`, `code-analysis.yml` and `dependabot-auto-merge.yml` in `.github/workflows/`, `tsconfig.json`, `LICENSE`, and `CLAUDE.md`, a link to `AGENTS.md` | Nothing |

X-App rewrites only what is marked as its own. In the first five, comments mark X-App's parts and say what goes between
them; everything outside a part stays as it is:

```yaml
      - id: ci
        uses: x-tech-laboratories/X-App/.github/actions/app-ci@main
        # ── The app's own inputs of app-ci and steps after it go below ──
        with:
          extra-checks: descriptions
  # ── X-App's part, written by npx x-app files ──
```

The other five workflows are X-App's whole, which their first line says. Any workflow without that line is the app's own.
What an app writes below a part can change what the job above it does, such as `continue-on-error: true` on the `ci` job:
that is left to the app's own review, and no check looks for it.

A desktop app's flake has WPE-Node as an input, for the package on the system's WebKit and, when it asks for it,
[the one X-DE loads](./the-desktop.md#inside-x-de). A package of the app's own is one more output, such as
`packages.x86_64-linux.agent = inputs.nixpkgs.legacyPackages.x86_64-linux.callPackage ./agent-package.nix { };`.

The command shows, line by line, what it is about to change in a file, and deletes none. It keeps, names and fails on:

- a file without its marks, or with some of them damaged, unless it holds the same lines as X-App's in any order. Ignored
  paths, and an `AGENTS.md` without the shared sections, get X-App's part added instead, since nothing is lost by it;
- a `LICENSE` or `tsconfig.json` that says something else, a lint config without the preset, and a `CLAUDE.md` that is no
  link. These hold no mark.

`npx x-app files --replace <path>` writes such a file anew, after showing the lines that go. Those the app needs go back
outside X-App's parts by hand. In `.gitignore` and `AGENTS.md` it keeps the app's own paths and `##` sections. A `CLAUDE.md`
is never replaced: move what it says into `AGENTS.md` and delete it.

The [`files` check](./checks-and-releases.md#change-checks) holds a change to all this.

## The server's config

`x-app dev server` runs on a database and a backups folder in `dev-data/server/`, with the keys of
`dev.server_config` beside them:

```ts
dev: { server_config: { plugins_folder: "dev-data/plugins", logging: { retention_days: 30 } } },
```

`npx x-app config` prints the whole of it, to start a server's own config file from; [The server](./the-server.md) lists
what else a config takes. The file `<PREFIX>_CONFIG` names wins over it, and so does a `config.example.json` in the app.

## The x-app command

| Command | What it does |
| --- | --- |
| `x-app build [web] [server] [desktop] [android]` | Builds the targets named, or the page and its server. |
| `x-app dev [desktop\|web\|server]` | Runs one while it is being worked on. |
| `x-app test [--coverage]` | Runs the app's tests and X-App's checks of the app, with any of Vitest's own options and file names. |
| `x-app config` | Prints the server's whole default config. |
| `x-app db` | Writes a migration for what changed in the entities. |
| `x-app files [--check] [--replace <path>]` | Writes [the files X-App keeps](#the-files-x-app-writes), or lists those that differ. |
| `x-app facts [--check]` | Writes `app.json`, or checks it is current. |
| `x-app seed <file> [--reset]` | Makes a development database from `dev.seed`. |

The entries and packagers' configs it writes are in `out/entries/`, made afresh by every run but those of `test`,
`config` and `files`.

## Moving an app onto it

An app on `define_app` from `app/define` keeps working. It moves by giving `features` its `define_feature` parts as they
are, then turning them into `entities` and `commands` one at a time. The other options of the older `define_app`, such as
`settings`, `synced_files` and `host_tables`, are given as they were.

- A feature kept in `features` keeps its own migrations and its own count of them.
- `entities` count their migrations under `migrations_owner`, so an app whose entities were one feature gives that
  feature's id.
- An entity keeps the names it has on people's devices with `table`, `column`, `aliases` and `history_name`; see
  [Moving an older app](./schema.md#moving-an-older-app).

## Modules

- `@x-tech-laboratories/x-app` (`app/manifest`): `define_app`, `define_entities`, `define_commands`, `PageToolsOf`, `DaemonToolsOf`
- `app/manifest_checks`: `manifest_findings`
- `app_files`: `app_files`, `files_behind`
