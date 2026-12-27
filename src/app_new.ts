#!/usr/bin/env node
// The `x-app-new <X-Name>` command: a new X-app's few files, written once, laid out as the Application Standard asks
// and built on the base app. The app gets an example notes feature, its configs from X-App's presets, its Nix from
// X-App's lib and its CI from X-App's actions, so it runs on the web, the desktop and Android from the first commit.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { named_launcher_actions } from "./config/launcher_actions.ts";
import type { DrizzleMigration } from "./drizzle.ts";

// ── Options ──────────────────────────────────────────────────────────────────

export interface NewAppOptions {
  // The app's name, such as "X-Notes".
  name: string;
  // The web server's port; other devices reach a desktop's sync on the next one.
  port: number;
  desktop: boolean;
  android: boolean;
}

interface Names {
  name: string;
  slug: string;
  env_prefix: string;
  // The id's last part, such as "notes" in x-notes.
  short: string;
  // Android's application id, such as com.xtechlaboratories.xnotes.
  app_id: string;
}

export function names_of(name: string): Names {
  if (!/^X-[A-Z][A-Za-z0-9]*(-[A-Z][A-Za-z0-9]*)*$/.test(name)) throw new Error(`${name} is not an X-app name such as X-Notes or X-Media-Tracker`);
  const slug = name.toLowerCase();
  return { name, slug, env_prefix: slug.replaceAll("-", "_").toUpperCase(), short: slug.slice(2), app_id: `com.xtechlaboratories.${slug.replaceAll("-", "")}` };
}

// ── Versions ─────────────────────────────────────────────────────────────────

interface Manifest {
  version: string;
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
}

const package_root = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("package.json", package_root), "utf8")) as Manifest;

// The range X-App itself is tested with, or the newest of the ranges it accepts.
function version_of(name: string): string {
  const range = manifest.devDependencies[name] ?? manifest.peerDependencies[name];
  if (!range) throw new Error(`X-App names no version of ${name}`);
  return range.split("||").at(-1)!.trim();
}

// Packages X-App does not use itself, kept at the versions the X-apps run.
const own_versions: Record<string, string> = {
  "@capacitor/android": version_of("@capacitor/core"),
  "@capacitor/cli": version_of("@capacitor/core"),
  "drizzle-kit": "1.0.0-rc.6",
  electron: "^45.5.0",
};

function versions(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, own_versions[name] ?? version_of(name)]));
}

// ── Files ────────────────────────────────────────────────────────────────────

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// electron-builder asks for old versions with published security problems, which the checks refuse to ship.
const packager_overrides = {
  "@electron/asar": "^4.3.4",
  tar: "^8.1.9",
  "semver@7": "^7.8.6",
  "minimatch@9": "^11.0.13",
  "minimatch@10": "^11.0.13",
  temp: { rimraf: "^6.1.4" },
  plist: "^5.0.1",
};

function package_json(names: Names, options: NewAppOptions): string {
  const scripts: Record<string, string> = {
    "dev:server": "x-app dev server",
    "dev:web": "x-app dev web",
    ...(options.desktop ? { dev: "x-app dev" } : {}),
    build: "tsc && x-app build",
    ...(options.desktop ? { "build:desktop": "tsc && x-app build desktop" } : {}),
    ...(options.android ? { "build:android": "tsc && x-app build android" } : {}),
    start: "NODE_ENV=production node out/server/server.js",
    typecheck: "tsc",
    test: "vitest run --config config/vitest.config.ts",
    coverage: "vitest run --coverage --config config/vitest.config.ts",
    lint: "oxlint",
    "hash-password": "node out/server/hash_password.js",
    icons: "x-app-icons",
    facts: "x-app facts",
    "db:generate": "x-app db",
    seed: "x-app seed",
  };
  const dependencies = [
    ...(options.android ? ["@capacitor/app", "@capacitor/core"] : []),
    "@fastify/cookie",
    "@fastify/cors",
    "@fastify/formbody",
    "@fastify/rate-limit",
    "@fastify/static",
    "@modelcontextprotocol/server",
    ...(options.android ? ["@sqlite.org/sqlite-wasm"] : []),
    "@x-tech-laboratories/halon",
    "fastify",
    "react",
    "react-dom",
  ];
  const dev_dependencies = [
    ...(options.android ? ["@capacitor/android", "@capacitor/cli"] : []),
    "@resvg/resvg-js",
    "@types/node",
    "@types/react",
    "@types/react-dom",
    "@vitejs/plugin-react",
    "@vitest/coverage-v8",
    "drizzle-kit",
    ...(options.desktop ? ["electron", "electron-builder", "electron-vite"] : []),
    "oxlint",
    "typescript",
    "vite",
    "vitest",
  ];
  return json({
    name: names.slug,
    version: "0.1.0",
    private: true,
    description: `${names.name}: what it keeps, in one sentence`,
    license: "GPL-3.0-or-later",
    type: "module",
    ...(options.desktop ? { main: "out/main/index.js" } : {}),
    engines: { node: ">=24" },
    scripts,
    dependencies: { ...versions(dependencies), "@x-tech-laboratories/x-app": `^${manifest.version}` },
    devDependencies: versions(dev_dependencies),
    ...(options.desktop ? { overrides: packager_overrides } : {}),
  });
}

