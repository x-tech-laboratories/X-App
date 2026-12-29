---
title: Checks and releases
description: The lint preset and the x-app plugin, the change and tree checks of x-app-check with their baseline, the CI actions an app uses, and keeping up with X-App releases.
sidebar:
  order: 25
---

# Checks and releases

An app keeps no lint rules, CI steps or release scripts of its own. It extends X-App's lint preset, runs X-App's
`x-app-check` on every pull request through the `app-ci` action, and learns what changed in X-App from
`x-app-upgrade`. All of it ships in the X-App package, so an update to X-App brings the newest checks to every app.

The Application Standard's rules for linting, CI, Dependabot and updates are on its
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

`x-app-check` runs checks on what changed since a base, the branch point from `origin/main` unless `--base` names one,
and exits 1 when one fails:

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
- `coverage`: a [coverage floor](./testing.md#the-coverage-floor) lowered, in `config/vitest.config.ts` or, without one, in
  `package.json`, or code newly left out of coverage.
- `x-app`: an import of a library X-App wraps, outside X-App itself.
- `dependencies`: each new dependency named with its licence, failing one whose licence is not allowed.
- `advisories`: `npm audit` at the base and now; fails on an advisory the change brings in and on a high or critical
  one in what ships.
- `lint`: the app's oxlint, held to the baseline below.
- `tree`: the tree checks below, held to the baseline.
- `files`: in an app that is one object, the files [X-App writes](./manifest.md#the-files-x-app-writes). A change that
  alters what is marked as X-App's fails, and so does one that takes the marks away, or that changes the app's name,
  build scripts or desktop package and leaves the files as they were. Any other file that is not as X-App writes it, such
  as after an X-App update or one that never had the marks, is a warning naming `npx x-app files`, so Dependabot's updates
  still merge. The app's own lines are never a finding.
- `migrations`: a change that edits, moves or deletes a migration held by the last `v…` tag before the base.
  Moving one as it is, under the same folder name, passes, as an app does when it becomes one object.
- `tests`: a warning when a `feat`, `fix` or `perf` change touches code under `src/` and no test.
- `title`: the pull request's title by the commit rules, since the squash merge makes it the commit on `main`.

The merge queue's run reads the pull request's title as it is then. In X-App's own queue,
`scripts/queued_version_check.sh` fails a pull request that raises X-App's or the agent package's version to one not above
the version on the queue's base, so it is rebased and raised again. A
`chore(release): ...` pull request must also raise what `scripts/cut_release.sh` raises on that base
(`scripts/queued_release_check.sh`): a breaking commit or a change to `packages/agent` that landed after the cut sends
it back to be cut again.

`descriptions` runs only when named, or added with `--also descriptions`: a warning at a setting's or field's
description longer than 150 characters. The rules can change under an `"x-app-check"` key in `package.json`
(`commit_trailer`, `trailer_organisations`, `ai_mention`, `wrapped_libraries`, `wrapping_repositories` and
`allowed_licences`), read as it was at the base, so a change cannot loosen its own checks.

An app with checks of its own adds them with `create_check_registry()` from `change_checks` and runs the same command
through `run_check_command` from `change_checks_cli`, with its own `default_checks` and `command_name`.

## Tree checks

The `tree` check reads the whole checkout, not only what changed. Run alone, it is `npx x-app-check tree`. For any
repository it finds a `package.json` that is not ESM (`code/esm-only`), not GPL-3.0-or-later with the GPL-3 `LICENSE`
(`code/licence`) or not on Node 24 (`stack/versions`); a Dependabot file without the `@x-tech-laboratories/*` group or
its cooldown entry (`ci/dependabot`); and a `CHANGELOG.md` or checkboxes in `ROADMAP.md` (`tracking/files`).

For an app on X-App's base it also finds:

- a missing standard script: `dev:server`, `dev:web`, `build`, `start`, `test`, `coverage` or `lint` (`layout/scripts`);
- a missing reference file, or no `tests/` folder (`layout/files`); an app that is one object needs only `app.json`,
  `src/app.ts`, `nix/flake.nix` and `README.md`;
- a tool config at the root rather than in `config/`, or a root `tsconfig.json` that holds more than references
  (`layout/config-folder`);
- a `ci.yml` without `pull_request`, `merge_group`, `cancel-in-progress`, a job skipped on `pull_request`, `app-ci` and
  `app-nix` (`ci/workflow`), and no Dependabot auto-merge workflow (`ci/dependabot`);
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

- `app-ci`, the `ci` job: `npm ci`, the `x-app-upgrade` notes in the run's summary, `npm run build`, `x-app-check`
  against the commit the queue builds on, `npm run coverage`, a check that the run changed no file,
  and `npm run lint`. Its `extra-checks` input adds checks such as `descriptions`.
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
- `app-dependabot-auto-merge`: turns on auto-merge for X-App and Halon at any version and for other packages' patch
  and minor updates.
- `app-upgrade-issue`, weekly: keeps one "Update to X-App <version>" issue open while the app is behind, or a file X-App
  writes for it is.

## What runs when

Each change is checked once, in the merge queue, on the very commit that lands: the change on top of the current `main` and of
whatever is queued ahead of it. On the pull request itself every job is skipped, which the ruleset takes as passed, so a pull
request with auto-merge on enters the queue at once and the queue's run is its feedback. The organisation's repositories share a
small number of runners, so in the queue too a job runs only when what it checks has changed:

| Change | Merge queue | Push to `main` |
| --- | --- | --- |
| Docs, Markdown, `LICENSE`, Dependabot's settings | `ci`, the change checks only | nothing |
| `nix/`, such as a lock update | `ci`, the change checks only, and `nix` | the Nix cache |
| `tests/`, or a workflow other than `ci.yml` | `ci` | nothing |
| Anything else | `ci` and `nix` | `android`, `linux`, `release` and the Nix cache |
| What the phone's daemon is made of, where a workflow tests it on an emulator | the emulator too | as its files say |

- Open a pull request with `gh pr merge <number> --squash --auto`. When a required check fails, the queue drops the pull
  request and its timeline says why. Nothing puts it back by itself: push the fix, then run that command again. Until then it
  sits there unchecked.
- A repository keeps CodeQL's default setup off, since it analyses every pull request. A pull request with auto-merge on waits
  for those analyses even though the ruleset does not require them, and GitHub often leaves it outside the queue once they have
  passed. Without them it enters within seconds, with every job skipped. One that sits ready outside the queue enters after
  `gh pr merge <number> --disable-auto` and then `gh pr merge <number> --squash --auto`.
- To try a branch before queueing it, start its workflow by hand: `gh workflow run ci.yml --ref <branch>`.
- Only a check the ruleset requires holds a change back in the queue. A job of another name, such as the emulator's, counts
  only when a required job fails with it, as `ci` in X-App's own workflow does.
- CodeQL's security and quality queries run once a week and by hand, through X-App's `code-analysis.yml`, never on a push.
  The alerts go to code scanning, and each run keeps one issue, "Code analysis findings", up to date and closes it once
  nothing is left. Of a security finding the issue names only the rule, as the alerts are private and the issue is not.
  A repository with issues turned off gets no issue, and the run's summary says so. The workflows, TypeScript, JavaScript,
  Java, Kotlin, C, C++ and Python are scanned.
  An action or workflow used by a tag or branch is a finding, except GitHub's and those of this organisation, which apps
  [use at `@main`](../decisions.md#apps-use-x-apps-actions-at-main).
- `.github/actions/app-ci/changed.sh` works out what changed. What it cannot work out, such as a manual run, is checked in
  full. A push to `main` from outside the queue is too.
- The `nix` job waits for `ci`, so a change whose tests fail builds no packages. It is skipped by its `if`, never by
  `on.paths`: a required check that a filter kept from starting blocks the merge, while a skipped job passes. Path filters
  are for pushes to `main`, which no ruleset waits for.
- The `commits` check reads the pull request's own commits, since the queue squashes them; the other change checks read the
  commit that lands. `.github/actions/app-ci/queued_checks.sh` runs them.
- A new push to a pull request cancels the run it replaces. A merge queue run, a release or a publish is never cancelled.
- X-App's own Publish workflow starts only when a `package.json` changed.
- A release of X-App starts the apps' lock updates only when `flake.nix` or `nix/` changed since the release before, and an
  app's lock moves its `x-app` input only then, as its code comes from npm. The weekly lock update still brings nixpkgs and
  the other inputs, in one pull request an app.

## Keeping up with X-App

Every X-App version that reaches `main` is a GitHub release `v<version>`. `release_notes` groups the Conventional
Commit titles since the version before under Breaking, Deprecated, Added, Fixed and Changed: a `!` or a
`BREAKING CHANGE:` footer is Breaking, a `Deprecated: <what>, use <instead>` line in the body is Deprecated, `feat` is
Added, `fix` is Fixed, and `perf` and `refactor` are Changed.

`x-app-upgrade` prints every note between the X-App an app has installed and the latest, each line with its version:

```sh
npx x-app-upgrade [--from <version>] [--to <version>] [--json]
```

Whoever works on an app runs it first. When X-App has moved on, the update comes first, in a pull request of its own:
fix what is Breaking, stop using what is Deprecated, adopt what is Added where the app could use it, and drop the
app's own workarounds for what is Fixed. In an app that is one object, run
[`npx x-app files`](./manifest.md#the-files-x-app-writes) in the same pull request; the command names the files that are
behind the X-App installed, and the weekly issue stays open until they are written. Dependabot merges an update without
them, so the next person to work on the app commits them. The app's `AGENTS.md`, as `x-app-new` writes it, says the same. The command
reads GitHub's public API and sends `GITHUB_TOKEN` where it is set.

## Modules

- `oxlint_plugin`
- `change_checks`
- `change_checks_git`
- `change_checks_cli`
- `tree_checks`
- `app_files`
- `release_notes`
- `upgrade_cli`
