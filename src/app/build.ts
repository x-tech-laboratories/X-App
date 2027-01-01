// What X-App writes of an app that is one manifest (app/manifest), so the app keeps no entry point or build config: each
// host's entry, the page's HTML and icons, the Android and desktop packagers' configs, and app.json for Nix. All but
// app.json go into out/entries, made afresh by every build. The x-app command (app/cli) runs the tools on them.

// ── Imports ──────────────────────────────────────────────────────────────────

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { render_png } from "../app_icons.ts";
import type { PhoneDaemonConfig } from "../app_android.ts";
import { min_webview_version, webview_error_file } from "../config/android_webview.ts";
import { built_icon } from "../config/built_icon.ts";
import { electron_builder_config } from "../config/electron_builder.ts";
import { named_launcher_actions } from "../config/launcher_actions.ts";
import { host_query, manifest_split, type ManifestHost } from "../config/manifest_split.ts";
import { read_migrations } from "../drizzle_migrations.ts";
import { is_single } from "./entity_widgets.ts";
import { app_link } from "./links.ts";
import { launcher_actions_of_manifest, names_of_manifest, type Manifest } from "./manifest.ts";
import { build_app, kept_entities } from "./manifest_app.ts";
import type { WidgetSpec } from "./widgets.ts";

// ── The app's files ──────────────────────────────────────────────────────────

export const entries_folder = "out/entries";
export const facts_file = "app.json";
export const migrations_folder = "migrations";
// The server config an app may keep, which wins over the one X-App makes of its manifest.
export const own_server_config = "config.example.json";
// The desktop icon an app may keep, which wins over the one the build draws beside the window's code.
export const own_desktop_icon = "resources/icon.png";

// The app's manifest, src/app.ts, or src/app.tsx for one that writes its views in it.
export function manifest_file(app_folder: string): string {
  const found = ["src/app.ts", "src/app.tsx"].find((file) => existsSync(join(app_folder, file)));
  if (!found) throw new Error(`${app_folder} has no src/app.ts or src/app.tsx.`);
  return found;
}

export function app_version(app_folder: string): string {
  return (JSON.parse(readFileSync(join(app_folder, "package.json"), "utf8")) as { version: string }).version;
}

const migrations_of = (app_folder: string) => (existsSync(join(app_folder, migrations_folder)) ? read_migrations(join(app_folder, migrations_folder)) : []);