const sync_port_of = (port: number): number => 20000 + ((port + 1) % 10000);

function app_ts(names: Names, options: NewAppOptions): string {
  return `// ${names.name}, the whole of it: X-App makes its tables, calls, pages, sync and every program that runs it from this object.

import { define_app } from "@x-tech-laboratories/x-app";

export default define_app({
  id: "${names.slug}",
  name: "${names.name}",
  description: "What it keeps, in a few words",
  summary: "Serves ${names.name} as a web app and syncs its devices.",
  instructions: "${names.name} holds notes. Start with list_notes.",
  data_name: "notes",
  ports: { server: ${options.port}, sync: ${sync_port_of(options.port)} },
  server_example: "https://${names.short}.example.org",

  // After a change to a record's fields, npm run db:generate writes the migration.
  records: {
    note: {
      label: "Note",
      add_with: ["title"],
      order: "title",
      body: "text",
      fields: {
        title: { type: "text", required: true, title: true, hint: "The note's title." },
        text: { type: "markdown", hint: "What the note says, as Markdown." },
      },
    },
  },

  pages: {
    notes: { label: "Notes", shows: "note" },
    history: { label: "History", shows: "history", subtitle: "The latest changes to notes." },
  },
${options.desktop ? "" : `
  package: { nix: { desktop: false } },
`}
  dev: {
    seed: ({ commands }) => {
      for (const title of ["Groceries", "Ideas", "Reading list"]) commands.add_note(title);
    },
  },
});
`;
}

// The manifest's names and ports as x-app facts writes them, which Nix reads and a test holds to the manifest above.
function app_json(names: Names, options: NewAppOptions): string {
  return json({
    name: names.slug,
    display_name: names.name,
    env_prefix: names.env_prefix,
    description: "What it keeps, in a few words",
    module_description: "a web app that its devices sync with",
    desktop_comment: "What it keeps, in a few words",
    link_scheme: names.slug,
    app_id: names.app_id,
    port: options.port,
    sync_port: sync_port_of(options.port),
    database_file: `${names.short}.db`,
    sync_example: `https://${names.short}.example.org/api/`,
    launcher_actions: named_launcher_actions([{ label: "Notes", opens: "notes" }, { label: "History", opens: "history" }]),
    ...(options.desktop ? {} : { desktop: false }),
  });
}

// The first migration as drizzle-kit writes it from the entity, so a new app runs before its first db:generate.
const notes_start: DrizzleMigration = {
  name: "20260101000000_start",
  statements: ["CREATE TABLE `notes` (\n\t`id` text PRIMARY KEY,\n\t`title` text NOT NULL,\n\t`text` text DEFAULT '' NOT NULL\n);"],
};
const notes_column = (name: string, required: boolean, value: string | null = null) => ({ table: "notes", name, type: "text", notNull: required, autoincrement: false, default: value, generated: null, entityType: "columns" });
const notes_snapshot = {
  version: "7",
  dialect: "sqlite",
  id: "353b540e-cc02-468c-8b27-6f13e0f41369",
  prevIds: ["00000000-0000-0000-0000-000000000000"],
  ddl: [
    { name: "notes", entityType: "tables" },
    notes_column("id", false),
    notes_column("title", true),
    notes_column("text", true, "''"),
    { table: "notes", name: "notes_pk", columns: ["id"], nameExplicit: false, entityType: "pks" },
  ],
  renames: [],
};
const notes_migration_files: Record<string, string> = {
  [`migrations/${notes_start.name}/migration.sql`]: `${notes_start.statements.join("\n")}\n`,
  [`migrations/${notes_start.name}/snapshot.json`]: json(notes_snapshot),
};

