// Keeps an app's SQLite tables alike on every device. Every value sync tracks is a cell, one column of one row, holding the
// time it was last written and the device that wrote it; the newest write of each cell wins on every device, and a row's
// presence is a cell of its own. A map column, a JSON object, keeps a cell for each of its keys instead, so two devices
// writing different keys of it keep both. Triggers stamp the app's own writes, whatever code makes them, so the app's store code
// needs no changes to sync.
// ── Schema ───────────────────────────────────────────────────────────────────
const exists_column = "_exists";
const now_ms = `CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)`;
const trigger_events = ["insert", "update", "delete"];
// Joins a map column's name to one of its keys to name that key's cell.
const map_separator = ":";
// A map column's value as an object; anything that is not one is empty.
function object_of(value) {
    try {
        const parsed = typeof value === "string" ? JSON.parse(value) : value;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? { ...parsed } : {};
    }
    catch {
        return {};
    }
}
// Safe to run on every start; a new database gets fresh site and generation ids.
export const sync_schema_sql = `
  CREATE TABLE IF NOT EXISTS sync_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    site TEXT NOT NULL,
    generation TEXT NOT NULL,
    device TEXT NOT NULL DEFAULT '',
    claim_generation TEXT NOT NULL DEFAULT '',
    last_seq INTEGER NOT NULL DEFAULT 0,
    is_applying INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO sync_state (id, site, generation) VALUES (1, lower(hex(randomblob(16))), lower(hex(randomblob(16))));
  CREATE TABLE IF NOT EXISTS sync_cells (
    table_name TEXT NOT NULL,
    row_key TEXT NOT NULL,
    column_name TEXT NOT NULL,
    ts INTEGER NOT NULL,
    site TEXT NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY (table_name, row_key, column_name)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS sync_cells_by_seq ON sync_cells (seq);
  CREATE TABLE IF NOT EXISTS sync_peers (
    device TEXT PRIMARY KEY,
    site TEXT NOT NULL DEFAULT '',
    generation TEXT NOT NULL DEFAULT '',
    received_seq INTEGER NOT NULL DEFAULT 0,
    sent_seq INTEGER NOT NULL DEFAULT 0,
    claimed TEXT NOT NULL DEFAULT ''
  ) WITHOUT ROWID;`;
