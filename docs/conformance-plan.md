# Conformance plan

How the [Application Standard](https://x-tech-laboratories.github.io/standards/application/) and the
[Design Guidelines](https://x-tech-laboratories.github.io/standards/design/) become checks that code runs, so a pull
request that breaks a rule fails, and the [Standards Matrix](https://x-tech-laboratories.github.io/standards/matrix/)
is written by those checks instead of by hand.

Read from `main` of X-App, the standards site and fourteen apps (X-Backups, X-Books, X-Budget, X-Chat, X-Control,
X-Dev, X-Fitness, X-Media-Tracker, X-Monitor, X-Music, X-Nix, X-Stream, X-Tasks, CODEX) on 2026-12-16.

## Findings

What is checked today:

| Mechanism | Where | What it enforces | Used by apps |
| --- | --- | --- | --- |
| `tsc -b` with X-App's `config/tsconfig/base.json` | `app-ci` | strict, `verbatimModuleSyntax`, `erasableSyntaxOnly` (no `enum`, `namespace`, parameter properties), unused code | every app on `app-ci` |
| Coverage floor | `app-ci` (`npm run coverage`, then `git diff --exit-code`) | the floor is met, and a raised floor is committed | every app on `app-ci` |
| `oxlint` | `app-ci` | oxlint's defaults only; no shared preset, one app (X-Nix) with an `.oxlintrc.json` | every app on `app-ci` |
| `x-app-check` | X-App's `change_checks` | on a diff: Conventional Commits and `Assisted-by`, secrets, leftovers (console, debugger, TODO without issue, commented-out code), one-line comments, coverage floor never lowered or excluded, imports of wrapped libraries, dependency licences | **none**: no app's CI runs it |
| Standards Matrix | standards site | every column | written by hand |

What the code looks like against the rules a script can see (a grep over each app's `main`; counts are candidates,
not confirmed violations):

* Repository hygiene is already met everywhere: `engines`, the GPL licence, the standard script names, no
  `CHANGELOG.md`, Dependabot's `x-tech` group and cooldown exemption, the auto-merge workflow, `merge_group` in CI and a
  64 by 64 `resources/icon.svg`.
* Code-level drift sits in a few apps: X-Stream (167 relative imports without an extension, 14 default-exported
  components, 2 camelCase files, 3 raw colours in CSS, 10 rendered tests without the jsdom line), X-Nix (11 rendered
  tests without the jsdom line, 7 TODOs naming no issue, 3 uses of `child_process`, which are its real work of running
  `nix`), tests querying by class in X-Tasks (7), CODEX (5), X-Dev (4), X-Fitness and X-Media-Tracker (2 each), and
  CODEX's two coverage excludes.
* The gaps that matter are feature-level, the ones the Matrix lists: no item calls, no History page, no import and
  export, no plugins, no Notifications section. No file scan sees those. `define_app` and `define_feature` are plain
  data (features, methods, `api_spec`, histories, ports, `link_scheme`, `sync`), so a test that imports an app's
  definition, starts it on a seeded store and renders its pages can.

Conclusions:

1. The cheapest gain is turning on what exists: `x-app-check` already covers commits, secrets and wrapped imports, and
   no app runs it.
2. Per-file code rules belong in oxlint, which all apps already run: a shared preset from X-App, built-in rules where
   oxlint has them and an `x-app` JS plugin for the rest.
3. Whole-repository rules (layout, configs, workflows, icon, CSS, README) belong in `x-app-check` as checks over the
   tree instead of the diff.
4. Feature rules belong in a conformance suite X-App ships and every app runs from one test file.
5. Settings on GitHub (rulesets, merge queue, labels, Pages, releases) need the GitHub API, from a scheduled audit.
6. Every check reports in one JSON shape keyed by rule id and standard section, and the Matrix is generated from it.

## Design

```mermaid
flowchart LR
  std[Application Standard<br/>rule ids per section] --> L[oxlint preset<br/>+ x-app plugin]
  std --> T[x-app-check<br/>tree checks]
  std --> D[x-app-check<br/>diff checks]
  std --> C[conformance suite<br/>vitest]
  std --> O[org audit<br/>GitHub API]
  L --> CI[app-ci on every PR]
  T --> CI
  D --> CI
  C --> CI
  O --> S[scheduled in X-App]
  CI --> J[JSON results<br/>rule, section, outcome]
  S --> J
  J --> M[Standards Matrix<br/>generated]
```

Five mechanisms, one report:

| Layer | Runs | Sees | Ships as |
| --- | --- | --- | --- |
| Lint | `npm run lint` in `app-ci` | one file's syntax tree | `config/oxlint.json` preset and `dist/oxlint_plugin.js` in X-App; an app's `.oxlintrc.json` extends the preset |
| Tree checks | `x-app-check --tree` in `app-ci` | the whole checkout: files, `package.json`, configs, workflows, icon, CSS, README, `nix/` | new checks in `change_checks` |
| Diff checks | `x-app-check` on pull requests in `app-ci` | what a change added or removed, against the base | the existing checks plus new ones |
| Conformance suite | `npm test` | the app's `define_app`, run on a seeded store, its pages rendered in jsdom | `@x-tech-laboratories/x-app/conformance`; run by `x-app test`, or from `tests/conformance.test.ts` in an app not yet one object |
| Org audit | a scheduled workflow | each repository's settings through the GitHub API, and code shared between apps | a script and workflow in X-App |

Rules have ids of the form `<section>/<rule>`, such as `code/relative-import-extension` or `items/link-scheme`, and
every finding names its id, so a finding links to the line of the standard it enforces.

Rolling out without breaking every app at once: a rule lands in X-App as a warning, Dependabot's `x-tech` group carries
it to every app, and each app commits a baseline, `config/conformance-baseline.json`, of the findings it has today, by
rule. Like the coverage floor, the baseline only shrinks: a finding not in it fails, a fixed finding must be removed
from it in the same change, and the diff check refuses a change that grows it. A rule moves from warning to failing once
no app's baseline holds it.

A deviation the standard allows is a waiver in `package.json`, under the `"x-app-check"` key that is read as it was at
the base, naming the rule and the README heading that states the limit: `"waive": { "platforms/android": "#deviations" }`.
The tree check fails a waiver whose README heading is missing. This is the standard's own rule ("a deviation is written
down in the app's `README.md` with the limit that forces it") made checkable.

## Rule catalogue

Mechanism: **L** lint, **T** tree check, **D** diff check, **C** conformance suite, **O** org audit. Today: ✅ already
enforced, ➖ not yet.

### Code conventions

| Rule | Standard | Mech. | How | Today |
| --- | --- | --- | --- | --- |
| `code/strict-flags` | base tsconfig flags | T | `config/tsconfig.base.json` extends X-App's preset and no target config turns a flag off | ➖ (tsc runs, flags can be loosened) |
| `code/no-enum-namespace` | `erasableSyntaxOnly` | — | already a compile error | ✅ |
| `code/relative-import-extension` | relative imports end in `.ts`/`.tsx` | L | `import/extensions` | ✅ |
| `code/import-type` | type-only imports use `import type` | L | `typescript/consistent-type-imports` (and `verbatimModuleSyntax`) | ✅ |
| `code/snake-case` | snake_case functions, variables, files; PascalCase types and components | L | `x-app/naming` plugin rule; file names in T | ✅ plugin |
| `code/no-default-export-widget` | widgets are named exports | L | `import/no-default-export` on `src/**/*.tsx`, config files exempt | ✅ |
| `code/no-ui-classes` | components are functions | L | `x-app/no-class-component`: no class extending `Component`/`PureComponent` | ✅ plugin |
| `code/esm-only` | no `"type": "commonjs"` | T | `package.json` | ✅ |
| `code/one-line-comments` | comments are one plain line | D | existing `comments` check | ✅ (not run) |
| `code/todo-names-issue` | a `TODO` names its issue | L, D | `x-app/todo-issue` tree-wide; existing `leftovers` on the diff | ✅ plugin and diff |
| `code/no-debug-leftovers` | — | L, D | `no-console` (allowing `console.error`/`warn` in servers), `no-debugger` | ✅ diff (not run) |
| `code/no-secrets` | secrets never in the repo or config examples | D, T | existing `secrets` check; T scans `config.example.json` for values in keys named like `password`, `token`, `secret` | ✅ diff (not run) |
| `code/commits` | Conventional Commits, `Assisted-by` | D | existing `commits` check, plus the `title` check on the PR title from the event payload | ✅ |
| `code/licence` | GPL-3.0-or-later in `package.json` and `LICENSE` | T | field, and `LICENSE` matches the GPL-3 text | ✅ |
| `code/oxlint-override-reason` | an override has a one-line reason | T | every rule in `.oxlintrc.json` turned off or down has a comment on its line | ➖ |

### Shared code and libraries

| Rule | Standard | Mech. | How | Today |
| --- | --- | --- | --- | --- |
| `shared/wrapped-imports` | an app never imports a library X-App wraps | L, D | `no-restricted-imports`: `drizzle-orm`, `@tiptap/*`, `@tanstack/react-table`; existing `x-app` check on the diff | ✅ diff (not run) |
| `shared/rejected-libraries` | rejected: tinykeys, hotkeys-js, electron-window-state, dnd-kit, pragmatic-drag-and-drop, CRDT libraries | L, T | `no-restricted-imports`, and the same names refused as dependencies | ✅ |
| `shared/no-own-copies` | an app keeps no copy of an X-App piece | O | clone detection across apps and X-App (token hashes of functions over a size floor); a clone is a finding naming both files | ➖ |
| `shared/one-object` | an app is one `define_app` object and has no entry points or build configs of its own | T | `src/app.ts` or `src/app.tsx` and `app.json` are there and `src/{server,daemon,main,preload}` are not; an app not yet moved holds one-line entries | ➖ |
| `shared/version-ranges` | caret ranges of X-App and Halon; one copy of React and Fastify | T | `package.json` ranges; `package-lock.json` holds one `react` and one `fastify` | ➖ |
| `shared/format-helpers` | durations, sizes and times through X-App | L | `no-restricted-imports` of `pretty-bytes`, `parse-duration`, `dayjs`; `no-restricted-properties` on `toLocaleDateString` and friends in `src/web` (warning) | ➖ |

### Stack, layout and scripts

| Rule | Standard | Mech. | How | Today |
| --- | --- | --- | --- | --- |
| `stack/versions` | Node 24, TypeScript 7, React 19, Vite 8, Fastify 5 | T | `engines` and the ranges in `package.json` | ✅ |
| `stack/dev-dependencies` | vitest, coverage-v8, oxlint, typescript; jsdom and Testing Library with widgets | T | `devDependencies`, the latter when `tests/**/*.test.tsx` exist | ➖ |
| `layout/files` | the reference layout | T | an app that is one object: `app.json`, `src/app.ts`, `nix/flake.nix`, `README.md`; any other: `src/app.ts` with `define_app`, `src/server/main.ts`, `src/web/{index.html,main.tsx,app.css}`, `tests/`, `docs/`, `nix/{app.nix,flake.nix,flake.lock,shell.nix}`, `config.example.json`; desktop adds `src/daemon|main|preload` and `config/electron.vite.config.ts`; Android adds `capacitor.config.json`, `config/vite.android.config.ts` and an ignored `android/` | ✅ |
| `layout/config-folder` | tool configs live in `config/` | T | no `vite.config.*`, `vitest.config.*`, `electron.vite.config.*` or `tsconfig.*.json` at the root; root `tsconfig.json` holds `references` only | ✅ |
| `layout/scripts` | script names and commands | T | `dev:server`, `dev:web`, `build`, `start`, `test`, `coverage`, `lint`, and `db:generate` where there is a Drizzle schema, each with the standard command | ✅ |
| `layout/nix-matches-app` | — (one fact in two places) | T | `nix/app.nix`'s `port`, `sync_port`, `env_prefix`, `database_file` and `name` equal `define_app`'s; read by evaluating `app.ts` in the conformance suite, or by `nix eval` | ➖ |
| `layout/shared-is-portable` | `src/shared` imports nothing from the DOM or `node:` | L | `no-restricted-imports` of `node:*` and `no-restricted-globals` of `window`/`document` under `src/shared` | ✅ |
| `layout/page-bundle` | the page imports only types from stores | L | `x-app/web-imports-types-only`: under `src/web`, an import from a store, schema, migrations, `src/server` or Drizzle is `import type` | ✅ plugin |
| `layout/no-shell-out` | a daemon never shells out when Node does the job | L | `no-restricted-imports` of `child_process` in `src/server|daemon|agent`, waived per file with a reason (X-Nix runs `nix`) | ✅ |

### Data, sync and security

| Rule | Standard | Mech. | How | Today |
| --- | --- | --- | --- | --- |
| `data/no-autoincrement` | ids every device can make | L, C | `x-app/no-autoincrement` in `schema.ts`; C reads each table's columns and refuses an auto-incrementing key | ✅ plugin |
| `data/released-migrations` | a released migration is never edited | D | a change that edits or deletes a migration file present at the last release tag fails (the `migrations` check) | ✅ |
| `data/read-only-naming` | a call that only reads is named `list_`, `get_`, `search_`, `lookup_` or `export_` | C | each read-named call runs on a seeded store with small and ordinary arguments drawn from its `api_spec` schema; the store's rows must be unchanged (`read_only_findings`) | ✅ |
| `data/synced-tables` | every table syncs, device-only settings listed | C | `synced_tables` covers every schema table not in `local_keys`/`local_columns`; every synced table has a primary key | ➖ |
| `sync/own-sync` | no own sync, no CRDT, no file-sync of the database | L, T | `no-restricted-imports` of CRDT libraries and PouchDB; `define_app` has `sync` on unless waived | ➖ |
| `sync/peer-port` | sync port from 10000 to 32767 | C | `ports.peer` in range | ✅ |
| `security/tls-checks` | never turn certificate checks off | L | `x-app/no-insecure-tls`: `rejectUnauthorized: false`, `NODE_TLS_REJECT_UNAUTHORIZED`, `strictSSL: false` | ✅ plugin |
| `security/secret-settings` | settings holding another service's key are marked secret | C | a setting named or drawn like a credential carries `secret: true` | ✅ |
| `security/secrets-from-files` | a channel's password is read from a file | T | `config.example.json` keys for secrets end in `_file` | ➖ |
| `security/export-leaves-out-secrets` | exports and API answers leave out keys | C | settings holding planted secrets are exported and fetched through the API; the planted values must not appear | ✅ |

### Security

Security findings take no baseline. Dependency advisories block what a pull request adds and what ships at high or
critical severity, and report the rest (the owner's choice of 2026-12-16).

| Rule | Standard | Mech. | How | Today |
| --- | --- | --- | --- | --- |
| `security/dependency-advisories` | — (owner's rule, 2026-12-16) | D | the `advisories` check: `npm audit` at the base and now; fails on an advisory the change adds, at any severity, and on a high or critical one in production dependencies; warns on the rest | ✅ |
| `security/advisory-follow-up` | — (owner's rule) | O | a weekly audit opens a `security` issue for each advisory left, and Dependabot security updates send the fixes | ➖ |
| `security/code-scanning` | — (owner's rule) | O | every repository runs CodeQL once a week through `code-analysis.yml`, never on a pull request; its default setup is off, and no ruleset requires code scanning results | ➖ |
| `security/secret-scanning` | secrets never in the repo | O, D | GitHub secret scanning with push protection; the `secrets` diff check | ✅ diff |
| `security/dangerous-code` | — (owner's rule) | L | `no-eval`, `no-implied-eval`, `no-new-func`, `no-script-url`, `react/no-danger`, `react/jsx-no-target-blank` and `react/jsx-no-script-url` as errors in the preset (`x-app/no-insecure-tls` comes with the plugin) | ✅ |

### API, items and accounts

| Rule | Standard | Mech. | How | Today |
| --- | --- | --- | --- | --- |
| `api/spec-described` | every call described in plain words, each argument with a schema | C | every method's description and argument schemas are non-empty (existence is already a compile error) | ✅ |
| `api/served` | `POST /api/call/<method>`, `/api/openapi.json`, `/api/mcp` | C | the server started with Fastify's `inject`: OpenAPI is valid 3.1 and lists every call; MCP lists every call but `page_only` ones | ➖ |
| `api/page-only` | `page_only` refused for every token | C | each `page_only` call made with a bearer token is refused | ➖ |
| `items/calls` | the four item calls, and `get_item_texts` when a kind has text | C | the methods exist; their answers on the seeded store have the shape the standard gives (`snippet` ≤ 200 characters, text ≤ 256 KB, `is_truncated`, `format` plain or markdown) (`item_findings`) | ✅ |
| `items/link-scheme` | links are `x-<app>://<kind>/<id>` | C | `link_scheme` is `x-<id>`; every item's `link` parses to its kind and id | ✅ |
| `accounts/words` | "Sign in", "Sign out", never "Log in" | L | `x-app/sign-in-words` over JSX text and string literals in `src/web` | ✅ plugin |
| `accounts/no-users` | no users, roles or Users page | L | `x-app/no-user-roles` (warning): tables or calls named `users`, `roles` | ➖ |

### Settings, history, import and export, plugins, notifications

| Rule | Standard | Mech. | How | Today |
| --- | --- | --- | --- | --- |
| `settings/sections` | Settings page with its sections in order | C | render `SettingsPage` in jsdom: each feature's sections, then Sync, Backups, Notifications, Import and export, Plugins, Tokens, Daemon settings, by heading role | ➖ |
| `shell/sidebar-foot` | the foot's order, nothing in the top bar | C | render the `Shell`: sync button, the app's rows, theme, account and Sign out, Settings last | ➖ |
| `history/kept` | items keep a history; a History page | C | every feature with an item kind has a history; the History page is registered | ➖ |
| `backups/kept` | daily backups, before every replace | C | an import and a restore on the seeded store each leave a backup behind | ➖ |
| `transfer/formats` | every catalogue as JSON and CSV, settings as one JSON file | C | each catalogue exports and re-imports as JSON and CSV into equal rows; settings round-trip; a file for another app or a newer version is refused | ➖ (in X-App since 0.221.4: `catalogues`, the `transfer` calls; the check is not written) |
| `plugins/page` | every app's Settings has a Plugins section | C | `render_app` gives it; an app with plugins of its own passes its pages to `conformance_findings`, which looks for their host | ✅ `app/conformance` |
| `plugins/host` | the plugin host runs, a Plugins section, a README trust note | C, T | host started with the app's bundled plugins; T finds the trust note in the README | ➖ |
| `notifications/kinds` | a Notifications section, or a README note | C, T | `define_app` declares notifications, or the README says why there are none | ➖ |
| `platforms/targets` | web, desktop and Android, or the limit in the README | T | the desktop and Android files exist, or a waiver points at the README | ➖ |
| `i18n/text` | all user text translatable | L | `x-app/no-literal-jsx-text` in `src/web`, a warning until X-App's page text has moved into the message catalogue, which only the shortcuts window and the theme's rows in Settings have | ✅ plugin |

### Testing, CI, delivery and tracking

| Rule | Standard | Mech. | How | Today |
| --- | --- | --- | --- | --- |
| `tests/coverage-floor` | the floor only rises, nothing excluded | D, T | existing `coverage` check; T: `thresholds` with `autoUpdate`, `reporter: ['text']`, no `exclude` | ✅ diff (not run) |
| `tests/jsdom-line` | a rendered test starts with the jsdom line | L | `x-app/jsdom-pragma` on `tests/**/*.test.tsx` | ✅ plugin |
| `tests/query-by-role` | queries by role and text, never by class | L | `x-app/no-class-query`: `querySelector('.…')`, `getElementsByClassName`, `container.querySelector` in tests | ✅ plugin |
| `tests/no-network` | tests use no network | L | `x-app/no-network-in-tests`: `fetch`/`http.request` to a host other than localhost (warning) | ✅ plugin |
| `tests/follow-behaviour` | a change to behaviour changes a test | D | a `feat`, `fix` or `perf` change touching `src/` and no test is a warning (the `tests` check) | ✅ |
| `ci/workflow` | the CI workflow's triggers and jobs | T | `on` holds `push: main`, `pull_request`, `workflow_dispatch`, `merge_group`; the work runs in the queue, not on the pull request; jobs `ci` and `nix` use `app-ci` and `app-nix`; `android` and `linux` jobs exist exactly when the targets do; `release` uses `app-release` | ✅ |
| `ci/dependabot` | weekly npm, `x-tech` and `npm` groups, cooldown exempt; auto-merge workflow | T | `.github/dependabot.yml` and `dependabot-auto-merge.yml` | ✅ |
| `ci/ruleset` | "Protect main", required `ci` and `nix`, not strict, squash merge queue, auto-merge | O | rulesets and repository settings through the API | ➖ |
| `delivery/release` | every push to `main` that ships something releases `v<version>.<run>` with each target's packages | O | the latest release's name and assets | ➖ |
| `tracking/files` | no `CHANGELOG.md`; `ROADMAP.md` has no checkboxes; no to-do files | T | file names and checkbox lines | ✅ |
| `tracking/labels` | default labels plus `chore` and `security` | O | labels through the API | ➖ |
| `docs/screenshots` | the README and the docs each show the UI in use, with sample data | T | a described picture from `docs/public/assets/screenshots/` in each; whether it is current and shows sample data is read by a person | ✅ files |
| `docs/pages` | docs on GitHub Pages | O | Pages is on and its site answers | ➖ |

### Styling and branding

| Rule | Standard | Mech. | How | Today |
| --- | --- | --- | --- | --- |
| `style/tokens-only` | `app.css` holds layout only and uses tokens | T | CSS under `src/web` holds no hex, `rgb()`, `hsl()` or named colours outside `var()` fallbacks, and no `font-family` other than a token | ✅ |
| `style/flat-cards` | cards are flat: a hairline border, never a shadow | T | no `box-shadow` other than `none` in CSS under `src/` | ✅ |
| `style/no-circular-pictures` | no circular pictures | T | no `border-radius` of `50%` or of hundreds of pixels in CSS under `src/` | ✅ |
| `style/halon-once` | Halon imported once | T | one import each of `halon-tokens.css` and `halon.css` | ➖ |
| `style/no-theme-switch` | no own theme switch | L | `x-app/no-own-theme`: writes to `data-theme`, `color-scheme` or `prefers-color-scheme` listeners in `src/web` | ✅ plugin |
| `brand/name` | `X-<Word>`, `x-<word>` for packages | T | package name and `define_app`'s `name` | ➖ |
| `brand/icon` | the hexagon, the viewBox, a title, one colour | T | `resources/icon.svg` parsed: `viewBox="0 0 64 64"`, the hexagon path exactly, `<title>` equal to the app's name, fill `#0088ff` only, no `text`, gradient or filter | ✅ |
| `brand/icon-generated` | every size generated from the SVG | T | `x-app-icons --check` regenerates into a temporary folder and compares | ➖ |

### Left to people

Some rules are judgments no script decides, and stay in review and in the Matrix's hand-written notes: whether a
feature could run in the daemon, whether a widget is reusable and belongs in X-App, whether a library matches the
in-house behaviour feature by feature, whether a comment says what the code does not, whether a test is named for its
behaviour, whether an issue is about the app rather than the owner's setup, and whether `ROADMAP.md` stays high-level.
Clone detection (`shared/no-own-copies`) and the conformance suite narrow the first two.

## Plan

Each step is one X-App pull request and one GitHub issue in X-App; apps pick it up through Dependabot's `x-tech` group.

1. **Run what exists.** `app-ci` gains a step that runs `npx x-app-check --base origin/$GITHUB_BASE_REF` on pull
   requests. `x-app-check` gains `--json` (rule, section, file, line, outcome) and `--baseline`. Every app commits its
   first baseline in the same Dependabot bump.
2. **Shared oxlint preset.** `config/oxlint.json` in X-App with the built-in rules above (`import/extensions`,
   `typescript/consistent-type-imports`, `import/no-default-export` on `.tsx`, `no-restricted-imports`,
   `no-restricted-globals`, `no-console`); `x-app-new` writes an `.oxlintrc.json` that extends it, and a tree check
   fails an app whose config does not. X-Stream's 167 imports and 14 default exports go into its baseline, or are
   fixed with `oxlint --fix` where the rule fixes.
3. **The `x-app` oxlint plugin.** `src/oxlint_plugin.ts` with `naming`, `todo-issue`, `no-class-component`,
   `web-imports-types-only`, `no-autoincrement`, `no-insecure-tls`, `sign-in-words`, `jsdom-pragma`, `no-class-query`,
   `no-network-in-tests`, `no-own-theme`, `no-literal-jsx-text`; each rule with a test in `tests/oxlint_plugin.test.ts`
   on fixtures that pass and fail. All twelve are in.
4. **Tree checks.** `x-app-check --tree` runs the T rules over the checkout, waivers included. The checks are plain
   functions on file texts, tested like the diff checks.
5. **New diff checks.** `data/released-migrations`, `tests/follow-behaviour` (warning), the PR title, and a baseline
   that only shrinks. All are in: the `migrations`, `tests` and `title` checks.
6. **Conformance suite.** `@x-tech-laboratories/x-app/conformance` exports `describe_conformance(app, { seed })`,
   which an app calls from `tests/conformance.test.ts`; `x-app-new` writes that file. It starts with the static parts
   (spec descriptions, ports, link scheme, schema keys, synced tables, nix values), then the seeded runs (read-only
   calls, item shapes, transfer round-trips, backups before replace), then the rendered pages (Settings sections,
   sidebar foot).
7. **Org audit.** A scheduled X-App workflow reads every X-Tech repository's ruleset, merge queue, auto-merge, labels,
   Pages and latest release through a read-only token, runs clone detection across the apps' `src/`, and writes the
   JSON results as a workflow artifact and job summary.
8. **Generated Matrix.** The standards site's build reads the latest results of each app's CI and of the org audit
   and writes the Matrix's cells: ✅ every rule of the column passes, 🟡 some do, ❌ none do, ➖ waived with a README
   reason. The "What each app still lacks" lists come from the failing rules' messages.
9. **Tighten.** A rule leaves warning for failing once no baseline holds it; the order follows the Matrix's migration
   order.

## Open questions

* Whether rule ids go into the standard's text beside each rule, which changes the standard and needs the owner's
  approval.
* Whether `x-app-check` stays the one command for the tree and diff checks, or the tree checks become a command of
  their own.
* Where the org audit's token lives and whether it may open issues, or only writes a report.
