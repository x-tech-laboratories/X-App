// What X-App writes of an app that is one manifest: its entries, the packagers' configs and app.json.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseAst } from "vite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { app_facts, are_facts_current, capacitor_config, entry_files, facts_text, manifest_file, read_manifest, server_config_text, shared_text_link, write_entries, write_server_config } from "../src/app/build.ts";
import { run_x_app, usage } from "../src/app/cli.ts";
import { desktop_icon } from "../src/app/desktop_config.ts";
import { define_app, type Manifest } from "../src/app/manifest.ts";
import { min_webview_version, webview_error_file } from "../src/config/android_webview.ts";

let folder = "";

const app: Manifest = define_app({
  id: "x-media-notes",
  name: "X-Media-Notes",
  description: "Notes & media",
  summary: "Serves X-Media-Notes.",
  instructions: "Holds notes.",
  data_name: "notes",
  ports: { server: 7790, sync: 27791 },
  server_example: "https://notes.example.org",
  entities: { note: { label: "Note", fields: { text: { type: "text", hint: "It." } } } },
  pages: { notes: { label: "Notes", shows: "note" } },
  security: { images_from: ["https:"] },
  android: { permissions: ["android.permission.READ_SMS"] },
  package: { categories: ["Office"], flatpak_permissions: ["--socket=pulseaudio"], nix: { native_modules: ["usocket"] } },
});

const source = `import { hostname } from "node:os";
import { define_app } from ${JSON.stringify(join(process.cwd(), "src/app/manifest.ts"))};
export default define_app({ ...{} , id: "x-one" });`;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "x-app-build-"));
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "package.json"), '{ "version": "1.2.3" }');
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("app.json", () => {
  it("holds every name and port Nix needs, worked out from the manifest", () => {
    expect(app_facts(app)).toEqual({
      name: "x-media-notes", display_name: "X-Media-Notes", env_prefix: "X_MEDIA_NOTES", description: "Notes & media", module_description: "a web app that its devices sync with", desktop_comment: "Notes & media",
      link_scheme: "x-media-notes", app_id: "com.xtechlaboratories.xmedianotes", port: 7790, sync_port: 27791, database_file: "media-notes.db", sync_example: "https://notes.example.org/api/", desktop_categories: ["Office"], launcher_actions: [{ id: "1-notes", label: "Notes", opens: "notes" }], native_modules: ["usocket"],
    });
  });

  it("offers the sidebar's first five pages from the launcher, unless the app names its own or none", () => {
    const pages = Object.fromEntries(["a", "b", "c", "d", "e", "f"].map((id) => [id, { label: id, shows: "note" as const, ...(id === "b" ? { in_sidebar: false } : {}) }]));
    const opened = (given: typeof app) => (app_facts(given).launcher_actions as { opens: string }[] | undefined)?.map(({ opens }) => opens);
    expect(opened({ ...app, pages: { ...pages, g: { label: "g", shows: "note" } } })).toEqual(["a", "c", "d", "e", "f"]);
    expect(opened({ ...app, package: { launcher_actions: [{ label: "New", opens: "note/new" }] } })).toEqual(["note/new"]);
    expect(opened({ ...app, package: { launcher_actions: [] } })).toBeUndefined();
  });

  it("is current only while it says what the manifest does", () => {
    expect(are_facts_current(folder, app)).toBe(false);
    writeFileSync(join(folder, "app.json"), facts_text(app));
    expect(are_facts_current(folder, app)).toBe(true);
    expect(are_facts_current(folder, { ...app, ports: { server: 7791, sync: 27791 } })).toBe(false);
  });
});

