import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { migrate, type SqlDatabase } from "../src/sql.ts";
import { create_sync_engine, mark_peer_for_resend } from "../src/sync_engine.ts";

const engine = create_sync_engine({
  tables: [
    { name: "lists", key_columns: ["id"] },
    { name: "items", key_columns: ["id"], local_columns: ["seen_here"] },
    { name: "settings", key_columns: ["key"], local_keys: ["window_size"] },
  ],
});

function open_device(): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  migrate(database, [
    `CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL);
     CREATE TABLE items (id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, seen_here INTEGER);
     CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  ]);
  engine.install(database);
  return database;
}

// Sends one device's changes the other has not had and marks them sent, as a peer's exchange does.
function push(from: SqlDatabase, to: SqlDatabase, using = engine): number {
  const receiver = using.read_state(to).site;
  const known = using.read_peer(from, receiver);
  const outgoing = using.collect_changes_since(from, known.sent_seq, receiver);
  using.write_peer(from, receiver, { site: receiver, sent_seq: outgoing.up_to_seq });
  return using.apply_changes(to, outgoing.changes);
}

function rows(database: SqlDatabase, sql: string): unknown[] {
  return database.prepare(sql).all().map((row) => ({ ...(row as object) }));
}

// Sends the changes in pages of at most about `limit` cells, as exchanges do, and returns how many pages it took.
function push_in_pages(from: SqlDatabase, to: SqlDatabase, limit: number): number {
  const receiver = engine.read_state(to).site;
  for (let pages = 1; ; pages += 1) {
    const known = engine.read_peer(from, receiver);
    const page = engine.collect_changes_page(from, known.sent_seq, receiver, limit);
    engine.write_peer(from, receiver, { site: receiver, sent_seq: page.up_to_seq });
    engine.apply_changes(to, page.changes);
    if (!page.more) return pages;
  }
}

describe("sync engine", () => {
  it("sends a long history in pages, each row whole and after the row it points at", () => {
    const phone = open_device();
    const desktop = open_device();

    phone.exec("INSERT INTO lists VALUES ('l1', 'Push day'); INSERT INTO items (id, list_id, title) VALUES ('i1', 'l1', 'Bench')");
    for (let index = 2; index <= 30; index += 1) phone.exec(`INSERT INTO items (id, list_id, title) VALUES ('i${index}', 'l1', 'Set ${index}')`);
    // The item moves to a list made after it, so its page must bring that list along.
    phone.exec("INSERT INTO lists VALUES ('l2', 'Pull day'); UPDATE items SET list_id = 'l2', title = 'Row' WHERE id = 'i1'");

    expect(push_in_pages(phone, desktop, 3)).toBeGreaterThan(10);
    expect(rows(desktop, "SELECT id, list_id, title FROM items WHERE id = 'i1'")).toEqual([{ id: "i1", list_id: "l2", title: "Row" }]);
    expect(rows(desktop, "SELECT count(*) AS count FROM items")).toEqual([{ count: 30 }]);
    expect(rows(desktop, "SELECT id, name FROM lists ORDER BY id")).toEqual([{ id: "l1", name: "Push day" }, { id: "l2", name: "Pull day" }]);
  });

  it("gives a page whose first item points at a list only a later change made", () => {
    const phone = open_device();
    phone.exec("INSERT INTO lists VALUES ('l1', 'Push day'); INSERT INTO items (id, list_id, title) VALUES ('i1', 'l1', 'Bench')");
    phone.exec("INSERT INTO lists VALUES ('l2', 'Pull day'); UPDATE items SET list_id = 'l2' WHERE id = 'i1'; DELETE FROM lists WHERE id = 'l1'");

    const { seq } = phone.prepare("SELECT seq FROM sync_cells WHERE table_name = 'items' AND row_key = 'i1' ORDER BY seq LIMIT 1").get() as { seq: number };
    const page = engine.collect_changes_page(phone, seq - 1, "", 1);
    expect(page.more).toBe(true);
    const desktop = open_device();
    engine.apply_changes(desktop, page.changes);
    expect(rows(desktop, "SELECT id, list_id FROM items")).toEqual([{ id: "i1", list_id: "l2" }]);
  });

  it("carries new rows, edits and deletes from one device to another", () => {
    const phone = open_device();
    const desktop = open_device();

    phone.exec("INSERT INTO lists VALUES ('l1', 'Push day'); INSERT INTO items (id, list_id, title) VALUES ('i1', 'l1', 'Bench')");
    push(phone, desktop);
    expect(rows(desktop, "SELECT id, title, done FROM items")).toEqual([{ id: "i1", title: "Bench", done: 0 }]);

    phone.exec("UPDATE items SET done = 1 WHERE id = 'i1'");
    push(phone, desktop);
    expect(rows(desktop, "SELECT done FROM items")).toEqual([{ done: 1 }]);

    phone.exec("DELETE FROM items WHERE id = 'i1'");
    push(phone, desktop);
    expect(rows(desktop, "SELECT * FROM items")).toEqual([]);
  });

  it("keeps edits to different values of one row from two devices, and the later edit of the same value", () => {
    const phone = open_device();
    const desktop = open_device();
    phone.exec("INSERT INTO lists VALUES ('l1', 'Push day'); INSERT INTO items (id, list_id, title) VALUES ('i1', 'l1', 'Bench')");
    push(phone, desktop);

    phone.exec("UPDATE items SET title = 'Incline bench' WHERE id = 'i1'");
    desktop.exec("UPDATE items SET done = 1 WHERE id = 'i1'");
    push(phone, desktop);
    push(desktop, phone);
    expect(rows(phone, "SELECT title, done FROM items")).toEqual([{ title: "Incline bench", done: 1 }]);
    expect(rows(desktop, "SELECT title, done FROM items")).toEqual([{ title: "Incline bench", done: 1 }]);

    desktop.exec("UPDATE lists SET name = 'Older' WHERE id = 'l1'");
    phone.exec("UPDATE lists SET name = 'Newer' WHERE id = 'l1'");
    push(desktop, phone);
    push(phone, desktop);
    expect(rows(desktop, "SELECT name FROM lists")).toEqual(rows(phone, "SELECT name FROM lists"));
  });

  it("leaves local columns and local rows on their device", () => {
    const phone = open_device();
    const desktop = open_device();
    phone.exec(`INSERT INTO lists VALUES ('l1', 'Legs'); INSERT INTO items (id, list_id, title, seen_here) VALUES ('i1', 'l1', 'Squat', 7);
      INSERT INTO settings VALUES ('window_size', 'big'), ('units', 'kg')`);
    push(phone, desktop);

    expect(rows(desktop, "SELECT title, seen_here FROM items")).toEqual([{ title: "Squat", seen_here: null }]);
    expect(rows(desktop, "SELECT key FROM settings")).toEqual([{ key: "units" }]);
  });

  it("removes rows left pointing at a row another device deleted", () => {
    const phone = open_device();
    const desktop = open_device();
    phone.exec("INSERT INTO lists VALUES ('l1', 'Legs')");
    push(phone, desktop);

    desktop.exec("INSERT INTO items (id, list_id, title) VALUES ('i1', 'l1', 'Squat')");
    phone.exec("DELETE FROM lists WHERE id = 'l1'");
    push(phone, desktop);
    expect(rows(desktop, "SELECT * FROM items")).toEqual([]);
  });

  it("counts the rows some peer has not had, and none once every peer has them", () => {
    const phone = open_device();
    const desktop = open_device();
    const laptop = open_device();
    phone.exec("INSERT INTO lists VALUES ('l1', 'Legs'), ('l2', 'Arms')");
    expect(engine.count_unsent_rows(phone, [])).toBe(0);
    expect(engine.has_unsent_changes(phone, engine.read_state(desktop).site)).toBe(true);
    expect(engine.count_unsent_rows(phone, [engine.read_state(desktop).site, engine.read_state(laptop).site])).toBe(2);

    push(phone, desktop);
    expect(engine.count_unsent_rows(phone, [engine.read_state(desktop).site, engine.read_state(laptop).site])).toBe(2);
    push(phone, laptop);
    expect(engine.count_unsent_rows(phone, [engine.read_state(desktop).site, engine.read_state(laptop).site])).toBe(0);
  });

  it("passes on changes it took from one device to the next, but not back to the device that made them", () => {
    const phone = open_device();
    const desktop = open_device();
    const laptop = open_device();
    phone.exec("INSERT INTO lists VALUES ('l1', 'Legs')");
    push(phone, desktop);
    const phone_site = engine.read_state(phone).site;
    engine.write_peer(desktop, phone_site, { site: phone_site });

    expect(engine.has_unsent_changes(desktop, phone_site)).toBe(false);
    push(desktop, laptop);
    expect(rows(laptop, "SELECT id, name FROM lists")).toEqual([{ id: "l1", name: "Legs" }]);
  });

  it("makes another copy match this one after a restore, removing rows only the other had", () => {
    const phone = open_device();
    const desktop = open_device();
    phone.exec("INSERT INTO lists VALUES ('l1', 'Legs')");
    push(phone, desktop);
    desktop.exec("UPDATE lists SET name = 'Later' WHERE id = 'l1'; INSERT INTO lists VALUES ('l2', 'Arms')");
    push(desktop, phone);
    phone.exec("UPDATE lists SET name = 'Legs' WHERE id = 'l1'; DELETE FROM lists WHERE id = 'l2'");

    engine.forget_history(phone);
    const desktop_site = engine.read_state(desktop).site;
    expect(engine.needs_claim(phone, desktop_site)).toBe(true);
    engine.claim_everything(phone, engine.collect_snapshot(desktop).changes);
    engine.write_peer(phone, desktop_site, { claimed: engine.read_state(phone).claim_generation, sent_seq: 0 });
    push(phone, desktop);

    expect(engine.needs_claim(phone, desktop_site)).toBe(false);
    expect(rows(desktop, "SELECT id, name FROM lists ORDER BY id")).toEqual([{ id: "l1", name: "Legs" }]);
  });

  it("gives a database first opened by another device fresh ids and forgets its peers", () => {
    const phone = open_device();
    engine.claim_for_device(phone, "PHONE");
    engine.write_peer(phone, "DESKTOP", { sent_seq: 5 });
    const before = engine.read_state(phone);

    engine.claim_for_device(phone, "PHONE");
    expect(engine.read_state(phone).site).toBe(before.site);
    engine.claim_for_device(phone, "COPY");
    expect(engine.read_state(phone).site).not.toBe(before.site);
    expect(engine.read_peer(phone, "DESKTOP").sent_seq).toBe(0);
    engine.remove_peer(phone, "DESKTOP");
  });

  it("adds the peer columns to a database made before peers synced", () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`CREATE TABLE sync_state (id INTEGER PRIMARY KEY CHECK (id = 1), site TEXT NOT NULL, generation TEXT NOT NULL,
      server_generation TEXT NOT NULL DEFAULT '', last_seq INTEGER NOT NULL DEFAULT 0, pushed_seq INTEGER NOT NULL DEFAULT 0,
      pulled_seq INTEGER NOT NULL DEFAULT 0, is_applying INTEGER NOT NULL DEFAULT 0)`);
    migrate(database, ["CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL)", "CREATE TABLE items (id TEXT PRIMARY KEY)", "CREATE TABLE settings (key TEXT PRIMARY KEY)"]);
    engine.install(database);
    expect(engine.read_state(database)).toMatchObject({ device: "", claim_generation: "" });
  });

  it("does not stamp changes it applies from elsewhere as its own", () => {
    const phone = open_device();
    const desktop = open_device();
    phone.exec("INSERT INTO lists VALUES ('l1', 'Legs')");
    push(phone, desktop);
    expect(engine.count_unsent_rows(desktop, ["ANY"])).toBe(0);
  });
});

const map_engine = create_sync_engine({ tables: [{ name: "games", key_columns: ["id"], map_columns: ["other_ids"] }] });
const games_sql = `CREATE TABLE games (id TEXT PRIMARY KEY, title TEXT NOT NULL, other_ids TEXT NOT NULL DEFAULT '{}')`;

function open_map_device(): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  migrate(database, [games_sql]);
  map_engine.install(database);
  return database;
}

function push_map(from: SqlDatabase, to: SqlDatabase): number {
  return push(from, to, map_engine);
}

function other_ids(database: SqlDatabase): unknown {
  return JSON.parse((database.prepare("SELECT other_ids FROM games WHERE id = 'g1'").get() as { other_ids: string }).other_ids);
}

describe("sync engine map columns", () => {
  it("carries a new row with its keys", () => {
    const phone = open_map_device();
    const desktop = open_map_device();
    phone.exec(`INSERT INTO games VALUES ('g1', 'Ori', '{"shelfdb":"7"}')`);
    push_map(phone, desktop);
    expect(other_ids(desktop)).toEqual({ shelfdb: "7" });
  });

  it("keeps keys two devices added to the same value at once", () => {
    const phone = open_map_device();
    const desktop = open_map_device();
    phone.exec("INSERT INTO games (id, title) VALUES ('g1', 'Ori')");
    push_map(phone, desktop);

    phone.exec(`UPDATE games SET other_ids = '{"shelfdb":"7"}'`);
    desktop.exec(`UPDATE games SET other_ids = '{"gamedb":"x1"}'`);
    push_map(phone, desktop);
    push_map(desktop, phone);
    expect(other_ids(phone)).toEqual({ shelfdb: "7", gamedb: "x1" });
    expect(other_ids(desktop)).toEqual({ shelfdb: "7", gamedb: "x1" });
  });

  it("carries a removed key, and the later write of the same key", async () => {
    const phone = open_map_device();
    const desktop = open_map_device();
    phone.exec(`INSERT INTO games VALUES ('g1', 'Ori', '{"shelfdb":"7","gamedb":"x1"}')`);
    push_map(phone, desktop);

    desktop.exec(`UPDATE games SET other_ids = '{"shelfdb":"8","gamedb":"x1"}'`);
    await new Promise((resolve) => setTimeout(resolve, 5));
    phone.exec(`UPDATE games SET other_ids = '{"shelfdb":"9"}'`);
    push_map(phone, desktop);
    push_map(desktop, phone);
    expect(other_ids(desktop)).toEqual({ shelfdb: "9" });
    expect(other_ids(phone)).toEqual({ shelfdb: "9" });
  });

  it("removes a key only the other copy had when this copy claims it", () => {
    const phone = open_map_device();
    const desktop = open_map_device();
    phone.exec(`INSERT INTO games VALUES ('g1', 'Ori', '{"shelfdb":"7"}')`);
    push_map(phone, desktop);
    desktop.exec(`UPDATE games SET other_ids = '{"shelfdb":"7","gamedb":"x1"}'`);

    map_engine.claim_everything(phone, map_engine.collect_snapshot(desktop).changes);
    push_map(phone, desktop);
    expect(other_ids(desktop)).toEqual({ shelfdb: "7" });
  });

  it("gives each key of a column that became a map column the version the whole value had", () => {
    const whole_engine = create_sync_engine({ tables: [{ name: "games", key_columns: ["id"] }] });
    const phone = new DatabaseSync(":memory:");
    migrate(phone, [games_sql]);
    whole_engine.install(phone);
    phone.exec(`INSERT INTO games VALUES ('g1', 'Ori', '{"shelfdb":"7"}')`);

    map_engine.install(phone);
    const cells = phone.prepare("SELECT column_name FROM sync_cells WHERE column_name LIKE 'other_ids%'").all().map((row) => (row as { column_name: string }).column_name);
    expect(cells).toEqual(["other_ids:shelfdb"]);
    const desktop = open_map_device();
    push_map(phone, desktop);
    expect(other_ids(desktop)).toEqual({ shelfdb: "7" });
  });
});

describe("sync engine rows that never change", () => {
  const versions_engine = create_sync_engine({ tables: [{ name: "versions", key_columns: ["uid"], local_columns: ["id"], rows_never_change: true }] });
  const per_column_engine = create_sync_engine({ tables: [{ name: "versions", key_columns: ["uid"], local_columns: ["id"] }] });

  function open_versions(using = versions_engine): SqlDatabase {
    const database = new DatabaseSync(":memory:");
    database.exec("CREATE TABLE versions (id INTEGER PRIMARY KEY, uid TEXT NOT NULL UNIQUE, item_id TEXT NOT NULL, snapshot TEXT NOT NULL, extra TEXT NOT NULL DEFAULT '{}')");
    using.install(database);
    return database;
  }

  function cell_names(database: SqlDatabase): unknown[] {
    return rows(database, "SELECT row_key, column_name FROM sync_cells ORDER BY row_key, column_name");
  }

  it("keeps one version for each row and carries the whole row to another device", () => {
    const phone = open_versions();
    const desktop = open_versions();

    phone.exec(`INSERT INTO versions (uid, item_id, snapshot, extra) VALUES ('v1', 'i1', '{"title":"Bench"}', '{"tag":"push"}')`);
    expect(cell_names(phone)).toEqual([{ row_key: "v1", column_name: "_exists" }]);

    push(phone, desktop, versions_engine);
    expect(rows(desktop, "SELECT uid, item_id, snapshot, extra FROM versions")).toEqual([{ uid: "v1", item_id: "i1", snapshot: '{"title":"Bench"}', extra: '{"tag":"push"}' }]);
    expect(cell_names(desktop)).toEqual([{ row_key: "v1", column_name: "_exists" }]);
  });

  it("carries a removed row", () => {
    const phone = open_versions();
    const desktop = open_versions();
    phone.exec(`INSERT INTO versions (uid, item_id, snapshot) VALUES ('v1', 'i1', '{}')`);
    push(phone, desktop, versions_engine);

    phone.exec("DELETE FROM versions WHERE uid = 'v1'");
    push(phone, desktop, versions_engine);
    expect(rows(desktop, "SELECT * FROM versions")).toEqual([]);
  });

  it("ends alike when two devices each wrote the same row, taking the later one's values", () => {
    const phone = open_versions();
    const desktop = open_versions();
    phone.exec(`INSERT INTO versions (uid, item_id, snapshot) VALUES ('first_seen:i1', 'i1', '{"title":"Older"}')`);
    desktop.exec(`INSERT INTO versions (uid, item_id, snapshot) VALUES ('first_seen:i1', 'i1', '{"title":"Newer"}')`);
    desktop.exec("UPDATE sync_cells SET ts = ts + 1000");

    push(phone, desktop, versions_engine);
    push(desktop, phone, versions_engine);
    expect(rows(phone, "SELECT snapshot FROM versions")).toEqual([{ snapshot: '{"title":"Newer"}' }]);
    expect(rows(desktop, "SELECT snapshot FROM versions")).toEqual([{ snapshot: '{"title":"Newer"}' }]);
  });

  it("drops the per-column versions a table kept before, giving its row the newest of them", () => {
    const database = open_versions(per_column_engine);
    database.exec(`INSERT INTO versions (uid, item_id, snapshot) VALUES ('v1', 'i1', '{}')`);
    const newest = database.prepare("SELECT max(ts) AS ts, max(seq) AS seq FROM sync_cells").get() as { ts: number; seq: number };
    expect(cell_names(database).length).toBeGreaterThan(1);

    versions_engine.install(database);
    expect(rows(database, "SELECT row_key, column_name, ts, seq FROM sync_cells")).toEqual([{ row_key: "v1", column_name: "_exists", ts: newest.ts, seq: newest.seq }]);
  });

  it("still takes rows from a device that keeps a version for each column", () => {
    const old_device = open_versions(per_column_engine);
    const new_device = open_versions();
    old_device.exec(`INSERT INTO versions (uid, item_id, snapshot) VALUES ('v1', 'i1', '{"title":"Bench"}')`);

    push(old_device, new_device, versions_engine);
    expect(rows(new_device, "SELECT uid, snapshot FROM versions")).toEqual([{ uid: "v1", snapshot: '{"title":"Bench"}' }]);
    expect(cell_names(new_device)).toEqual([{ row_key: "v1", column_name: "_exists" }]);
  });

  it("sends the whole row in a snapshot and keeps only existence versions when claiming", () => {
    const phone = open_versions();
    const desktop = open_versions();
    phone.exec(`INSERT INTO versions (uid, item_id, snapshot) VALUES ('v1', 'i1', '{}')`);

    const snapshot = versions_engine.collect_snapshot(phone);
    expect(snapshot.changes.map((change) => change.column).sort()).toEqual(["_exists", "extra", "item_id", "snapshot", "uid"]);

    versions_engine.claim_everything(desktop, snapshot.changes);
    expect(cell_names(desktop)).toEqual([{ row_key: "v1", column_name: "_exists" }]);
  });
});

describe("sync engine changed tables", () => {
  it("names the synced tables written after the cursor, and always the tables with rows kept on one device", () => {
    const database = open_device();
    const { last_seq } = engine.read_state(database);

    database.exec("INSERT INTO lists VALUES ('l1', 'Push day')");
    const changed = engine.changed_tables_since(database, last_seq);
    expect([...changed.tables].sort()).toEqual(["lists", "settings"]);
    expect(changed.up_to_seq).toBe(engine.read_state(database).last_seq);

    expect(engine.changed_tables_since(database, changed.up_to_seq).tables).toEqual(["settings"]);
  });
});

describe("sync engine tables WITHOUT ROWID", () => {
  function open_bare(): SqlDatabase {
    const database = new DatabaseSync(":memory:");
    database.exec("PRAGMA foreign_keys = ON");
    migrate(database, [
      `CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT NOT NULL) WITHOUT ROWID;
       CREATE TABLE items (id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, seen_here INTEGER) WITHOUT ROWID;
       CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`,
    ]);
    engine.install(database);
    return database;
  }

  it("carries edits and deletes, and removes rows left pointing at a deleted row", () => {
    const phone = open_bare();
    const desktop = open_bare();
    phone.exec("INSERT INTO lists VALUES ('l1', 'Push day'); INSERT INTO items (id, list_id, title) VALUES ('i1', 'l1', 'Bench')");
    push(phone, desktop);
    phone.exec("UPDATE items SET done = 1 WHERE id = 'i1'");
    push(phone, desktop);
    expect(rows(desktop, "SELECT id, done FROM items")).toEqual([{ id: "i1", done: 1 }]);

    desktop.exec("INSERT INTO items (id, list_id, title) VALUES ('i2', 'l1', 'Squat')");
    phone.exec("DELETE FROM lists WHERE id = 'l1'");
    push(phone, desktop);
    push(desktop, phone);
    expect(rows(desktop, "SELECT * FROM items")).toEqual([]);
    expect(rows(phone, "SELECT * FROM items")).toEqual([]);
  });
});

describe("a resend owed to a peer", () => {
  it("answers a peer that calls from the start, again while its cursor is of the old generation, and from its cursor once it holds the new one", () => {
    const database = open_device();
    database.exec("INSERT INTO lists VALUES ('l1', 'Groceries')");
    const { generation } = engine.read_state(database);
    engine.write_peer(database, "phone", { sent_seq: 5 });
    expect(database.prepare("SELECT sent_unknown FROM sync_peers WHERE device = 'phone'").get()).toEqual({ sent_unknown: 0 });
    expect(engine.answer_cursor(database, "phone", { generation, seq: 3 })).toEqual({ generation, since: 3 });

    mark_peer_for_resend(database, "phone");
    expect(engine.read_peer(database, "phone").sent_seq).toBe(0);
    expect(engine.cursor_is_current(database, "phone", { generation, seq: 99 })).toBe(false);
    const resend = engine.answer_cursor(database, "phone", { generation, seq: 3 });
    expect(resend.since).toBe(0);
    expect(resend.generation).not.toBe(generation);
    // The answer was lost: the peer asks again with its old cursor and is answered from the start once more.
    expect(engine.answer_cursor(database, "phone", { generation, seq: 3 })).toEqual({ generation: resend.generation, since: 0 });
    expect(engine.answer_cursor(database, "phone", { generation: resend.generation, seq: 2 })).toEqual({ generation: resend.generation, since: 2 });
    expect(engine.cursor_is_current(database, "phone", { generation: resend.generation, seq: engine.read_state(database).last_seq })).toBe(true);

    // A restore answers every peer under its new generation.
    engine.forget_history(database);
    expect(engine.answer_cursor(database, "phone", { generation: resend.generation, seq: 2 })).toEqual({ generation: engine.read_state(database).generation, since: 0 });
    // And no record of what a peer was sent is trusted after it, so a withdraw check looks at every row.
    expect(database.prepare("SELECT sent_unknown FROM sync_peers WHERE device = 'phone'").get()).toEqual({ sent_unknown: 1 });
  });
});