function config_files(names: Names, options: NewAppOptions): Record<string, string> {
  return {
    "tsconfig.json": json({ extends: "@x-tech-laboratories/x-app/config/tsconfig/app.json" }),
    "config/vitest.config.ts": `// X-App's test preset, with this app's coverage floor, which only rises.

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
`,
    "config.example.json": json({ database: `dev-data/server/${names.short}.db`, backups_folder: "dev-data/server/backups" }),
    // The Android project is Capacitor's template that x-app-android makes and keeps up to date, so it is not kept.
    ".gitignore": [".claude/", "node_modules", "out/", "dist/", "result", "result-*", "*.tsbuildinfo", "dev-data/", "coverage/", ...(options.android ? ["android/", "capacitor.config.json"] : []), ""].join("\n"),
  };
}

function nix_files(names: Names): Record<string, string> {
  return {
    "nix/flake.nix": `{
  description = "${names.name}";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    x-app.url = "github:x-tech-laboratories/X-App";
  };

  outputs = inputs: inputs.x-app.lib.app_flake inputs ../.;
}
`,
    "nix/shell.nix": `# The flake's dev shell for nix-shell, with X-App's lib at the version flake.lock pins.
{ pkgs ? import <nixpkgs> { } }:

let
  pinned = (builtins.fromJSON (builtins.readFile ./flake.lock)).nodes.x-app.locked;
  x_app = builtins.fetchTarball "https://github.com/\${pinned.owner}/\${pinned.repo}/archive/\${pinned.rev}.tar.gz";
  lib = import "\${x_app}/nix/lib.nix";
in
lib.shell pkgs (lib.app_of ../.)
`,
  };
}

// Every push to main that ships something builds the Android package, signed with the key x-app-android-key made.
const android_job = `
  android:
    needs: ci
    if: \${{ github.event_name == 'push' && !failure() && !cancelled() }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-android@main
        with:
          release: push
          keystore-base64: \${{ secrets.ANDROID_KEYSTORE_BASE64 }}
          keystore-password: \${{ secrets.ANDROID_KEYSTORE_PASSWORD }}
          key-alias: \${{ secrets.ANDROID_KEY_ALIAS }}
`;

// Every push to main that ships something builds the desktop app's AppImage and Flatpak bundle.
const linux_job = `
  linux:
    needs: ci
    if: \${{ github.event_name == 'push' && !failure() && !cancelled() }}
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-linux@main
`;

// Each push to main is published as the latest release, v<version>.<run>, with every package the jobs above built.
function release_job(options: NewAppOptions): string {
  const needs = [...(options.android ? ["android"] : []), ...(options.desktop ? ["linux"] : [])];
  return `
  release:
    needs: [${needs.join(", ")}]
    if: \${{ !cancelled() && ${needs.map((job) => `needs.${job}.result == 'success'`).join(" && ")} }}
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-release@main
`;
}

