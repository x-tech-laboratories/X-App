import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Background, define_app, define_feature, is_backup_schedule, is_read_only } from "../src/app/define.ts";
import { current_caller } from "../src/caller.ts";
import type { SqlDatabase } from "../src/sql.ts";
import { read_desktop_settings } from "../src/app/protocol.ts";
import { open_app_database, type AppDatabase } from "../src/app/server.ts";
import { note_history, notes_feature, notes_hooks, sample_app, sample_app_options } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

function open_database(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  sample_app.open_store(database);
  return database;
}

let opened: AppDatabase | null = null;

afterEach(() => {
  opened?.close();
  opened = null;
});

function open_in_temp(): { folder: string; data: AppDatabase } {
  const folder = mkdtempSync(join(tmpdir(), "x-libs-app-db-"));
  opened = open_app_database(sample_app, join(folder, "sample.db"), join(folder, "backups"));
  return { folder, data: opened };
}

// ============================================================================
// Store
// ============================================================================

describe("app store", () => {
  it("records each feature's schema version and opens again without redoing a step", () => {
    const database = open_database();
    sample_app.open_store(database);

    const versions = database.prepare("SELECT owner, version FROM schema_versions ORDER BY owner").all().map((row) => ({ ...row }));

    expect(versions).toEqual([{ owner: "command_requests", version: 1 }, { owner: "notes", version: 1 }, { owner: "permissions", version: 4 }, { owner: "settings", version: 1 }]);
  });

  it("takes the triggers off and puts them back inside a transaction, not a commit for each", () => {
    const database = open_database();
    const outside: string[] = [];
    const exec = database.exec.bind(database);
    database.exec = (sql: string) => {
      if (/^\s*(DROP|CREATE) TRIGGER/i.test(sql) && !database.isTransaction) outside.push(sql.trim().split("\n")[0]!);
      return exec(sql);
    };

    sample_app.open_store(database);

    expect(outside).toEqual([]);
    expect((database.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'trigger'").get() as { count: number }).count).toBeGreaterThan(0);
  });

  it("keeps the base's, the app's and each feature's settings, the ones never set at their defaults", () => {
    const database = open_database();
    const methods = sample_app.bind_methods(() => database, () => undefined);

    methods.set_setting("currency", "JMD");

    expect(sample_app.setting_defaults).toMatchObject({ history_days: 365, currency: "USD", "notes.sort": "title" });
    expect(methods.get_settings()).toEqual({ ...sample_app.setting_defaults, currency: "JMD" });
  });

  it("keeps this device's backup schedule out of sync and out of a settings export", () => {
    const database = open_database();
    const methods = sample_app.bind_methods(() => database, () => undefined);

    methods.set_setting("currency", "JMD");
    methods.set_setting("backup_schedule", { automatic: false, to_keep: 3 });

    expect(methods.export_settings().settings).toEqual({ currency: "JMD" });
    expect(sample_app.settings_store.local_keys).toEqual(["backup_schedule"]);
  });

  it("announces writes, sync or not, and records a version after each, but not after a read", async () => {
    const database = open_database();
    const on_change = vi.fn();
    const methods = sample_app.bind_methods(() => database, on_change);

    methods.list_notes();
    const id = methods.add_note("Groceries");
    await methods.rename_note(id, "Shopping");

    expect(on_change).toHaveBeenCalledTimes(2);
    expect(note_history.read_versions(database, id).map((version) => version.snapshot?.title)).toEqual(["Shopping", "Groceries"]);
    expect(sample_app.sync_engine.collect_changes_since(database, 0, "").changes.some((change) => change.table === "notes")).toBe(true);
  });

  it("names the tables each change since the last one wrote, and cannot tell on a connection's first call or after a restore", () => {
    const database = open_database();
    const methods = sample_app.bind_methods(() => database, () => undefined);
    expect(sample_app.take_data_change(database)).toBeNull();

    methods.add_note("Groceries");
    const tables = sample_app.take_data_change(database)?.tables ?? [];
    expect(tables).toContain("notes");
    expect(tables).toContain("note_versions");
    expect(sample_app.take_data_change(database)?.tables).not.toContain("notes");

    sample_app.sync_engine.forget_history(database);
    expect(sample_app.take_data_change(database)).toBeNull();
  });

  it("describes every call of every feature once", () => {
    expect(sample_app.method_names).toEqual(expect.arrayContaining(["get_settings", "set_setting", "list_notes", "add_note"]));
    expect(Object.keys(sample_app.api_spec)).toEqual(expect.arrayContaining(sample_app.method_names));
  });

  it("tells reads from writes by their names", () => {
    expect(is_read_only("list_notes")).toBe(true);
    expect(is_read_only("export_settings")).toBe(true);
    expect(is_read_only("add_note")).toBe(false);
  });

  it("tells a database with steps to run from a new or current one", () => {
    const database = new DatabaseSync(":memory:");
    expect(sample_app.needs_upgrade(database)).toBe(false);

    sample_app.open_store(database);
    expect(sample_app.needs_upgrade(database)).toBe(false);

    database.prepare("UPDATE schema_versions SET version = 0 WHERE owner = 'notes'").run();
    expect(sample_app.needs_upgrade(database)).toBe(true);
  });

  it("prunes versions older than the days set, each note keeping its newest", async () => {
    const database = open_database();
    const methods = sample_app.bind_methods(() => database, () => undefined);
    const id = methods.add_note("Old");
    database.prepare("UPDATE note_versions SET changed_at = '2000-01-01T00:00:00.000Z'").run();
    await methods.rename_note(id, "New");

    sample_app.open_store(database);

    expect(note_history.read_versions(database, id).map((version) => version.snapshot?.title)).toEqual(["New"]);
  });

  it("names its bridges after the app", () => {
    expect(sample_app.bridges.calls.api_name).toBe("x_sample");
    expect(sample_app.bridges.device.api_name).toBe("x_sample_device");
    expect(sample_app.bridges.events.api_name).toBe("x_sample_events");
  });
});

// ============================================================================
// Desktop settings and schedules
// ============================================================================

describe("history days", () => {
  it("keeps the app's own default for how far the history reaches back, 365 unless it gives one", () => {
    const short = define_app({ id: "x-short", name: "X-Short", env_prefix: "X_SHORT", version: "1", summary: "", instructions: "", data_name: "notes", database_file: "short.db", backup_prefix: "short", ports: { server: 1, peer: 22000 }, server_example: "", features: [], history_days: 180 });

    expect(short.setting_defaults).toMatchObject({ history_days: 180 });
    expect(sample_app.setting_defaults).toMatchObject({ history_days: 365 });
  });
});

describe("sync port", () => {
  it("refuses a sync port outside 10000 to 32767", () => {
    const at = (peer: number) => () => define_app({ id: "x-port", name: "X-Port", env_prefix: "X_PORT", version: "1", summary: "", instructions: "", data_name: "notes", database_file: "port.db", backup_prefix: "port", ports: { server: 1, peer }, server_example: "", features: [] });
    expect(at(3928)).toThrow("X-Port's sync port 3928 must be from 10000 to 32767.");
    expect(at(40000)).toThrow("from 10000 to 32767");
    expect(at(23928)).not.toThrow();
  });
});

describe("older layouts and daily pruning", () => {
  const bare = { id: "x-old", name: "X-Old", env_prefix: "X_OLD", version: "1", summary: "", instructions: "", data_name: "notes", database_file: "old.db", backup_prefix: "old", ports: { server: 1, peer: 22000 }, server_example: "" } as const;

  it("brings an older layout in line before any migration, and says an upgrade is needed until then", () => {
    const old = define_app({
      ...bare,
      features: [notes_feature],
      upgrade_layout: {
        needed: (database) => database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'old_versions'").get() !== undefined,
        run: (database) => database.exec("DROP TABLE old_versions"),
      },
    });
    const database = new DatabaseSync(":memory:");
    database.exec("CREATE TABLE old_versions (feature TEXT)");

    expect(old.needs_upgrade(database)).toBe(true);
    old.open_store(database);

    expect(old.needs_upgrade(database)).toBe(false);
    expect(database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'old_versions'").get()).toBeUndefined();
  });

  it("lets an import take keys the app knows without a spec of their own", () => {
    const knowing = define_app({ ...bare, features: [], settings_knows: (key) => key.startsWith("diet.target_") });
    const database = new DatabaseSync(":memory:");
    knowing.open_store(database);
    const methods = knowing.bind_methods(() => database, () => undefined);

    methods.import_settings({ app: "x-old", kind: "settings", version: 1, settings: { "diet.target_protein": 120, "other.key": 1 } });

    expect(methods.get_settings()).toMatchObject({ "diet.target_protein": 120 });
    expect(methods.get_settings()).not.toHaveProperty("other.key");
  });

  it("prunes old versions after a write once a day, so a server running for weeks still prunes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const database = open_database();
      const methods = sample_app.bind_methods(() => database, () => undefined);
      const id = methods.add_note("Old");
      database.prepare("UPDATE note_versions SET changed_at = '2000-01-01T00:00:00.000Z'").run();
      await methods.rename_note(id, "Newer");
      expect(note_history.read_versions(database, id)).toHaveLength(2);

      vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
      await methods.rename_note(id, "Newest");

      expect(note_history.read_versions(database, id).map((version) => version.snapshot?.title)).toEqual(["Newest", "Newer"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves a schedule an older version kept elsewhere into the setting once, and drops a damaged one", () => {
    const database = open_database();

    sample_app.adopt_backup_schedule(database, { automatic: "yes" });
    expect(sample_app.read_backup_schedule(database)).toEqual({ automatic: true, to_keep: 14 });

    sample_app.adopt_backup_schedule(database, { automatic: false, to_keep: 4 });
    sample_app.adopt_backup_schedule(database, { automatic: true, to_keep: 9 });

    expect(sample_app.read_backup_schedule(database)).toEqual({ automatic: false, to_keep: 4 });
  });
});

describe("feature hooks and callers", () => {
  it("tells a feature when the database opens and after every write, but not after a read", async () => {
    const before = { ...notes_hooks };
    const database = open_database();
    const methods = sample_app.bind_methods(() => database, () => undefined);

    methods.add_note("Groceries");
    await methods.rename_note("note-x", "Shopping");
    methods.list_notes();

    expect(notes_hooks.opened).toBe(before.opened + 1);
    expect(notes_hooks.writes).toBe(before.writes + 2);
  });

  it("answers a call that leaves work running at once, and tells of its writes again once the work has finished", async () => {
    let finish = (): void => undefined;
    const work = new Promise<void>((resolve) => (finish = resolve));
    const writes = { count: 0 };
    const refreshing = define_app({
      ...sample_app_options,
      features: [define_feature({
        id: "jobs",
        migrations: ["CREATE TABLE jobs (id TEXT PRIMARY KEY, state TEXT NOT NULL)"],
        tables: [{ name: "jobs", key_columns: ["id"] }],
        methods: {
          start_refresh: (database: SqlDatabase) => {
            database.prepare("INSERT INTO jobs (id, state) VALUES ('refresh', 'running')").run();
            return new Background({ started: true }, work);
          },
        },
        api: { start_refresh: { description: "Starts a refresh.", params: [] } },
        after_write: () => void writes.count++,
      })],
    });
    const database = new DatabaseSync(":memory:");
    refreshing.open_store(database);
    const on_change = vi.fn();

    const answer = refreshing.bind_methods(() => database, on_change).start_refresh();

    expect(answer).toEqual({ started: true });
    expect(on_change).toHaveBeenCalledTimes(1);
    expect(writes.count).toBe(1);
    finish();
    await work;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(on_change).toHaveBeenCalledTimes(2);
    expect(writes.count).toBe(2);
  });

  it("keeps what opening changed as a version made on this device", () => {
    const database = open_database();
    sample_app.bind_methods(() => database, () => undefined).add_note("rename me");

    sample_app.open_store(database);

    const id = (database.prepare("SELECT id FROM notes").get() as { id: string }).id;
    expect(note_history.read_versions(database, id).map((version) => version.snapshot.title)).toContain("Renamed on opening");
  });

  it("runs each call as the caller it is bound for, the page unless told", () => {
    const database = open_database();

    expect(sample_app.bind_methods(() => database, () => undefined).get_note_caller()).toBe("page");
    expect(sample_app.bind_methods(() => database, () => undefined, "engine").get_note_caller()).toBe("engine");
  });

  it("marks the specs' page-only calls and the user-only settings' writes as page-only", () => {
    expect(sample_app.page_only.is_page_only("clear_notes")).toBe(true);
    expect(sample_app.page_only.is_page_only_call("set_setting", ["notes.locked", true])).toBe(true);
    expect(sample_app.page_only.is_page_only_call("set_setting", ["currency", "EUR"])).toBe(false);
  });
});

describe("desktop settings", () => {
  it("fills in each default where a setting is missing or damaged", () => {
    expect(read_desktop_settings(null)).toEqual({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true, start_in_tray: false });
    expect(read_desktop_settings({ keep_running_in_background: false, start_at_login: "yes" })).toEqual({ show_tray_icon: true, keep_running_in_background: false, start_at_login: true, start_in_tray: false });
  });

  it("keeps the app's own switches beside the base's, and drops keys it does not know", () => {
    const own = { notify_inbox: { default: true, label: "Inbox notifications" } };

    expect(read_desktop_settings({ notify_inbox: false, stray: true }, own)).toEqual({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true, start_in_tray: false, notify_inbox: false });
    expect(read_desktop_settings(null, own).notify_inbox).toBe(true);
  });

  it("takes a backup schedule only with a whole number to keep", () => {
    expect(is_backup_schedule({ automatic: true, to_keep: 3 })).toBe(true);
    expect(is_backup_schedule({ automatic: true, to_keep: -1 })).toBe(false);
    expect(is_backup_schedule(null)).toBe(false);
  });
});

// ============================================================================
// Database file
// ============================================================================

describe("app database", { timeout: 30_000 }, () => {
  it("takes a daily backup on opening and one by hand, named for the app", async () => {
    const { data } = open_in_temp();
    await vi.waitFor(async () => expect((await data.backup_methods.list_backups()).some((backup) => backup.is_automatic)).toBe(true));

    await data.backup_methods.create_backup();

    const listed = await data.backup_methods.list_backups();
    expect(listed.some((backup) => !backup.is_automatic)).toBe(true);
    expect(listed.every((backup) => /^sample-.*\.db$/.test(backup.name))).toBe(true);
  });

  it("tidies a file a clean-up left mostly empty when it opens", () => {
    const { folder, data } = open_in_temp();
    const connection = data.database();
    const add = connection.prepare("INSERT INTO notes (id, title) VALUES (?, ?)");
    for (let row = 0; row < 2000; row += 1) add.run(`n${row}`, "x".repeat(500));
    connection.exec("DELETE FROM notes");
    expect((connection.prepare("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count).toBeGreaterThan(0);
    data.close();

    opened = open_app_database(sample_app, join(folder, "sample.db"), join(folder, "backups"));
    expect((opened.database().prepare("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count).toBe(0);
  });

  it("answers REGEXP, which filter_sql's regex test compiles to, on every connection it opens", () => {
    const { data } = open_in_temp();
    expect(data.database().prepare("SELECT 'So What' REGEXP '^So' AS matched").get()).toEqual({ matched: 1 });
  });

  it("restores a backup, backing up the current data first, and keeps answering on the new connection", async () => {
    const { data } = open_in_temp();
    const methods = sample_app.bind_methods(data.database, () => undefined);
    const id = methods.add_note("Before");
    const before = await data.backup_methods.create_backup();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await methods.rename_note(id, "After");

    await data.backup_methods.restore_backup(before.name);

    expect(methods.list_notes()).toEqual([{ id, title: "Before" }]);
    expect((await data.backup_methods.list_backups()).filter((backup) => !backup.is_automatic)).toHaveLength(2);
  });

  it("keeps the schedule on this device, out of what syncs, and refuses a damaged one", () => {
    const { data } = open_in_temp();
    expect(data.backup_methods.get_backup_schedule()).toEqual({ automatic: true, to_keep: 14 });

    data.backup_methods.set_backup_schedule({ automatic: false, to_keep: 3 });

    expect(data.backup_methods.get_backup_schedule()).toEqual({ automatic: false, to_keep: 3 });
    const changes = sample_app.sync_engine.collect_changes_since(data.database(), 0, "").changes;
    expect(changes.some((change) => change.table === "settings" && change.key === "backup_schedule")).toBe(false);
    expect(() => data.backup_methods.set_backup_schedule({ automatic: true, to_keep: -1 })).toThrow("whole number");
  });

  it("moves the schedule an older version kept in backup-schedule.json into the setting, and removes the file", () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-db-"));
    writeFileSync(join(folder, "backup-schedule.json"), JSON.stringify({ automatic: false, to_keep: 5 }));

    opened = open_app_database(sample_app, join(folder, "sample.db"), join(folder, "backups"));

    expect(opened.backup_methods.get_backup_schedule()).toEqual({ automatic: false, to_keep: 5 });
    expect(existsSync(join(folder, "backup-schedule.json"))).toBe(false);
  });

  it("drops a damaged backup-schedule.json, keeping the default", () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-db-"));
    writeFileSync(join(folder, "backup-schedule.json"), "{ not json");

    opened = open_app_database(sample_app, join(folder, "sample.db"), join(folder, "backups"));

    expect(opened.backup_methods.get_backup_schedule()).toEqual({ automatic: true, to_keep: 14 });
    expect(existsSync(join(folder, "backup-schedule.json"))).toBe(false);
  });

  it("backs up a database before upgrading it", () => {
    const { folder, data } = open_in_temp();
    data.database().prepare("UPDATE schema_versions SET version = 0 WHERE owner = 'notes'").run();
    data.database().exec("DROP TABLE notes");
    data.close();

    opened = open_app_database(sample_app, join(folder, "sample.db"), join(folder, "backups"));

    expect(readdirSync(join(folder, "backups")).some((name) => /^sample-.*\.db$/.test(name))).toBe(true);
  });
});

// ============================================================================
// Tools and upgrades
// ============================================================================

describe("app tools", () => {
  const tools = define_feature({
    id: "note_tools",
    migrations: [],
    tables: [],
    methods: {
      list_titles: (database: SqlDatabase): string[] => (database.prepare("SELECT title FROM notes ORDER BY title").all() as { title: string }[]).map((row) => row.title),
      add_titled: (database: SqlDatabase, title: string): string => {
        database.prepare("INSERT INTO notes (id, title) VALUES (?, ?)").run(`tool-${title}`, title);
        return current_caller();
      },
    },
    api: {
      list_titles: { description: "Every note's title.", params: [] },
      add_titled: { description: "Adds a note by its title.", params: [{ name: "title", schema: { type: "string" } }] },
    },
  });
  const with_tools = define_app({ ...sample_app_options, tools });

  it("offers the page's calls over MCP unless the app gives tools of its own", () => {
    expect(Object.keys(sample_app.mcp.api)).toEqual(Object.keys(sample_app.api_spec));
    expect(Object.keys(with_tools.mcp.api)).toEqual(["list_titles", "add_titled"]);
    expect(with_tools.method_names).not.toContain("add_titled");
  });

  it("runs a tool as a program, recording and announcing its writes, and refuses one it does not offer", async () => {
    const database = new DatabaseSync(":memory:");
    with_tools.open_store(database);
    const on_change = vi.fn();

    expect(await with_tools.mcp.call(() => database, on_change, "add_titled", ["Groceries"])).toBe("program");
    expect(on_change).toHaveBeenCalledOnce();
    expect(await with_tools.mcp.call(() => database, on_change, "list_titles", [])).toEqual(["Groceries"]);
    expect(on_change).toHaveBeenCalledOnce();
    expect(note_history.read_versions(database, "tool-Groceries")).toHaveLength(1);
    expect(() => with_tools.mcp.call(() => database, on_change, "list_notes", [])).toThrow("X-Sample has no tool list_notes");
  });
});

describe("app upgrades", () => {
  it("takes sync's and history's triggers off while a step drops a column they name", () => {
    const folder = mkdtempSync(join(tmpdir(), "x-libs-app-upgrade-"));
    const file = join(folder, "sample.db");
    const first = new DatabaseSync(file);
    const wider = define_feature({ ...notes_feature, migrations: ["CREATE TABLE notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, extra TEXT)"] });
    define_app({ ...sample_app_options, features: [wider] }).open_store(first);
    first.prepare("INSERT INTO notes (id, title, extra) VALUES ('a', 'Kept', 'gone')").run();
    first.close();

    const narrower = define_feature({ ...wider, migrations: [...wider.migrations, "ALTER TABLE notes DROP COLUMN extra"] });
    const second = new DatabaseSync(file);
    define_app({ ...sample_app_options, features: [narrower] }).open_store(second);

    expect(second.prepare("SELECT id, title FROM notes").all().map((row) => ({ ...row }))).toEqual([{ id: "a", title: "Kept" }]);
    second.close();
  });
});

describe("app theme", () => {
  it("is a synced setting in every app but one whose server is the only copy", () => {
    const single_copy = define_app({ ...sample_app_options, sync: false });

    expect(sample_app.setting_defaults).toMatchObject({ theme: "system" });
    expect(sample_app.settings_store.local_keys).not.toContain("theme");
    expect(single_copy.setting_defaults).not.toHaveProperty("theme");
    expect(define_app({ ...sample_app_options, sync: false, synced_theme: true }).setting_defaults).not.toHaveProperty("theme");
  });
});

// ============================================================================
// Catalogues
// ============================================================================

describe("the catalogue calls", () => {
  const bound = (database: DatabaseSync) => sample_app.bind_methods(() => database, () => undefined);

  it("lists each feature's tables as a catalogue with JSON and CSV, and leaves the settings out", async () => {
    expect(sample_app.catalogues.map((catalogue) => catalogue.id)).toEqual(["notes"]);
    expect(await bound(open_database()).list_transfer_formats()).toEqual([{
      catalogue: "notes",
      label: "Notes",
      tables: ["notes"],
      exports: [{ id: "json", label: "JSON", description: "One file holding everything, which an import reads back exactly.", extensions: ["json"], media_type: "application/json" }, { id: "csv", label: "CSV", description: "One file a spreadsheet opens.", extensions: ["csv"], media_type: "text/csv" }],
      imports: [{ id: "json", label: "JSON", description: "One file holding everything, which an import reads back exactly.", extensions: ["json"], media_type: "application/json" }, { id: "csv", label: "CSV", description: "One file a spreadsheet opens.", extensions: ["csv", "zip"], media_type: "text/csv" }],
    }]);
  });

  it("exports a catalogue and imports it into equal rows, as JSON and as CSV", async () => {
    for (const format of ["json", "csv"]) {
      const from = open_database();
      const calls = bound(from);
      calls.add_note("Milk");
      calls.add_note("Eggs");
      const file = await calls.export_catalogue("notes", format);
      expect(file.name).toMatch(new RegExp(`^x-sample-notes-\\d{4}-\\d\\d-\\d\\d\\.${format}$`));

      const into = open_database();
      expect(await bound(into).get_import_preview("notes", format, file)).toEqual({ added: 2, unchanged: 0, differing: [] });
      expect(await bound(into).import_catalogue("notes", format, file)).toEqual({ added: 2, updated: 0, unchanged: 0, kept: 0 });
      expect(bound(into).list_notes()).toEqual(calls.list_notes());
    }
  });

  it("refuses an import while rows differ, until told which to keep", async () => {
    const database = open_database();
    const calls = bound(database);
    const id = calls.add_note("Milk");
    const file = await calls.export_catalogue("notes", "json");
    await calls.rename_note(id, "Oat milk");
    expect(await calls.get_import_preview("notes", "json", file.text)).toEqual({ added: 0, unchanged: 0, differing: [{ table: "notes", key: id, title: "Oat milk", fields: [{ column: "title", mine: "Oat milk", theirs: "Milk" }] }] });
    await expect(calls.import_catalogue("notes", "json", file.text)).rejects.toThrow("1 row differs");
    expect(await calls.import_catalogue("notes", "json", file.text, "theirs")).toEqual({ added: 0, updated: 1, unchanged: 0, kept: 0 });
    expect(calls.list_notes()).toEqual([{ id, title: "Milk" }]);
  });

  it("names what it has when asked for a catalogue or format it lacks", async () => {
    const calls = bound(open_database());
    await expect(calls.export_catalogue("books", "json")).rejects.toThrow("X-Sample has no catalogue books; it has notes.");
    await expect(calls.export_catalogue("notes", "ics")).rejects.toThrow("Notes has no format ics; it has json, csv.");
  });

  it("backs up before an import writes, and not when the file brings nothing new", async () => {
    const { folder, data } = open_in_temp();
    const calls = sample_app.bind_methods(data.database, () => undefined);
    // The daily backup a first opening takes is not counted.
    const backups = () => readdirSync(join(folder, "backups")).filter((name) => !name.includes("-auto")).length;
    const file = { name: "notes.csv", text: "id,title\r\nn-9,From a file\r\n" };
    const before = backups();
    await calls.import_catalogue("notes", "csv", file);
    expect(backups()).toBe(before + 1);
    await calls.import_catalogue("notes", "csv", file);
    expect(backups()).toBe(before + 1);
    expect(calls.list_notes()).toEqual([{ id: "n-9", title: "From a file" }]);
  });

  it("records an imported row in the history, as any write", async () => {
    const database = open_database();
    await bound(database).import_catalogue("notes", "csv", "id,title\r\nn-7,Imported\r\n");
    expect(note_history.read_versions(database, "n-7")).toHaveLength(1);
  });
});