describe("entries", () => {
  it("gives each host its own copy of the manifest, in code that parses", () => {
    const files = entry_files(app, "src/app.ts");
    for (const [file, host] of [["daemon.js", "daemon"], ["server.js", "server"], ["window.js", "window"], ["preload.js", "preload"], ["seed.js", "seed"], ["schema.js", "facts"]] as const) expect(files[file]).toContain(`from "../../src/app.ts?x-app=${host}"`);
    expect(files["page/main.js"]).toContain('from "../../../src/app.ts?x-app=page"');
    for (const [file, text] of Object.entries(files)) if (file.endsWith(".js")) expect(() => parseAst(text), file).not.toThrow();
    expect(files["schema.js"]).toContain("export const notes = tables.notes;");
    expect(files["hash_password.js"]).toContain('"X_MEDIA_NOTES_PASSWORD_HASH_FILE"');
  });

  it("writes the page with the pictures the app allows, and its own styles only where it has some", () => {
    const files = entry_files(app, "src/app.ts");
    expect(files["page/index.html"]).toContain("img-src 'self' data: blob: https:;");
    expect(files["page/main.js"]).not.toContain("app.css");
    expect(entry_files(app, "src/app.ts", true)["page/main.js"]).toContain('import "../../../src/app.css";');
  });

  it("writes the packagers' configs from the same names", () => {
    expect(JSON.parse(entry_files(app, "src/app.ts")["electron-builder.json"]!)).toMatchObject({ appId: "com.xtechlaboratories.xmedianotes", executableName: "x-media-notes", linux: { category: "Office" }, flatpak: { finishArgs: expect.arrayContaining(["--socket=pulseaudio"]) } });
    expect(capacitor_config(app)).toMatchObject({ appId: "com.xtechlaboratories.xmedianotes", appName: "X-Media-Notes", webDir: "out/android", plugins: { XLibsPhoneDaemon: { enabled: true, entry: "out/entries/daemon.js", permissions: ["android.permission.READ_SMS"] } } });
  });

  it("has Capacitor show the error page on a WebView older than the page is built for", () => {
    expect(capacitor_config(app)).toMatchObject({ android: { allowMixedContent: true, minWebViewVersion: min_webview_version }, server: { errorPath: webview_error_file } });
  });

  it("makes the folder afresh, with the app's version, migrations and icon", () => {
    writeFileSync(join(folder, "src/app.tsx"), "");
    mkdirSync(join(folder, "migrations/1_start"), { recursive: true });
    writeFileSync(join(folder, "migrations/1_start/migration.sql"), "CREATE TABLE notes (id text);\n--> statement-breakpoint\nCREATE TABLE more (id text);");
    mkdirSync(join(folder, "resources"));
    writeFileSync(join(folder, "resources/icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"></svg>');
    mkdirSync(join(folder, "out/entries"), { recursive: true });
    writeFileSync(join(folder, "out/entries/old.js"), "");

    write_entries(folder, app);

    expect(existsSync(join(folder, "out/entries/old.js"))).toBe(false);
    expect(readFileSync(join(folder, "out/entries/parts.js"), "utf8")).toContain('"version": "1.2.3"');
    expect(readFileSync(join(folder, "out/entries/parts.js"), "utf8")).toContain('"CREATE TABLE more (id text);"');
    expect(readFileSync(join(folder, "out/entries/daemon.js"), "utf8")).toContain("src/app.tsx?x-app=daemon");
    expect(existsSync(join(folder, "out/entries/public/icon-192.png"))).toBe(true);
    const packager_icon = () => (JSON.parse(readFileSync(join(folder, "out/entries/electron-builder.json"), "utf8")) as { linux: { icon: string } }).linux.icon;
    expect(packager_icon()).toBe("out/main/icon.png");
    writeFileSync(join(folder, "resources/icon.png"), "");
    write_entries(folder, app);
    expect(packager_icon()).toBe("resources/icon.png");
  });
});

describe("the desktop icon", () => {
  it("is drawn beside the window's code, unless the app keeps one", () => {
    const drawn: unknown[] = [];
    const draw = () => (desktop_icon(folder).generateBundle as unknown as (this: unknown) => void).call({ emitFile: (file: { fileName: string }) => drawn.push(file.fileName) });
    draw();
    expect(drawn).toEqual([]);
    mkdirSync(join(folder, "resources"));
    writeFileSync(join(folder, "resources/icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"></svg>');
    draw();
    expect(drawn).toEqual(["icon.png"]);
    writeFileSync(join(folder, "resources/icon.png"), "");
    draw();
    expect(drawn).toEqual(["icon.png"]);
  });

  it("is named to the packager from where it is", () => {
    const icon = (has_own_icon: boolean) => (JSON.parse(entry_files(app, "src/app.ts", false, has_own_icon)["electron-builder.json"]!) as { linux: { icon: string } }).linux.icon;
    expect([icon(false), icon(true)]).toEqual(["out/main/icon.png", "resources/icon.png"]);
  });
});

describe("the x-app command", () => {
  const written = source.replace("...{} , ", "").replace('id: "x-one"', 'id: "x-one", name: "X-One", description: "One", summary: "One.", instructions: "One.", data_name: "things", ports: { server: 7990, sync: 27991 }, server_example: "https://one.example.org", pages: {}, daemon: { schedules: { a: { every: "1h", run: () => hostname() } } }');

  it("reads the manifest with every function left out", async () => {
    expect(() => manifest_file(folder)).toThrow("has no src/app.ts");
    writeFileSync(join(folder, "src/app.ts"), written);
    const manifest = await read_manifest(folder);
    expect(manifest.name).toBe("X-One");
    expect(manifest.daemon).toBeUndefined();
  });

  it("makes the dev server's config from the manifest, unless the app keeps one", async () => {
    writeFileSync(join(folder, "src/app.ts"), written.replace("pages: {},", 'pages: {}, dev: { server_config: { plugins_folder: "dev-data/plugins" } },'));
    const config = { database: "dev-data/server/one.db", backups_folder: "dev-data/server/backups", plugins_folder: "dev-data/plugins" };
    expect(JSON.parse(await server_config_text(folder))).toEqual(config);
    const file = await write_server_config(folder);
    expect(JSON.parse(readFileSync(join(folder, file), "utf8"))).toEqual(config);

    writeFileSync(join(folder, "config.example.json"), '{ "database": "own.db" }');
    expect(await server_config_text(folder)).toBe('{ "database": "own.db" }');
    expect(await write_server_config(folder)).toBe("config.example.json");
  });

  it("writes app.json, and refuses to build while it is out of date", async () => {
    writeFileSync(join(folder, "src/app.ts"), written);
    await expect(run_x_app(["build"], folder)).rejects.toThrow("app.json does not say what the manifest does");
    await run_x_app(["facts"], folder);
    expect(JSON.parse(readFileSync(join(folder, "app.json"), "utf8"))).toMatchObject({ name: "x-one", port: 7990 });
    await run_x_app(["facts", "--check"], folder);
  });

  it("names what there is when asked for something else", async () => {
    writeFileSync(join(folder, "src/app.ts"), written);
    await expect(run_x_app(["bild"], folder)).rejects.toThrow("There is no bild; there is build, dev, facts, db, seed, config, test, files.");
    for (const command of ["build", "dev", "db", "facts", "seed", "config", "test", "files"]) expect(usage).toContain(`\n  ${command}`);
  });

  it("says how the manifest must be written when the build cannot read it", async () => {
    writeFileSync(join(folder, "src/app.ts"), source);
    await expect(read_manifest(folder)).rejects.toThrow("names each of its parts itself");
  });
});

describe("text another app shares", () => {
  const notes = (add_with: string[], android: Manifest["android"] = {}): Manifest => ({
    ...app,
    android,
    entities: {
      note: { label: "Note", add_with, fields: { text: { type: "text", hint: "It." }, title: { type: "text", hint: "Its title." }, done: { type: "boolean", hint: "Whether it is done." } } },
      pad: { label: "Pad", single: true, body: "words", fields: { words: { type: "markdown", hint: "What it says." } } },
    },
    pages: { history: { label: "History", shows: "history" }, notes: { label: "Notes", shows: "note" }, pad: { label: "Pad", shows: "pad" } },
  });

  it("goes to the first page's record that one text is enough to add", () => {
    expect(shared_text_link(folder, notes(["title"]))).toBe("x-media-notes://note/add?title=");
    for (const add_with of [[], ["title", "text"], ["done"]]) expect(shared_text_link(folder, notes(add_with))).toBe("x-media-notes://pad/add?words=");
    expect(shared_text_link(folder, app)).toBeNull();
  });

  it("goes where the manifest says, or nowhere", () => {
    expect(shared_text_link(folder, notes(["title"], { shared_text: { entity: "pad", field: "words" } }))).toBe("x-media-notes://pad/add?words=");
    expect(shared_text_link(folder, notes(["title"], { shared_text: false }))).toBeNull();
    expect(() => shared_text_link(folder, notes(["title"], { shared_text: { entity: "note", field: "text" } }))).toThrow("note.text");
  });
});