function github_files(options: NewAppOptions): Record<string, string> {
  return {
    ".github/workflows/ci.yml": `name: CI

on:
  # A push of these alone ships nothing, so it starts nothing.
  push:
    branches: [main]
    paths-ignore: [docs/**, tests/**, .github/**, nix/**, "**.md"]
  merge_group:
  pull_request:
    branches: [main]
  workflow_dispatch:

# A push to a pull request cancels the run it replaces; a merge queue run or a release is never cancelled.
concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: \${{ github.event_name == 'pull_request' }}

jobs:
  # Checked once, in the merge queue; skipped on the pull request, which the ruleset takes as passed, and on the queue's push.
  ci:
    if: github.event_name != 'pull_request' && (github.event_name != 'push' || github.actor != 'github-merge-queue[bot]')
    runs-on: ubuntu-latest
    # The merge queue's run reads the pull request's title, to check it as it lands.
    permissions:
      contents: read
      pull-requests: read
    outputs:
      nix: \${{ steps.ci.outputs.nix }}
    steps:
      - id: ci
        uses: x-tech-laboratories/X-App/.github/actions/app-ci@main

  # Builds the deployed package${options.desktop ? " and the desktop app" : ""}, so a dependency bump that breaks either fails here.
  nix:
    needs: ci
    if: needs.ci.outputs.nix != 'false'
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-nix@main
        with:
          targets: ./nix#default${options.desktop ? " ./nix#desktop" : ""}
${options.android ? android_job : ""}${options.desktop ? linux_job : ""}${options.android || options.desktop ? release_job(options) : ""}`,
    ".github/workflows/dependabot-auto-merge.yml": `name: Dependabot auto-merge

on: pull_request

concurrency:
  group: \${{ github.workflow }}-\${{ github.event.pull_request.number }}
  cancel-in-progress: true

permissions:
  contents: write
  pull-requests: write

jobs:
  auto-merge:
    if: github.event.pull_request.user.login == 'dependabot[bot]'
    runs-on: ubuntu-latest
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-dependabot-auto-merge@main
        with:
          github-token: \${{ secrets.GITHUB_TOKEN }}
`,
    ".github/workflows/x-app-upgrade.yml": `name: X-App upgrade

# Keeps one "Update to X-App" issue open while the app is behind the latest X-App, with what changed since its own.
on:
  schedule:
    - cron: "17 6 * * 1"
  workflow_dispatch:

permissions:
  contents: read
  issues: write

jobs:
  upgrade-issue:
    runs-on: ubuntu-latest
    steps:
      - uses: x-tech-laboratories/X-App/.github/actions/app-upgrade-issue@main
`,
    ".github/dependabot.yml": `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule:
      interval: weekly
    groups:
      # X-App and Halon in one pull request, so the Halon peer of X-App matches.
      x-tech:
        patterns: ["@x-tech-laboratories/*"]
      # Third-party patch and minor updates in one pull request; a major update comes on its own.
      npm:
        patterns: ["*"]
        exclude-patterns: ["@x-tech-laboratories/*"]
        update-types: [minor, patch]
    ignore:
      # The types follow the Node runtime, 24 in CI and the flakes, so their majors move with it by hand.
      - dependency-name: "@types/node"
        update-types: ["version-update:semver-major"]
    # Our own releases skip the default 3-day cooldown.
    cooldown:
      exclude: ["@x-tech-laboratories/*"]
`,
  };
}