// Columns a database made before peers synced lacks.
const added_state_columns = {
    device: "TEXT NOT NULL DEFAULT ''",
    claim_generation: "TEXT NOT NULL DEFAULT ''",
};
function add_missing_state_columns(database) {
    const present = database.prepare("PRAGMA table_info(sync_state)").all().map((column) => column.name);
    for (const [column, type] of Object.entries(added_state_columns)) {
        if (!present.includes(column))
            database.exec(`ALTER TABLE sync_state ADD COLUMN ${column} ${type}`);
    }
}
// ── Engine ───────────────────────────────────────────────────────────────────
export function create_sync_engine(options) {
    const tables = options.tables.map((table) => ({
        ...table,
        local_columns: table.local_columns ?? [],
        local_keys: table.local_keys ?? [],
        map_columns: table.map_columns ?? [],
        rows_never_change: table.rows_never_change ?? false,
    }));
    const tables_by_name = new Map(tables.map((table) => [table.name, table]));
    // The map column and key a cell names, or null for a cell of a whole value.
    function split_map_cell(table, cell_name) {
        const at = cell_name.indexOf(map_separator);
        if (at < 0 || !table.map_columns.includes(cell_name.slice(0, at)))
            return null;
        return { column: cell_name.slice(0, at), key: cell_name.slice(at + map_separator.length) };
    }
    function key_sql(table, alias) {
        return table.key_columns.map((column) => `${alias}."${column}"`).join(` || '/' || `);
    }
    // The condition a row must meet to sync, written against the given row alias.
    function filter_sql(table, alias) {
        if (table.local_keys.length === 0)
            return "1";
        return `${key_sql(table, alias)} NOT IN (${table.local_keys.map((key) => `'${key.replaceAll("'", "''")}'`).join(", ")})`;
    }
    function column_names(database, table) {
        return database.prepare(`PRAGMA table_info("${table.name}")`).all().map((column) => column.name);
    }
    // The columns that keep a version of their own; a row that never changes keeps only the one saying it exists.
    function stamped_columns(database, table) {
        return table.rows_never_change ? [] : synced_columns(database, table);
    }
    // The columns that sync as one value each.
    function synced_columns(database, table) {
        return column_names(database, table).filter((name) => !table.local_columns.includes(name) && !table.map_columns.includes(name));
    }
    // The map columns the table has, each of whose keys syncs as a value of its own.
    function synced_map_columns(database, table) {
        const names = column_names(database, table);
        return table.map_columns.filter((name) => names.includes(name) && !table.local_columns.includes(name));
    }
    // ── Triggers ─────────────────────────────────────────────────────────────
    function trigger_name(table, event) {
        return `sync_${table.name}_${event}`;
    }
    // A local write is stamped with the current time, or just after the cell's last version when this clock is behind it.
    function stamp_cell_sql(table, row_key, column, condition = "1") {
        const cell = `table_name = '${table.name}' AND row_key = ${row_key} AND column_name = '${column}'`;
        return `UPDATE sync_state SET last_seq = last_seq + 1 WHERE ${condition};
      INSERT INTO sync_cells (table_name, row_key, column_name, ts, site, seq)
        SELECT '${table.name}', ${row_key}, '${column}',
          max(${now_ms}, coalesce((SELECT ts + 1 FROM sync_cells WHERE ${cell}), 0)),
          (SELECT site FROM sync_state), (SELECT last_seq FROM sync_state)
        WHERE ${condition}
      ON CONFLICT (table_name, row_key, column_name) DO UPDATE SET ts = excluded.ts, site = excluded.site, seq = excluded.seq;`;
    }
    // A map column's value as an object SQLite can walk; anything else counts as empty.
    function object_sql(value) {
        return `(CASE WHEN json_valid(${value}) THEN (CASE WHEN json_type(${value}) = 'object' THEN ${value} ELSE '{}' END) ELSE '{}' END)`;
    }
    // Stamps a cell for each key the select names, in a column called key, as stamp_cell_sql does for one.
    function stamp_map_sql(table, row_key, column, keys_select) {
        const cell_name = `'${column}' || '${map_separator}' || changed.key`;
        return `UPDATE sync_state SET last_seq = last_seq + 1 WHERE EXISTS (${keys_select});
      INSERT INTO sync_cells (table_name, row_key, column_name, ts, site, seq)
        SELECT '${table.name}', ${row_key}, ${cell_name},
          max(${now_ms}, coalesce((SELECT ts + 1 FROM sync_cells WHERE table_name = '${table.name}' AND row_key = ${row_key} AND column_name = ${cell_name}), 0)),
          (SELECT site FROM sync_state), (SELECT last_seq FROM sync_state)
        FROM (${keys_select}) AS changed WHERE 1
      ON CONFLICT (table_name, row_key, column_name) DO UPDATE SET ts = excluded.ts, site = excluded.site, seq = excluded.seq;`;
    }
    // The keys of a map column an update added, changed or removed.
    function changed_keys_sql(column) {
        const old_object = object_sql(`OLD."${column}"`);
        const new_object = object_sql(`NEW."${column}"`);
        return `SELECT now.key AS key FROM json_each(${new_object}) AS now
        WHERE now.value IS NOT (SELECT was.value FROM json_each(${old_object}) AS was WHERE was.key = now.key)
      UNION SELECT was.key AS key FROM json_each(${old_object}) AS was
        WHERE NOT EXISTS (SELECT 1 FROM json_each(${new_object}) AS now WHERE now.key = was.key)`;
    }
    function drop_triggers(database) {
        for (const table of tables)
            for (const event of trigger_events)
                database.exec(`DROP TRIGGER IF EXISTS ${trigger_name(table, event)}`);
    }
    // Run after every schema change, since the triggers name each column.
    function install(database) {
        database.exec(sync_schema_sql);
        add_missing_state_columns(database);
        drop_triggers(database);
        const is_local = "(SELECT is_applying FROM sync_state) = 0";
        for (const table of tables) {
            const columns = stamped_columns(database, table);
            const map_columns = table.rows_never_change ? [] : synced_map_columns(database, table);
            const new_key = key_sql(table, "NEW");
            const old_key = key_sql(table, "OLD");
            database.exec(`CREATE TRIGGER ${trigger_name(table, "insert")} AFTER INSERT ON "${table.name}"
        WHEN ${is_local} AND ${filter_sql(table, "NEW")}
        BEGIN ${[
                ...[exists_column, ...columns].map((column) => stamp_cell_sql(table, new_key, column)),
                ...map_columns.map((column) => stamp_map_sql(table, new_key, column, `SELECT key FROM json_each(${object_sql(`NEW."${column}"`)})`)),
            ].join("\n")} END`);
            const update_steps = [
                ...columns.map((column) => stamp_cell_sql(table, new_key, column, `OLD."${column}" IS NOT NEW."${column}"`)),
                ...map_columns.map((column) => stamp_map_sql(table, new_key, column, changed_keys_sql(column))),
            ];
            if (update_steps.length > 0)
                database.exec(`CREATE TRIGGER ${trigger_name(table, "update")} AFTER UPDATE ON "${table.name}"
        WHEN ${is_local} AND ${filter_sql(table, "NEW")}
        BEGIN ${update_steps.join("\n")} END`);
            database.exec(`CREATE TRIGGER ${trigger_name(table, "delete")} AFTER DELETE ON "${table.name}"
        WHEN ${is_local} AND ${filter_sql(table, "OLD")}
        BEGIN ${stamp_cell_sql(table, old_key, exists_column)} END`);
        }
        backfill_cells(database);
        compact_unchanging_rows(database);
    }
    // A row that never changes needs only its existence cell, which takes the newest version any of its cells had.
    function compact_unchanging_rows(database) {
        for (const table of tables.filter((each) => each.rows_never_change)) {
            const has_extra = database.prepare("SELECT 1 FROM sync_cells WHERE table_name = ? AND column_name != ? LIMIT 1").get(table.name, exists_column);
            if (!has_extra)
                continue;
            database
                .prepare(`UPDATE sync_cells AS row_cell SET
             ts = (SELECT max(ts) FROM sync_cells AS cell WHERE cell.table_name = row_cell.table_name AND cell.row_key = row_cell.row_key),
             seq = (SELECT max(seq) FROM sync_cells AS cell WHERE cell.table_name = row_cell.table_name AND cell.row_key = row_cell.row_key)
           WHERE table_name = ? AND column_name = ?`)
                .run(table.name, exists_column);
            database.prepare("DELETE FROM sync_cells WHERE table_name = ? AND column_name != ?").run(table.name, exists_column);
        }
    }
    // Rows written before sync existed, and columns added since, get a version older than any real write.
    function backfill_cells(database) {
        for (const table of tables) {
            for (const column of [exists_column, ...stamped_columns(database, table)]) {
                database
                    .prepare(`INSERT OR IGNORE INTO sync_cells (table_name, row_key, column_name, ts, site, seq)
             SELECT '${table.name}', ${key_sql(table, "row")}, '${column}', 0, '', 0 FROM "${table.name}" AS row WHERE ${filter_sql(table, "row")}`)
                    .run();
            }
            // A column that has just become a map column gives each of its keys the version the whole value had.
            for (const column of table.rows_never_change ? [] : synced_map_columns(database, table)) {
                const row_key = key_sql(table, "row");
                database
                    .prepare(`INSERT OR IGNORE INTO sync_cells (table_name, row_key, column_name, ts, site, seq)
             SELECT '${table.name}', ${row_key}, '${column}${map_separator}' || entry.key, coalesce(whole.ts, 0), coalesce(whole.site, ''), coalesce(whole.seq, 0)
             FROM "${table.name}" AS row
               JOIN json_each(${object_sql(`row."${column}"`)}) AS entry
               LEFT JOIN sync_cells AS whole ON whole.table_name = '${table.name}' AND whole.row_key = ${row_key} AND whole.column_name = '${column}'
             WHERE ${filter_sql(table, "row")}`)
                    .run();
                database.prepare("DELETE FROM sync_cells WHERE table_name = ? AND column_name = ?").run(table.name, column);
            }
        }
    }
    // Rows a table held before it synced are sent as this device's own changes, so the other devices get them too.
    function stamp_existing_rows(database, table_name) {
        database.exec("UPDATE sync_state SET last_seq = last_seq + 1");
        database
            .prepare(`UPDATE sync_cells SET ts = ${now_ms}, site = (SELECT site FROM sync_state), seq = (SELECT last_seq FROM sync_state) WHERE table_name = ? AND site = ''`)
            .run(table_name);
    }
    // ── State ────────────────────────────────────────────────────────────
    function read_state(database) {
        return database.prepare("SELECT site, generation, device, claim_generation, last_seq FROM sync_state").get();
    }
    function write_state(database, changes) {
        for (const [column, value] of Object.entries(changes))
            database.prepare(`UPDATE sync_state SET "${column}" = ?`).run(value);
    }
    // A database first opened by another device, such as a copied file, takes fresh ids and forgets that device's peers.
    function claim_for_device(database, device) {
        if (read_state(database).device === device)
            return;
        write_state(database, { device, site: crypto.randomUUID(), generation: crypto.randomUUID() });
        database.exec("DELETE FROM sync_peers");
    }
    // A restore is a write made now: it starts a new generation, and each peer is made to match the restored data once.
    function forget_history(database) {
        const generation = crypto.randomUUID();
        write_state(database, { generation, claim_generation: generation });
    }
    // Whether the peer still has to be made to match a restore.
    function needs_claim(database, device) {
        const { claim_generation } = read_state(database);
        return claim_generation !== "" && read_peer(database, device).claimed !== claim_generation;
    }
    // ── Peers ────────────────────────────────────────────────────────────────
    function read_peer(database, device) {
        const row = database.prepare("SELECT device, site, generation, received_seq, sent_seq, claimed FROM sync_peers WHERE device = ?").get(device);
        return row ?? { device, site: "", generation: "", received_seq: 0, sent_seq: 0, claimed: "" };
    }
    function write_peer(database, device, changes) {
        const row = { ...read_peer(database, device), ...changes };
        database
            .prepare(`INSERT INTO sync_peers (device, site, generation, received_seq, sent_seq, claimed) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (device) DO UPDATE SET site = excluded.site, generation = excluded.generation, received_seq = excluded.received_seq,
           sent_seq = excluded.sent_seq, claimed = excluded.claimed`)
            .run(device, row.site, row.generation, row.received_seq, row.sent_seq, row.claimed);
    }
    function remove_peer(database, device) {
        database.prepare("DELETE FROM sync_peers WHERE device = ?").run(device);
    }
    // Whether this copy holds changes the peer has not had, leaving out the ones it made itself.
    function has_unsent_changes(database, device) {
        const peer = read_peer(database, device);
        return database.prepare("SELECT 1 FROM sync_cells WHERE seq > ? AND site != ? LIMIT 1").get(peer.sent_seq, peer.site) !== undefined;
    }
    // How many rows this device changed that at least one of the peers has not had yet.
    function count_unsent_rows(database, devices) {
        if (devices.length === 0)
            return 0;
        const sent_seq = Math.min(...devices.map((device) => read_peer(database, device).sent_seq));
        const { site } = read_state(database);
        const row = database.prepare("SELECT count(DISTINCT table_name || char(0) || row_key) AS count FROM sync_cells WHERE seq > ? AND site = ?").get(sent_seq, site);
        return row.count;
    }
    // ── Reading changes ──────────────────────────────────────────────────────
    // The synced tables with a change after the cursor, and how far that reaches; tables with rows kept on one device always count, as those rows' writes leave no version.
    function changed_tables_since(database, cursor) {
        const { last_seq } = read_state(database);
        const stamped = database.prepare("SELECT DISTINCT table_name FROM sync_cells WHERE seq > ? AND seq <= ?").all(cursor, last_seq).map((row) => row.table_name);
        const unstamped = tables.filter((table) => table.local_keys.length > 0).map((table) => table.name);
        return { tables: [...new Set([...stamped, ...unstamped])], up_to_seq: last_seq };
    }
    function read_row(database, table, row_key) {
        return database.prepare(`SELECT * FROM "${table.name}" AS row WHERE ${key_sql(table, "row")} = ? AND ${filter_sql(table, "row")}`).get(row_key);
    }
    // Values are read as they are now; a row since removed sends only that it is gone.
    function cells_to_changes(database, cells) {
        const rows = new Map();
        const changes = [];
        for (const cell of cells) {
            const table = tables_by_name.get(cell.table_name);
            if (!table)
                continue;
            const row_id = `${cell.table_name}\u0000${cell.row_key}`;
            if (!rows.has(row_id))
                rows.set(row_id, read_row(database, table, cell.row_key));
            const row = rows.get(row_id);
            const base = { table: cell.table_name, key: cell.row_key, column: cell.column_name, ts: cell.ts, site: cell.site };
            const map_cell = split_map_cell(table, cell.column_name);
            if (cell.column_name === exists_column) {
                changes.push({ ...base, value: row ? 1 : 0 });
                // A row that never changes sends all its values under the version of its existence.
                if (row && table.rows_never_change) {
                    for (const column of Object.keys(row).filter((name) => !table.local_columns.includes(name)))
                        changes.push({ ...base, column, value: row[column] });
                }
            }
            else if (map_cell) {
                if (row && map_cell.column in row)
                    changes.push({ ...base, value: object_of(row[map_cell.column])[map_cell.key] ?? null });
            }
            else if (row && cell.column_name in row)
                changes.push({ ...base, value: row[cell.column_name] });
        }
        return changes;
    }
    // Every change after the cursor that another device should hear about, leaving out the ones it made itself.
    function collect_changes_since(database, cursor, except_site) {
        const { last_seq } = read_state(database);
        const cells = database
            .prepare("SELECT table_name, row_key, column_name, ts, site FROM sync_cells WHERE seq > ? AND seq <= ? AND site != ? ORDER BY seq")
            .all(cursor, last_seq, except_site);
        return { changes: cells_to_changes(database, cells), up_to_seq: last_seq };
    }
    // Every row there is now, with its versions, enough to rebuild the data elsewhere.
    function collect_snapshot(database) {
        const { last_seq } = read_state(database);
        const changes = [];
        for (const table of tables) {
            const cells = database
                .prepare(`SELECT table_name, row_key, column_name, ts, site FROM sync_cells
           WHERE table_name = ? AND row_key IN (SELECT ${key_sql(table, "row")} FROM "${table.name}" AS row WHERE ${filter_sql(table, "row")})`)
                .all(table.name);
            changes.push(...cells_to_changes(database, cells));
        }
        return { changes, up_to_seq: last_seq };
    }
    // ── Applying changes ─────────────────────────────────────────────────────
    function is_newer(change, current) {
        return !current || change.ts > current.ts || (change.ts === current.ts && change.site > current.site);
    }
    function record_cell(database, change) {
        database.exec("UPDATE sync_state SET last_seq = last_seq + 1");
        database
            .prepare(`INSERT INTO sync_cells (table_name, row_key, column_name, ts, site, seq) VALUES (?, ?, ?, ?, ?, (SELECT last_seq FROM sync_state))
         ON CONFLICT (table_name, row_key, column_name) DO UPDATE SET ts = excluded.ts, site = excluded.site, seq = excluded.seq`)
            .run(change.table, change.key, change.column, change.ts, change.site);
    }
    // Changes from another device for one row: whether it should exist, then each value newer than this device's.
    function apply_row_changes(database, table, known, row_key, changes) {
        const { columns: known_columns, map_columns: known_map_columns } = known;
        const current_cells = new Map(database.prepare("SELECT column_name, ts, site FROM sync_cells WHERE table_name = ? AND row_key = ?").all(table.name, row_key).map((cell) => [cell.column_name, cell]));
        const where_row = `${key_sql(table, "row")} = ? AND ${filter_sql(table, "row")}`;
        let exists = database.prepare(`SELECT 1 FROM "${table.name}" AS row WHERE ${where_row}`).get(row_key) !== undefined;
        let applied = 0;
        const exists_change = changes.find((change) => change.column === exists_column);
        if (exists_change && is_newer(exists_change, current_cells.get(exists_column))) {
            record_cell(database, exists_change);
            applied += 1;
            if (exists_change.value === 1 && !exists) {
                const values = [
                    ...changes.filter((change) => change.column !== exists_column && known_columns.includes(change.column)).map((change) => [change.column, change.value]),
                    ...known_map_columns.map((column) => [column, table.rows_never_change ? (changes.find((change) => change.column === column)?.value ?? "{}") : "{}"]),
                ];
                database
                    .prepare(`INSERT INTO "${table.name}" (${values.map(([column]) => `"${column}"`).join(", ")}) VALUES (${values.map(() => "?").join(", ")})`)
                    .run(...values.map(([, value]) => value));
                exists = true;
            }
            // A newer version of a row that never changes replaces its values, so devices that each wrote it end alike.
            else if (exists_change.value === 1 && table.rows_never_change) {
                const values = changes.filter((change) => change.column !== exists_column && known_columns.includes(change.column));
                for (const change of values) {
                    database
                        .prepare(`UPDATE "${table.name}" SET "${change.column}" = ? WHERE rowid IN (SELECT rowid FROM "${table.name}" AS row WHERE ${where_row})`)
                        .run(change.value, row_key);
                }
            }
            if (exists_change.value === 0 && exists) {
                database.prepare(`DELETE FROM "${table.name}" WHERE rowid IN (SELECT rowid FROM "${table.name}" AS row WHERE ${where_row})`).run(row_key);
                exists = false;
            }
        }
        // A row that never changes took its values with its existence above.
        if (table.rows_never_change)
            return applied;
        for (const change of changes) {
            const map_cell = split_map_cell(table, change.column);
            const is_known = map_cell ? known_map_columns.includes(map_cell.column) : known_columns.includes(change.column);
            if (change.column === exists_column || !is_known || !is_newer(change, current_cells.get(change.column)))
                continue;
            record_cell(database, change);
            applied += 1;
            if (exists && map_cell) {
                const select = `SELECT "${map_cell.column}" AS value FROM "${table.name}" AS row WHERE ${where_row}`;
                const object = object_of(database.prepare(select).get(row_key).value);
                if (change.value === null || change.value === undefined)
                    delete object[map_cell.key];
                else
                    object[map_cell.key] = change.value;
                database
                    .prepare(`UPDATE "${table.name}" SET "${map_cell.column}" = ? WHERE rowid IN (SELECT rowid FROM "${table.name}" AS row WHERE ${where_row})`)
                    .run(JSON.stringify(object), row_key);
            }
            else if (exists) {
                database
                    .prepare(`UPDATE "${table.name}" SET "${change.column}" = ? WHERE rowid IN (SELECT rowid FROM "${table.name}" AS row WHERE ${where_row})`)
                    .run(change.value, row_key);
            }
        }
        return applied;
    }
    // Rows left pointing at something another device removed go too; every device removes the same ones.
    function remove_orphans(database) {
        for (;;) {
            const orphans = database.prepare("PRAGMA foreign_key_check").all();
            if (orphans.length === 0)
                return;
            for (const orphan of orphans)
                database.prepare(`DELETE FROM "${orphan.table}" WHERE rowid = ?`).run(orphan.rowid);
        }
    }
    function in_sync_transaction(database, work) {
        database.exec("BEGIN");
        try {
            database.exec("UPDATE sync_state SET is_applying = 1");
            database.exec("PRAGMA defer_foreign_keys = ON");
            const result = work();
            remove_orphans(database);
            options.after_apply?.(database);
            database.exec("UPDATE sync_state SET is_applying = 0");
            database.exec("COMMIT");
            return result;
        }
        catch (error) {
            database.exec("ROLLBACK");
            throw error;
        }
    }
    function apply_each_row(database, changes) {
        const rows = new Map();
        for (const change of changes) {
            const table = tables_by_name.get(change.table);
            if (!table || table.local_keys.includes(change.key))
                continue;
            const row_id = `${change.table}\u0000${change.key}`;
            const row = rows.get(row_id) ?? { table, key: change.key, changes: [] };
            row.changes.push(change);
            rows.set(row_id, row);
        }
        const ordered_rows = [...rows.values()].sort((first, second) => tables.indexOf(first.table) - tables.indexOf(second.table));
        const known_columns = new Map(tables.map((table) => [table, { columns: synced_columns(database, table), map_columns: synced_map_columns(database, table) }]));
        let applied = 0;
        for (const row of ordered_rows)
            applied += apply_row_changes(database, row.table, known_columns.get(row.table), row.key, row.changes);
        return applied;
    }
    // Applies changes from another device as one transaction, and returns how many were newer than what this device had.
    function apply_changes(database, changes) {
        return in_sync_transaction(database, () => apply_each_row(database, changes));
    }
    // Makes this copy win over a peer's, as after a restore: every value here is stamped newer than any either copy holds, and each row or
    // map key only the other copy has is stamped as removed, so sending this copy's changes makes the other match it.
    function claim_everything(database, theirs) {
        database.exec("BEGIN");
        try {
            const add_cell = database.prepare("INSERT OR IGNORE INTO sync_cells (table_name, row_key, column_name, ts, site, seq) VALUES (?, ?, ?, ?, '', 0)");
            for (const change of theirs) {
                const table = tables_by_name.get(change.table);
                const is_unstamped = table?.rows_never_change && change.column !== exists_column;
                if (table && !table.local_keys.includes(change.key) && !is_unstamped)
                    add_cell.run(change.table, change.key, change.column, change.ts);
            }
            const newest_here = database.prepare("SELECT coalesce(max(ts), 0) AS ts FROM sync_cells").get().ts;
            const newest = Math.max(Date.now(), newest_here + 1, ...theirs.map((change) => change.ts + 1));
            database.exec("UPDATE sync_state SET last_seq = last_seq + 1");
            database.prepare("UPDATE sync_cells SET ts = ?, site = (SELECT site FROM sync_state), seq = (SELECT last_seq FROM sync_state)").run(newest);
            database.exec("COMMIT");
        }
        catch (error) {
            database.exec("ROLLBACK");
            throw error;
        }
    }
    return {
        install,
        drop_triggers,
        stamp_existing_rows,
        read_state,
        write_state,
        claim_for_device,
        forget_history,
        needs_claim,
        read_peer,
        write_peer,
        remove_peer,
        has_unsent_changes,
        count_unsent_rows,
        collect_changes_since,
        changed_tables_since,
        collect_snapshot,
        apply_changes,
        claim_everything,
    };
}
