#!/usr/bin/env node
// The `x-app-new <X-Name>` command: a new X-app's few files, written once, laid out as the Application Standard asks
// and built on the base app. The app gets an example notes feature, its configs from X-App's presets, its Nix from
// X-App's lib and its CI from X-App's actions, so it runs on the web, the desktop and Android from the first commit.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { app_files, facts_of, write_app_file, type AppFile } from "./app_files.ts";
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
    test: "x-app test",
    coverage: "x-app test --coverage",
    lint: "oxlint",
    "hash-password": "node out/server/hash_password.js",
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

// What the new app's AGENTS.md opens with, for the app to go on from.
const about_app = (names: Names): string => `# Instructions for AI agents

${names.name} is one object, in \`src/app.ts\`: its records, commands, pages and widgets, and its own functions under where they
run. X-App makes the tables, calls, pages, entry points and build configs from it, so the app has none of those files;
\`npm run facts\` writes \`app.json\` after a change to its names or ports, and \`npm run db:generate\` a migration after a
change to its records. Move a part into a file of its own only where that reads better.

`;

function readme(names: Names, options: NewAppOptions): string {
  const repo = `https://github.com/x-tech-laboratories/${names.name}`;
  const download = `${repo}/releases/latest/download`;
  const badges = [
    ...(options.desktop || options.android ? [`[![Latest release](https://img.shields.io/github/v/release/x-tech-laboratories/${names.name}?style=for-the-badge&logo=github&label=Release)](${repo}/releases/latest)`] : []),
    ...(options.desktop
      ? [
          `[![Download AppImage](https://img.shields.io/badge/Linux-AppImage-blue?style=for-the-badge&logo=appimage&logoColor=white)](${download}/${names.slug}-x86_64.AppImage)`,
          `[![Download Flatpak](https://img.shields.io/badge/Linux-Flatpak-4A90D9?style=for-the-badge&logo=flatpak&logoColor=white)](${download}/${names.slug}-x86_64.flatpak)`,
        ]
      : []),
    ...(options.android ? [`[![Download Android APK](https://img.shields.io/badge/Android-APK-3DDC84?style=for-the-badge&logo=android&logoColor=white)](${download}/${names.slug}.apk)`] : []),
    `[![Nix Flake](https://img.shields.io/badge/Nix-Flake-5277C3?style=for-the-badge&logo=nixos&logoColor=white)](nix/flake.nix)`,
  ].join("\n");
  return `# ${names.name}

${badges}
${options.android ? `\n<a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/${repo}"><img alt="Get it on Obtainium" src="https://x-tech-laboratories.github.io/obtainium.png" height="48"></a>\n` : ""}
${names.name}: what it keeps, in one sentence. It runs in a browser against its own server${options.desktop ? ", as a desktop app" : ""}${options.android ? ", and on Android" : ""}, all syncing
through the server, on the [X-App](https://github.com/x-tech-laboratories/X-App) base app.

## Development

\`\`\`
nix develop ./nix         # Node and the tools
npm install
npm run dev:server        # the server, on a database in dev-data/ (npx x-app config prints its config)
npm run dev:web           # the page, in a browser${options.desktop ? "\nnpm run dev               # the desktop app" : ""}
npm test
\`\`\`

## License

GPL-3.0-or-later.
`;
}

// The X-Tech hexagon with a plain mark, to be redrawn as the app's own glyph.
const icon_svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M32 3 57 17.5v29L32 61 7 46.5v-29z" fill="#2563eb" />
  <path d="M22 22h20v4H22zm0 8h20v4H22zm0 8h14v4H22z" fill="#fff" />
</svg>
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
    "README.md": readme(names, options),
    ...Object.fromEntries(shared_files(names, options).filter((file) => !file.is_link).map((file) => [file.path, file.text])),
  };
}

// The files x-app files keeps up to date from here on, made from the same facts it reads of the app.
function shared_files(names: Names, options: NewAppOptions): AppFile[] {
  return app_files(facts_of(app_json(names, options), package_json(names, options)), about_app(names));
}

// Writes the app into a folder that is empty or not there yet, and gives the paths written.
export function write_new_app(folder: string, options: NewAppOptions): string[] {
  if (existsSync(join(folder, "package.json"))) throw new Error(`${folder} already holds an app`);
  const links = shared_files(names_of(options.name), options).filter((file) => file.is_link);
  return [...Object.entries(new_app_files(options)).map(([path, text]) => ({ path, text })), ...links].map((file) => write_app_file(folder, file));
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
  npm test`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