function write(app_folder: string, file: string, content: string | Buffer): void {
  const path = join(app_folder, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// ── NODE_ENV ─────────────────────────────────────────────────────────────────

// Runs one call of Vite, which sets NODE_ENV for the whole process, and puts it back so that the next build or program does not take it over.
export async function restoring_node_env<Result>(work: () => Promise<Result>): Promise<Result> {
  const node_env = process.env.NODE_ENV;
  try {
    return await work();
  } finally {
    if (node_env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = node_env;
  }
}

// ── The facts ────────────────────────────────────────────────────────────────

// What the manifest says, read by running it with every host's functions left out, or with only what another host leaves out.
export async function read_manifest(app_folder: string, host: ManifestHost = "facts"): Promise<Manifest> {
  const { runnerImport } = await import("vite");
  const { module } = await restoring_node_env(() =>
    runnerImport<{ default?: Manifest }>(`/${manifest_file(app_folder)}?${host_query}=${host}`, { root: app_folder, configFile: false, logLevel: "warn", plugins: [manifest_split()] }),
  );
  if (!module.default?.id) throw new Error(`${manifest_file(app_folder)} must export define_app({ … }) as its default.`);
  return module.default;
}

// app.json: the manifest's names and ports as data, for Nix, which reads no TypeScript.
export function app_facts(manifest: Manifest): Record<string, unknown> {
  const names = names_of_manifest(manifest);
  const launcher_actions = named_launcher_actions(launcher_actions_of_manifest(manifest));
  return {
    name: manifest.id,
    display_name: manifest.name,
    env_prefix: names.env_prefix,
    description: manifest.description,
    module_description: "a web app that its devices sync with",
    desktop_comment: manifest.description,
    link_scheme: names.link_scheme,
    app_id: names.app_id,
    port: manifest.ports.server,
    sync_port: manifest.ports.sync,
    database_file: names.database_file,
    sync_example: `${manifest.server_example}/api/`,
    ...(manifest.package?.categories ? { desktop_categories: manifest.package.categories } : {}),
    ...(launcher_actions.length ? { launcher_actions } : {}),
    ...manifest.package?.nix,
  };
}

export function facts_text(manifest: Manifest): string {
  return json(app_facts(manifest));
}

export function are_facts_current(app_folder: string, manifest: Manifest): boolean {
  const path = join(app_folder, facts_file);
  return existsSync(path) && readFileSync(path, "utf8") === facts_text(manifest);
}

// ── The server's config ──────────────────────────────────────────────────────

// The whole default config of the app's server, on a database and backups folder of its own in dev-data/.
export function default_server_config(manifest: Manifest): Record<string, unknown> {
  return { database: `dev-data/server/${names_of_manifest(manifest).database_file}`, backups_folder: "dev-data/server/backups", ...manifest.dev?.server_config };
}

export async function server_config_text(app_folder: string): Promise<string> {
  const own = join(app_folder, own_server_config);
  return existsSync(own) ? readFileSync(own, "utf8") : json(default_server_config(await read_manifest(app_folder, "seed")));
}

// The config x-app dev server runs with, apart from out/entries, which any other command makes afresh while it runs.
export async function write_server_config(app_folder: string): Promise<string> {
  if (existsSync(join(app_folder, own_server_config))) return own_server_config;
  const file = "out/dev/server_config.json";
  write(app_folder, file, await server_config_text(app_folder));
  return file;
}

// ── Entries ──────────────────────────────────────────────────────────────────

const x_app = "@x-tech-laboratories/x-app";

function page_html(manifest: Manifest): string {
  const images = ["'self'", "data:", "blob:", ...(manifest.security?.images_from ?? [])].join(" ");
  const text = (value: string): string => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src ${images}; connect-src 'self'" />
    <link rel="icon" href="./icon.svg" type="image/svg+xml" />
    <title>${text(manifest.name)}</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./main.js"></script>
  </body>
</html>
`;
}

// Each entry by its file in out/entries, all of them the same few lines round the one manifest.
export function entry_files(manifest: Manifest, manifest_path: string, has_styles = false, has_own_icon = false): Record<string, string> {
  const names = names_of_manifest(manifest);
  const start = (host: ManifestHost, up: string, imports: readonly string[]): string =>
    [
      "// Written by X-App from the app's manifest; made afresh by every build.",
      "",
      ...imports,
      `import { build_app } from "${x_app}/app/manifest_app";`,
      "",
      `import manifest from "${up}${manifest_path}?${host_query}=${host}";`,
      `import parts from "${up}${entries_folder}/parts.js";`,
      "",
      "const app = build_app(manifest, parts);",
      "",
    ].join("\n");
  const up = "../../";
  return {
    "daemon.js": `${start("daemon", up, [`import { run_daemon } from "${x_app}/app/daemon";`, `import { host_routes, host_services } from "${x_app}/app/manifest_app";`])}await run_daemon(app, process.env, { services: host_services(manifest, app), routes: host_routes(manifest, "desktop") });\n`,
    "server.js": `${start("server", up, [`import { run_server } from "${x_app}/app/server";`, `import { host_routes, host_services } from "${x_app}/app/manifest_app";`])}await run_server(app, { web_folder: new URL("../web", import.meta.url), services: host_services(manifest, app), routes: host_routes(manifest, "server") });\n`,
    "hash_password.js": `// Written by X-App from the app's manifest; made afresh by every build.\n\nimport { hash_password_command } from "${x_app}/server/hash_password";\n\nawait hash_password_command("${names.env_prefix}_PASSWORD_HASH_FILE");\n`,
    "window.js": `${start("window", up, ['import * as electron from "electron";', `import { run_desktop } from "${x_app}/app/desktop";`])}run_desktop(app, electron, { ...manifest.desktop, main_dir: import.meta.dirname });\n`,
    "preload.js": `${start("preload", up, ['import { contextBridge, ipcRenderer } from "electron";', `import { run_preload } from "${x_app}/app/preload";`])}run_preload(app, { contextBridge, ipcRenderer });\n`,
    "seed.js": `${start("seed", up, [`import { call_tools } from "${x_app}/app/manifest_app";`, `import { run_seed } from "${x_app}/app/seed";`])}if (!manifest.dev?.seed) throw new Error(manifest.name + " has no dev.seed.");\nrun_seed(app, (calls, database) => manifest.dev.seed({ commands: call_tools(manifest, calls).commands, database }));\n`,
    "schema.js": [
      "// Written by X-App from the app's entities, for drizzle-kit to write their migrations from.",
      "",
      `import { entity_tables } from "${x_app}/app/entity_tables";`,
      "",
      `import manifest from "${up}${manifest_path}?${host_query}=facts";`,
      "",
      "const tables = entity_tables(manifest);",
      ...kept_entities(manifest).map(({ table }) => `export const ${table} = tables.${table};`),
      "",
    ].join("\n"),
    "drizzle.config.ts": `export default ${JSON.stringify({ dialect: "sqlite", schema: "./out/schema/schema.js", out: `./${migrations_folder}` })};\n`,
    "electron.vite.config.js": `import { desktop_manifest_config } from "${x_app}/app/desktop_config";\n\nexport default desktop_manifest_config();\n`,
    "electron-builder.json": json(electron_builder_config({ id: manifest.id, name: manifest.name, app_id: names.app_id, comment: manifest.description, link_scheme: names.link_scheme, launcher_actions: launcher_actions_of_manifest(manifest), icon: has_own_icon ? own_desktop_icon : `out/main/${built_icon}`, ...(manifest.package?.categories ? { categories: manifest.package.categories } : {}), ...(manifest.package?.flatpak_permissions ? { flatpak_permissions: manifest.package.flatpak_permissions } : {}) })),
    "page/index.html": page_html(manifest),
    "page/main.js": `${start("page", "../../../", [...(has_styles ? ['import "../../../src/app.css";'] : []), `import { render_app } from "${x_app}/app/web/app_page";`, `import { manifest_pages } from "${x_app}/app/web/manifest_page";`])}void render_app(manifest_pages(manifest, app));\n`,
  };
}

// The app's version and its migrations, which every host's entry is built with.
export function parts_file(version: string, migrations: ReturnType<typeof read_migrations>): string {
  return `// Written by X-App from package.json and migrations/.\n\nexport default ${JSON.stringify({ version, migrations }, null, 2)};\n`;
}

// Capacitor's config, which its command reads from the app's folder alone.
export function capacitor_config(manifest: Manifest): Record<string, unknown> {
  const { min_runtime_version, handlers, permissions, components } = manifest.android ?? {};
  const daemon: PhoneDaemonConfig = {
    enabled: true,
    entry: `${entries_folder}/daemon.js`,
    ...(min_runtime_version ? { minRuntimeVersion: min_runtime_version } : {}),
    ...(handlers ? { handlers: [...handlers] } : {}),
    ...(permissions ? { permissions: [...permissions] } : {}),
    ...(components ? { components: [...components] } : {}),
  };
  return {
    appId: names_of_manifest(manifest).app_id,
    appName: manifest.name,
    webDir: "out/android",
    android: { allowMixedContent: true, minWebViewVersion: min_webview_version },
    server: { errorPath: webview_error_file },
    plugins: { CapacitorHttp: { enabled: true }, XLibsPhoneDaemon: daemon },
  };
}

// The page's public files: the app's own src/public, or its icon at the sizes a browser asks for.
export function public_folder(app_folder: string): string {
  return existsSync(join(app_folder, "src/public")) ? join(app_folder, "src/public") : join(app_folder, entries_folder, "public");
}

export function write_entries(app_folder: string, manifest: Manifest): void {
  rmSync(join(app_folder, entries_folder), { recursive: true, force: true });
  for (const [file, content] of Object.entries(entry_files(manifest, manifest_file(app_folder), existsSync(join(app_folder, "src/app.css")), existsSync(join(app_folder, own_desktop_icon))))) write(app_folder, join(entries_folder, file), content);
  write(app_folder, join(entries_folder, "parts.js"), parts_file(app_version(app_folder), migrations_of(app_folder)));
  const icon = join(app_folder, "resources/icon.svg");
  if (existsSync(icon)) {
    const svg = readFileSync(icon, "utf8");
    write(app_folder, join(entries_folder, "public/icon.svg"), svg);
    for (const size of [192, 512]) write(app_folder, join(entries_folder, `public/icon-${size}.png`), render_png(svg, size));
  }
}

// The widgets a phone's home screen offers, checked as every host checks them.
export function widgets_of_manifest(app_folder: string, manifest: Manifest): readonly WidgetSpec[] {
  return build_app(manifest, { version: app_version(app_folder), migrations: [] }).widgets ?? [];
}

// The link that adds text another app shares, up to the text itself, such as x-pad://pad/add?text=; null for an app that takes none.
export function shared_text_link(app_folder: string, manifest: Manifest): string | null {
  const wanted = manifest.android?.shared_text;
  if (wanted === false) return null;
  const { entities } = build_app(manifest, { version: app_version(app_folder), migrations: [] });
  const takers = Object.values(manifest.pages).flatMap(({ shows }) => {
    const entity = Object.hasOwn(entities, shows) ? entities[shows]! : undefined;
    if (!entity || (!is_single(entity) && entity.given_id)) return [];
    const add_with = manifest.entities?.[shows]?.add_with ?? [];
    const needed = is_single(entity) ? [entity.text_field] : add_with;
    // The links take a record only when they give everything it is added with, and a share gives one text.
    const field = needed.length === 1 && ["text", "markdown"].includes(entity.fields[needed[0]!]!.type) ? needed[0]! : null;
    return field ? [{ record: shows, field }] : [];
  });
  const taker = wanted ? takers.find(({ record, field }) => record === wanted.entity && field === wanted.field) : takers[0];
  if (wanted && !taker) throw new Error(`android.shared_text names ${wanted.entity}.${wanted.field}, but no page shows a record that this one text is enough to add.`);
  return taker ? `${app_link(names_of_manifest(manifest).link_scheme, `${taker.record}/add`)}?${taker.field}=` : null;
}