function doc_files(names: Names, options: NewAppOptions): Record<string, string> {
  const agents = `# Instructions for AI agents

${names.name} is one object, in \`src/app.ts\`: its records, commands, pages and widgets, and its own functions under where they
run. X-App makes the tables, calls, pages, entry points and build configs from it, so the app has none of those files;
\`npm run facts\` writes \`app.json\` after a change to its names or ports, and \`npm run db:generate\` a migration after a
change to its records. Move a part into a file of its own only where that reads better.

## X-Tech standards

- Follow the [Application Standard](https://x-tech-laboratories.github.io/standards/application/) and the
  [Design Guidelines](https://x-tech-laboratories.github.io/standards/design/), whose source is \`src/content/docs/standards/\`
  in [x-tech-laboratories.github.io](https://github.com/x-tech-laboratories/x-tech-laboratories.github.io). Ask before
  changing either, since a change applies to every X-app.
- **Look in X-App before building anything.** Before adding a feature, widget, helper or style, search X-App for it: the
  module table in its [README](https://github.com/x-tech-laboratories/X-App#readme), its
  [guides](https://github.com/x-tech-laboratories/X-App/tree/main/docs/guides), its source, by what the thing does and
  not only by name, [its decisions](https://github.com/x-tech-laboratories/X-App/blob/main/docs/decisions.md), its open and closed
  issues, its merged pull requests and its unmerged branches. Do the same in
  [Halon](https://github.com/x-tech-laboratories/Halon) for styling. Search \`origin/main\` after a \`git fetch\`, since a local
  checkout may be weeks behind.
  Use what is there; where it falls short, extend it there rather than writing a second one.
- **Say which kind of missing it is.** Report a gap as one of: not in X-App; in X-App but not connected to the app; or
  connected but broken. Name the file or pull request that shows it. "Missing" alone hides what is already built.
- **A follow-up is an issue.** Work a pull request leaves for later is filed as an issue before it merges, and the pull
  request links it; a line in its description is lost once it lands.
- **An app's code is only its own subject.** An app keeps its records, rules and outside services, declared through X-App.
  Anything another app could use, such as saving, syncing, history, forms, lists or a page's layout, goes into X-App, or
  Halon for styling, with tests, a README row and its guide, and the app then uses it. If that is out of reach, open an
  issue for it in X-App and say so.

## Keeping up with X-App

- Before other work, run \`npx x-app-upgrade\`. When X-App has moved on, update first, in a pull request of its own:
  move to the latest X-App, fix what Breaking lists, stop using what Deprecated lists, adopt what Added lists wherever
  ${names.name} could use it, and drop ${names.name}'s own workarounds for what Fixed lists.
- The weekly "Update to X-App" issue holds the same list; the update closes it.
`;
  return {
    "README.md": `# ${names.name}
${options.android ? `\n<a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/x-tech-laboratories/${names.name}"><img alt="Get it on Obtainium" src="https://x-tech-laboratories.github.io/obtainium.png" height="48"></a>\n` : ""}
${names.name}: what it keeps, in one sentence. It runs in a browser against its own server${options.desktop ? ", as a desktop app" : ""}${options.android ? ", and on Android" : ""}, all syncing
through the server, on the [X-App](https://github.com/x-tech-laboratories/X-App) base app.

## Development

\`\`\`
nix-shell nix/shell.nix   # or nix develop ./nix
npm install
npm run dev:server        # the server, against config.example.json
npm run dev:web           # the page, in a browser${options.desktop ? "\nnpm run dev               # the desktop app" : ""}
npm test
\`\`\`

## License

GPL-3.0-or-later.
`,
    "AGENTS.md": agents,
  };
}

// The X-Tech hexagon with a plain mark, to be redrawn as the app's own glyph.
const icon_svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M32 3 57 17.5v29L32 61 7 46.5v-29z" fill="#2563eb" />
  <path d="M22 22h20v4H22zm0 8h20v4H22zm0 8h14v4H22z" fill="#fff" />
</svg>
`;

// X-App's lint preset, which an app extends and loosens only with a one-line reason per rule.
const oxlintrc_json = `{
  "extends": ["./node_modules/@x-tech-laboratories/x-app/config/oxlint.json"]
}
`;

// X-App's conformance checks on the app's own description, which find nothing in an app that meets the standard.
const conformance_test_ts = `import { expect, it } from "vitest";

import { manifest_findings } from "@x-tech-laboratories/x-app/app/manifest_checks";

import app from "../src/app.ts";

it("follows the Application Standard", async () => {
  expect(await manifest_findings(app)).toEqual([]);
});
`;

// Every file the app starts with, by path.
export function new_app_files(options: NewAppOptions): Record<string, string> {
  const names = names_of(options.name);
  return {
    "package.json": package_json(names, options),
    "src/app.ts": app_ts(names, options),
    "app.json": app_json(names, options),
    ...notes_migration_files,
    "resources/icon.svg": icon_svg,
    ".oxlintrc.json": oxlintrc_json,
    "config/conformance-baseline.json": '{\n  "lint": {}\n}\n',
    "tests/conformance.test.ts": conformance_test_ts,
    ...config_files(names, options),
    ...nix_files(names),
    ...github_files(options),
    ...doc_files(names, options),
    LICENSE: readFileSync(new URL("LICENSE", package_root), "utf8"),
  };
}

// The files the app starts with as links to another of its files, by path: CLAUDE.md reads AGENTS.md, never a copy.
export const new_app_links: Readonly<Record<string, string>> = { "CLAUDE.md": "AGENTS.md" };

// Writes the app into a folder that is empty or not there yet, and gives the paths written.
export function write_new_app(folder: string, options: NewAppOptions): string[] {
  if (existsSync(join(folder, "package.json"))) throw new Error(`${folder} already holds an app`);
  const written: string[] = [];
  for (const [path, text] of Object.entries(new_app_files(options))) {
    const target = join(folder, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
    written.push(target);
  }
  for (const [path, link] of Object.entries(new_app_links)) {
    const target = join(folder, path);
    symlinkSync(link, target);
    written.push(target);
  }
  return written;
}

// ── Command ──────────────────────────────────────────────────────────────────

const usage = `Usage: x-app-new <X-Name> [--port <port>] [--folder <folder>] [--no-desktop] [--no-android]

Writes a new X-app built on X-App into the folder, ./<X-Name> unless given, with an example notes feature.`;

export function parse_new_app_args(args: string[]): { folder: string; options: NewAppOptions } {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { port: { type: "string" }, folder: { type: "string" }, "no-desktop": { type: "boolean" }, "no-android": { type: "boolean" } },
  });
  const [name] = positionals;
  if (!name || positionals.length > 1) throw new Error(usage);
  const port = Number(values.port ?? 7800);
  if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error(`not a port: ${values.port}`);
  return { folder: resolve(values.folder ?? name), options: { name, port, desktop: !values["no-desktop"], android: !values["no-android"] } };
}

if (import.meta.main) {
  try {
    const { folder, options } = parse_new_app_args(process.argv.slice(2));
    write_new_app(folder, options);
    console.info(`Wrote ${options.name} into ${folder}. Next:
  cd ${folder} && git init && npm install
  nix flake lock ./nix
  npm run icons
  npm test`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
