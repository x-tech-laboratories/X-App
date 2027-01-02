---
title: Checks and releases
description: The lint preset and the x-app plugin, the change and tree checks of x-app-check with their baseline, the CI actions an app uses, and keeping up with X-App releases.
sidebar:
  order: 25
---

# Checks and releases

An app keeps no lint rules, CI steps or release scripts of its own. It extends X-App's lint preset, is built, tested
and linted on every push to `main` by the `app-ci` action, and learns what changed in X-App from `x-app-upgrade`. All of it ships in the X-App package, so an update to X-App brings the newest checks to every app.

The Application Standard's rules for linting, CI and updates are on its
[delivery page](https://x-tech-laboratories.github.io/standards/application/delivery/) and its
[shared code page](https://x-tech-laboratories.github.io/standards/application/shared-code/).

## The lint preset

`x-app-new` writes an `.oxlintrc.json` that extends the preset, and `npm run lint` runs `oxlint`:

```json
{
  "extends": ["./node_modules/@x-tech-laboratories/x-app/config/oxlint.json"]
}
```

Security rules are errors, which fail the lint and which no baseline excuses: `no-eval`, `no-implied-eval`,
`no-new-func`, `no-script-url`, `react/no-danger`, `react/jsx-no-target-blank`, `react/jsx-no-script-url` and
`x-app/no-insecure-tls`. The rest are warnings: relative imports name their extension, type-only imports use
`import type`, no `console.log` or `debugger`, widgets under `src/` are named exports, no import of a library X-App
wraps or the standard rejects, nothing from `node:` in `src/shared`, and no `child_process` in `src/server`,
`src/daemon` or `src/agent`.

A use the code has to keep carries its reason on the line before it:

```ts
// oxlint-disable-next-line x-app/no-insecure-tls -- tests only, a daemon's own certificate
```

An app that loosens a rule for the whole repository does so in its `.oxlintrc.json`, with a one-line reason per rule.

## The `x-app` plugin

`oxlint_plugin` holds the standard's rules that oxlint's own cannot state. The preset loads it and scopes each rule:

| Rule | Where | What it finds |
| --- | --- | --- |
| `no-insecure-tls` | everywhere but `tests/` (error) | `rejectUnauthorized: false`, `strictSSL: false` or `NODE_TLS_REJECT_UNAUTHORIZED` |
| `no-class-component` | everywhere | a class that extends `Component` or `PureComponent` |
| `todo-issue` | everywhere | a `TODO`, `FIXME` or `XXX` comment that names no issue (`#123`) |
| `naming` | everywhere | a camelCase name for a variable, function or parameter the file makes |
| `sign-in-words` | `src/web` | "Log in" or "Log out" in text, where the standard says "Sign in" and "Sign out" |
| `no-own-theme` | `src/web` | `prefers-color-scheme`, `data-theme` or setting `colorScheme`, since Halon sets the theme |
| `web-imports-types-only` | `src/web` | a value imported from a store, schema, migration, the server or Drizzle into the page |
| `no-literal-jsx-text` | `src/web` | words written as JSX text, which belong in the message catalogue |
| `no-autoincrement` | `schema.ts` | an auto-incrementing or serial key, since every device makes its own ids |
| `no-class-query` | `tests/` | `querySelector` by class or `getElementsByClassName`, where tests query by role and text |
| `no-network-in-tests` | `tests/` | a fetch, request or WebSocket to a host other than this machine |
| `jsdom-pragma` | `tests/**/*.test.tsx` | a rendered test whose first line is not `// @vitest-environment ...` |

## Change checks

`x-app-check` is run by hand; CI does not run it. It runs checks on what changed since a base, the branch point from
`origin/main` unless `--base` names one, and exits 1 when one fails:

```sh
npx x-app-check [--base <ref>] [--repository <owner/name>] [--title <text>] [--working-tree] [--json] [--write-baseline] [--also <check>]... [check...]
```

With no checks named it runs these:

- `commits`: Conventional Commits; the `Assisted-by` trailer in the organisation's repositories, but on a bot's
  commits, and nowhere else; no mention of AI outside it.
- `secrets`: keys, tokens and private keys in added lines and commit messages, and added `.env` files; a
  finding names the kind and place, never the value.
- `leftovers`: console logging, `debugger`, code commented out and a TODO without an issue in added code lines.
- `comments`: a comment of more than one line in added code, but for a file's opening overview.
- `x-app`: an import of a library X-App wraps, outside X-App itself.
- `dependencies`: each new dependency named with its licence, failing one whose licence is not allowed.
- `advisories`: `npm audit` at the base and now; fails on an advisory the change brings in and on a high or critical
  one in what ships.
- `lint`: the app's oxlint, held to the baseline below.
- `tree`: the tree checks below, held to the baseline.
- `files`: in an app that is one object, the files [X-App writes](./manifest.md#the-files-x-app-writes). A change that
  alters what is marked as X-App's fails, and so does one that takes the marks away, or that changes the app's name,
  build scripts or desktop package and leaves the files as they were. Any other file that is not as X-App writes it, such
  as after an X-App update or one that never had the marks, is a warning naming `npx x-app files`. The app's own lines
  are never a finding.
- `migrations`: a change that edits, moves or deletes a migration held by the last `v…` tag before the base.
  Moving one as it is, under the same folder name, passes, as an app does when it becomes one object.
- `tests`: a warning when a `feat`, `fix` or `perf` change touches code under `src/` and no test.
- `title`: a title given with `--title`, by the commit rules.

`descriptions` runs only when named, or added with `--also descriptions`: a warning at a setting's or field's
description longer than 150 characters. The rules can change under an `"x-app-check"` key in `package.json`
(`commit_trailer`, `trailer_organisations`, `ai_mention`, `wrapped_libraries`, `wrapping_repositories` and
`allowed_licences`), read as it was at the base, so a change cannot loosen its own checks.

An app with checks of its own adds them with `create_check_registry()` from `change_checks` and runs the same command
through `run_check_command` from `change_checks_cli`, with its own `default_checks` and `command_name`.

## Tree checks

The `tree` check reads the whole checkout, not only what changed. Run alone, it is `npx x-app-check tree`. For any
repository it finds a `package.json` that is not ESM (`code/esm-only`), not GPL-3.0-or-later with the GPL-3 `LICENSE`
(`code/licence`) or not on Node 24 (`stack/versions`); and a `CHANGELOG.md` or checkboxes in `ROADMAP.md`
(`tracking/files`).

For an app on X-App's base it also finds:

- a missing standard script: `dev:server`, `dev:web`, `build`, `start`, `test` or `lint` (`layout/scripts`);
- a missing reference file, or no `tests/` folder (`layout/files`); an app that is one object needs only `app.json`,
  `src/app.ts`, `nix/flake.nix` and `README.md`;
- a tool config at the root rather than in `config/`, or a root `tsconfig.json` that holds more than references
  (`layout/config-folder`);
- a `ci.yml` without `app-ci` and `app-nix` (`ci/workflow`);
- a `resources/icon.svg` without the X-Tech hexagon, a 64 by 64 viewBox or a title (`brand/icon`);
- a README, or docs, with no screenshot from `docs/public/assets/screenshots/`, and any screenshot shown there that is
  missing or has no words saying what is on it (`docs/screenshots`);
- in CSS under `src/`, a raw colour outside a `var()` fallback (`style/tokens-only`), a `box-shadow`
  (`style/flat-cards`) or a circular `border-radius` (`style/no-circular-pictures`).

## The baseline

`config/conformance-baseline.json` holds the lint warnings and tree findings an app carries for now, counted by rule
and file, in a `lint` and a `tree` section. An app that is one object and has nothing to carry has no such file, which means
the same as an empty one; in any other repository the two checks are skipped until it is written. A count above the baseline fails, a count
below it fails until the baseline is lowered, and a baseline that grew from the base fails, so it only falls. A change
that brings new rules in, by changing the lint config or the X-App version, may add those rules to it.
`npx x-app-check --write-baseline` writes both sections from what is found now. Errors are never counted.

## The CI actions

`x-app-new` writes the workflows and [`x-app files`](./manifest.md#the-files-x-app-writes) keeps them up to date. Each step uses an action from X-App's repository at `@main`:

- `app-ci`, the `ci` job: `npm ci`, the `x-app-upgrade` notes in the run's summary, `npm run build`, `npm test` and
  `npm run lint`.
- `app-nix`, the `nix` job: `nix build` of the flake outputs in `targets`, so a bump that breaks what is deployed fails.
  `scripts/copy_release_caches.sh` first copies what WPE-Node's and the app's own binary cache hold for these outputs to
  the runner, where Nix uses the copy as a `file://` cache, so `./nix#wpe-node` does not build WebKit. GitHub's
  API lists each release in one call, and the files come from their release addresses, each with a minute in every try.
  When a list or a file does not arrive in all the tries, the job fails before anything is planned. An app whose release
  does not exist yet has nothing to copy.
  `scripts/fetch_nix_paths.sh` then downloads every path a cache holds, with retries. It fails the job only when a
  package that takes over an hour to build (WebKit, GStreamer, Electron, Node) is still missing; any other path whose
  download failed is left for the build. WebKit and GStreamer also count as missing when a cache gives no answer about
  them. The Nix cache build does the same.
- The reusable `nix-cache.yml` workflow builds an app's packages and publishes them to its cache. A plan, download or
  GitHub call that fails on the network is tried again after growing pauses (`scripts/retries.sh`); a build that fails for
  any other reason fails at once. When the build's downloads still fail, what it finished is published and the job fails.
  Nix is not given the caches a flake's own `nixConfig` names.
  Publishing uploads only the archives the release lacks, so running it again after it stopped half-way is safe.
- `app-android` and `app-linux`, on a push to `main` that ships something: the APK, and the AppImage and Flatpak bundle.
- `app-release`: publishes the push as the latest GitHub release, `v<version>.<run>`, with those packages and notes
  made from the Conventional Commits since the previous release. A release with an APK ends its notes with a link that
  adds the app to Obtainium, as the README `x-app-new` writes does. A push that changes only `docs/`, `tests/`,
  `.github/`, `nix/` or Markdown files since the latest release ships nothing new: these three build and publish
  nothing, so no device downloads the same app again. A host takes Nix files from `main` and the Nix cache.

## What runs when

Work lands on `main` directly, with no pull request, merge queue or required check. CI runs once, on that push, and a
failed run is fixed in the next commit.

| Push to `main` changes | Runs |
| --- | --- |
| Only `docs/`, `tests/`, `.github/`, `nix/` or Markdown | no CI run; the Nix cache when `nix/` changed |
| Anything else | `ci` and `nix`, then `android`, `linux`, `release` and the Nix cache |

- `.github/actions/app-ci/changed.sh` works out what the push changed, from the commit `main` was at before it. What it
  cannot work out, such as a manual run, is checked in full.
- The `nix` job waits for `ci`, so a push whose tests fail builds no packages.
- To try a branch, start its workflow by hand: `gh workflow run ci.yml --ref <branch>`.
- X-App's own Publish workflow starts only when a `package.json` changed.
- A release of X-App starts the apps' lock updates only when `flake.nix` or `nix/` changed since the release before.
- A push to X-App that changes `src/app_files.ts` and passes its checks writes [the shared files](./manifest.md#the-files-x-app-writes)
  into every app that is one object and commits them to its `main`. `nix/flake.nix`, `tsconfig.json` and `.oxlintrc.json`
  are left to the app's own upgrade, since they work with the X-App it has installed or locked.

## Keeping up with X-App

Every X-App version that reaches `main` is a GitHub release `v<version>`. `release_notes` groups the Conventional
Commit titles since the version before under Breaking, Deprecated, Added, Fixed and Changed: a `!` or a
`BREAKING CHANGE:` footer is Breaking, a `Deprecated: <what>, use <instead>` line in the body is Deprecated, `feat` is
Added, `fix` is Fixed, and `perf` and `refactor` are Changed.

`x-app-upgrade` prints every note between the X-App an app has installed and the latest, each line with its version:

```sh
npx x-app-upgrade [--from <version>] [--to <version>] [--json]
```

An app moves to a newer X-App when it needs something from it, in a commit of its own: fix what is Breaking, stop
using what is Deprecated, and drop the app's own workarounds for what is Fixed. In an app that is one object, run
[`npx x-app files`](./manifest.md#the-files-x-app-writes) in the same commit; the command names the files that are
behind the X-App installed. The app's `AGENTS.md`, as `x-app-new` writes it, says the same. The command reads GitHub's
public API and sends `GITHUB_TOKEN` where it is set.

## Modules

- `oxlint_plugin`
- `change_checks`
- `change_checks_git`
- `change_checks_cli`
- `tree_checks`
- `app_files`
- `release_notes`
- `upgrade_cli`
