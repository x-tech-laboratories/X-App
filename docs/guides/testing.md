---
title: Testing
description: The test preset and its coverage floor, tests of an app's calls on a store in memory, the conformance checks, and rendered tests in jsdom.
sidebar:
  order: 24
---

# Testing

An app's tests run on Vitest with X-App's preset, which sets where tests live, the time zone and how coverage is
measured. Because an app is a declaration, most of its tests make its own calls on a database in memory, and one test
runs X-App's checks of the Application Standard against the app's description.

The Application Standard's rules for tests, coverage and CI are on its
[delivery page](https://x-tech-laboratories.github.io/standards/application/delivery/).

## Running them

`npm test` runs `x-app test`, and `npm run coverage` runs `x-app test --coverage`. Both take Vitest's own options and file
names, such as `npx x-app test tests/notes.test.ts`. The command runs the tests in `tests/` on X-App's preset, and adds
[X-App's checks of the app](#the-conformance-checks) as a test, so an app needs neither a test config nor a first test.

An app with a `config/vitest.config.ts` runs on that instead. So does an app that is not yet one object, whose scripts
call `vitest run --config config/vitest.config.ts`. It is the preset with the app's coverage floor merged in:

```ts
import { defineConfig, mergeConfig } from "vitest/config";
import { vitest_config } from "@x-tech-laboratories/x-app/config/vitest";

export default mergeConfig(
  vitest_config(),
  defineConfig({
    test: {
      coverage: {
        thresholds: {
          lines: 0,
          statements: 0,
          functions: 0,
          branches: 0,
        },
      },
    },
  }),
);
```

## What the preset does

`vitest_config()`:

- runs `tests/**/*.test.ts` and `tests/**/*.test.tsx`, with the React plugin;
- sets `TZ` to `UTC`, so every run reads local dates in the same time zone;
- runs X-App's base page through Vite, because it imports Halon's stylesheets, which only Vite can load;
- measures coverage of `src/**/*.{ts,tsx}` with the v8 provider and reports it to the terminal only;
- raises the floor of an app's own config by itself through `autoUpdate`.

## The coverage floor

`coverage_floor`, under the `"x-app-check"` key in `package.json`, is the least the tests may cover, in percent. One number
holds for lines, statements, functions and branches alike; `{ "lines": 97, "branches": 88 }` gives each its own:

```json
"x-app-check": { "coverage_floor": 99 }
```

An app that has none starts at 0, and its first `npm run coverage` writes one. An app with a config of its own keeps the
floor there, in `coverage.thresholds`. An app that drops its config moves the floor into `package.json` in the same change.

The floor rises only when a run beats it by two points, and then to one below the whole percent the run reached
(`coverage_ratchet(reached, floor)`). So coverage that moves a few tenths between runs never changes the floor.
One number follows the measure that is covered least. `npm run coverage` writes a raised floor into `package.json`, or into
the app's own config. Commit it with the change. Options such as `--maxWorkers=2` change nothing about that. A run narrowed to
some of the tests or the code, by file names, `-t`, `--shard` or `--coverage.exclude`, leaves the floor in `package.json` as it is and says so. In CI, the
`app-ci` action fails when that run changed a file, and the `coverage` change check fails a change that lowers the
floor or leaves code newly out of coverage (see [Checks and releases](./checks-and-releases.md)).

## Testing calls

A call is tested on a database in memory, opened with the app's schema and bound to the app's calls, as the page would
make them. This is one for an app on the older `define_app`, with a notes feature:

```ts
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { app } from "../src/app.ts";

describe("notes", () => {
  it("adds a note and lists it", () => {
    const database = new DatabaseSync(":memory:");
    app.open_store(database);
    const methods = app.bind_methods(() => database, () => undefined);

    const id = methods.add_note("Groceries");

    expect(methods.list_notes()).toEqual([{ id, title: "Groceries" }]);
  });
});
```

`open_store` runs every migration, so the test sees the tables as the app keeps them. The second argument of
`bind_methods` runs after each write; a test that does not watch for changes passes a function that does nothing.

## The conformance checks

`x-app test` runs `manifest_findings(app)` from `app/manifest_checks` on an app that is one object, and expects no
findings. It makes every check below on a store `dev.seed` filled, and checks the migrations against the records and
`app.json` against the manifest. An app with a `tests/conformance.test.ts` of its own runs that instead.

An app not yet one object makes the checks itself:

```ts
import { describe, expect, it } from "vitest";

import { conformance_findings, read_only_findings } from "@x-tech-laboratories/x-app/app/conformance";

import { app } from "../src/app.ts";

describe("the Application Standard", () => {
  it("finds nothing in the app's description", () => {
    expect(conformance_findings(app)).toEqual([]);
  });

  it("changes nothing in a call named as a read", async () => {
    expect(await read_only_findings(app)).toEqual([]);
  });
});
```

Each finding is `{ rule, message }`, its rule an id from X-App's conformance plan. `conformance_findings(app)` reads
the description alone:

- `security/secret-settings`: a setting named like a password, token, key or other credential, or drawn as a secret
  field, that is not marked `secret: true`;
- `security/export-leaves-out-secrets`: a secret setting, once set, that shows in the settings export or in
  `get_settings`;
- `api/spec-described`: a call with no description in its API spec;
- `items/link-scheme`: a link scheme other than the app's id;
- `sync/peer-port`: a sync port outside 10000 to 32767;
- `plugins/page`: an app with plugins of its own whose Plugins section is missing. It passes what it gives `render_app` as
  the second argument, `conformance_findings(app, app_pages)`; every other app has the section from `render_app`.

`read_only_findings(app)` opens a store in memory and makes every call named as a read (`list_`, `get_`, `search_`,
`lookup_` and `export_`) twice, with small and with ordinary arguments drawn from its API spec. A call that changes a
row is a `data/read-only-naming` finding.

`item_findings(app)` is the third check. It wants the item calls every app answers for other apps, and checks the items
and texts they give on the store against the standard's item shape (`items/calls`). An app
adds it to its test file once it answers for its items.

## Tests on a seeded store

`read_only_findings` and `item_findings` take a `seed`, which fills the store through the app's calls before the checks
run. It has the same shape as a seed script's, so an app can share one function between the two. A seed script makes
a development database of example data with `run_seed` from `app/seed`, as `<script> <file> [--reset]`. It refuses the
desktop app's real database in `~/.config/<id>`, and a file already there unless `--reset` is given.

```ts
// src/dev/seed_database.ts
import { run_seed } from "@x-tech-laboratories/x-app/app/seed";

import { app, type AppMethods } from "../app.ts";

export function seed(calls: AppMethods): void {
  calls.add_note("Groceries");
  calls.add_note("Holiday plans");
}

if (import.meta.main) run_seed(app, seed);
```

```ts
// tests/conformance.test.ts
import { seed } from "../src/dev/seed_database.ts";

it("changes nothing in a call named as a read, on example data", async () => {
  expect(await read_only_findings(app, { seed })).toEqual([]);
});
```

`seed_app_database(app, { file, reset, seed })` does the same work as `run_seed` without reading a command line.

## Rendered tests

A test that draws a widget is a `tests/<name>.test.tsx` whose first line names its environment, and the lint warns
when it is missing (`x-app/jsdom-pragma`). It imports `web/react/test_stubs` for its side effects: jsdom draws no
native popover or modal dialog and lays nothing out, so the stubs stand in for `showPopover`, `hidePopover`,
`showModal`, `close`, `matchMedia`, `scrollTo`, `ResizeObserver` and the text boxes a rich text field asks for.
The app installs `jsdom`, `@testing-library/react` and `@testing-library/dom`.

```tsx
// @vitest-environment jsdom
import "@x-tech-laboratories/x-app/web/react/test_stubs";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { Switch } from "@x-tech-laboratories/x-app/web/react/controls";

afterEach(cleanup);

it("hands on the new value", () => {
  const on_change = vi.fn();
  render(<Switch label="Compact list" checked={false} on_change={on_change} />);

  fireEvent.click(screen.getByRole("switch", { name: "Compact list" }));

  expect(on_change).toHaveBeenCalledWith(true);
});
```

Tests find what a person sees, by role and text; the lint warns at a query by class (`x-app/no-class-query`).

## Tests that reach servers

`test_helpers` holds what a test needs to reach a server or a repository on this machine: `free_port()` on the
loopback address, `temp_folder(name)`, `make_checkout(name)` for a git checkout on `main` with one commit,
`self_signed_certificate()` for localhost and 127.0.0.1, and `fetch_own_daemon(url, init)`, which reaches a daemon that
serves its web UI with a certificate it made itself. It checks no certificate, so it refuses, before connecting, any
host but this machine (localhost, a name under `.localhost`, 127.0.0.0/8 or ::1). The checkout needs git and the certificate needs openssl on the
`PATH`. Tests reach no host but this one, and the lint warns at one that does (`x-app/no-network-in-tests`).

## Modules

- `config/vitest`
- `app/conformance`
- `app/seed`
- `app/define`
- `web/react/test_stubs`
- `test_helpers`
