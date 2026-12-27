// Keeps an app's SQLite tables alike on every device. Every value sync tracks is a cell, one column of one row, holding the
// time it was last written and the device that wrote it; the newest write of each cell wins on every device, and a row's
// presence is a cell of its own. A map column, a JSON object, keeps a cell for each of its keys instead, so two devices
// writing different keys of it keep both. Triggers stamp the app's own writes, whatever code makes them, so the app's store code
// needs no changes to sync.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { PermissionScopes } from "./permissions.ts";
import type { SqlDatabase, SqlValue } from "./sql.ts";
import type { SyncChange, WithdrawnRow } from "./sync_protocol.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface SyncedTable {
  name: string;
  // The columns whose values, joined with '/', name a row the same way on every device.
  key_columns: string[];
  // Columns kept only on this device, such as a local row number.
  local_columns?: string[];
  // Rows kept only on this device, by key, such as a setting for this device alone.
  local_keys?: readonly string[];
  // JSON object columns whose keys sync one by one, so two devices adding different keys keep both; a removed key is null.
  map_columns?: string[];
  // Rows written once and never changed, such as an item's saved versions, keep one version for the whole row instead of one per column.
  rows_never_change?: boolean;
  // What a peer needs to be sent the rows: View in this domain (data unless named) and scope (the ordinary part unless named).
  access?: { domain?: AccessDomain; scope?: string };
  // A column whose value, as a string, picks the row's scope from the map; any other value leaves the table's own scope.
  row_scope?: { column: string; scopes: Readonly<Record<string, string>> };
  // The column holding the id of the device a row is about: for that device the row is also in its domain's scope own.
  device_column?: string;
  // Rows only the device its device column names may write: a change from any other peer is refused, whatever it holds.
  device_writes_only?: boolean;
  // A versions table: each row takes its item's access, read from the snapshot JSON column, else from the item's row.
  access_of_item?: { table: string; item_column: string; snapshot_column: string };
  // Columns holding a secret, by the Secrets scope each is in: never sent as a cell, only sealed to a peer allowed it.
  secret_columns?: Readonly<Record<string, string>>;
  // Rows each a secret whole, by key and Secrets scope, such as a setting holding another service's key.
  secret_keys?: Readonly<Record<string, string>>;
}

// The domains a synced row can need View in.
export type AccessDomain = "data" | "commands" | "devices";

// The row a sending check is asked about, for a check that reads its values, such as which devices a request is between.
export interface SentRow {
  table: string;
  key: string;
  values: Record<string, unknown> | undefined;
}

// Whether the peer being sent to may see rows of a domain and scope (the ordinary part when undefined), about the device a row's device column names.
export type MaySee = (domain: AccessDomain, scope: string | undefined, about?: string, row?: SentRow) => boolean;

// Whether the peer changes came from may write a row of a table, by its key, domain, scope and the device it is about.
export type MayWrite = (row: { table: string; key: string; domain: AccessDomain; scope: string | undefined; about?: string }) => boolean;

// Who sent changes and what it may write here; changes to a row it may not write are refused whole and recorded.
export interface ApplyCheck {
  sender: string;
  may_write: MayWrite;
}

// A check on the values a row of some tables would hold once taken, made whoever sent it, Full access included, such as a seal that must open.
export interface RowVet {
  tables: ReadonlySet<string>;
  takes: (row: { table: string; key: string; values: Record<string, unknown> }) => boolean;
}

// Whether a peer may have or set a secret of a Secrets scope, about the device its row's device column names, which is also in own for that device.
export type SecretGrant = (scope: string, about?: string) => boolean;

// The changes refused from other devices: how many in all, and the newest few.
export interface Refusals {
  count: number;
  latest: { at: string; sender: string; table: string; key: string }[];
}

// After a peer's access changed: everything goes both ways again, from the start of this device's and of the peer's.
export function mark_peer_for_resend(database: SqlDatabase, device: string): void {
  try {
    database.prepare("UPDATE sync_peers SET sent_seq = 0, received_seq = 0, resend = 1, withdraw_due = 1 WHERE device = ?").run(device);
  } catch {
    // A database without sync tables has nothing to send again.
  }
}

export interface SyncEngineOptions {
  // Parents before children, so a batch adds a row before the rows that point at it.
  tables: SyncedTable[];
  // Runs inside the transaction that applied changes from elsewhere, before it commits.
  after_apply?: (database: SqlDatabase) => void;
  // The app's permission scopes, for the sync peer's check of what a peer may be sent.
  permission_scopes?: PermissionScopes;
}

export interface SyncStateRow {
  // The id stamped on every change this copy makes.
  site: string;
  // The id of this copy's change counter; a restore or a replace starts a new one, so peers read it again from the start.
  generation: string;
  // The device whose copy this is, so a database copied to another device takes ids of its own there.
  device: string;
  // The generation a restore started, whose data wins over every peer's; empty when there was none.
  claim_generation: string;
  last_seq: number;
}

// What this copy knows of one paired device's copy.
export interface SyncPeerRow {
  device: string;
  // The id the peer stamps its own changes with, so they are not sent back to it.
  site: string;
  // The generation the peer answers this copy under (its counter's, or one of a resend) and how far along it this copy has taken its changes.
  generation: string;
  received_seq: number;
  // This copy's changes up to here have reached the peer.
  sent_seq: number;
  // The restore whose data this peer has been made to match.
  claimed: string;
}

export interface CollectedChanges {
  changes: SyncChange[];
  up_to_seq: number;
}

// A page of changes, with whether more wait past it.
export interface CollectedPage extends CollectedChanges {
  more: boolean;
}

export type SyncEngine = ReturnType<typeof create_sync_engine>;

// ── Schema ───────────────────────────────────────────────────────────────────

const exists_column = "_exists";
const now_ms = `CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)`;
const trigger_events = ["insert", "update", "delete"] as const;
// Joins a map column's name to one of its keys to name that key's cell.
const map_separator = ":";

// A map column's value as an object; anything that is not one is empty.
function object_of(value: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? { ...(parsed as Record<string, unknown>) } : {};
  } catch {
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
    is_applying INTEGER NOT NULL DEFAULT 0,
    scope_moves INTEGER NOT NULL DEFAULT 0,
    refused_count INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS sync_refused (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    sender TEXT NOT NULL,
    table_name TEXT NOT NULL,
    row_key TEXT NOT NULL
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
    claimed TEXT NOT NULL DEFAULT '',
    resend INTEGER NOT NULL DEFAULT 0,
    answer_generation TEXT NOT NULL DEFAULT '',
    scope_moves_seen INTEGER NOT NULL DEFAULT 0,
    withdraw_due INTEGER NOT NULL DEFAULT 0,
    sent_unknown INTEGER NOT NULL DEFAULT 1,
    ask_again INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS sync_sent (
    peer TEXT NOT NULL,
    table_name TEXT NOT NULL,
    row_key TEXT NOT NULL,
    PRIMARY KEY (peer, table_name, row_key)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS sync_withdrawals (
    peer TEXT NOT NULL,
    table_name TEXT NOT NULL,
    row_key TEXT NOT NULL,
    PRIMARY KEY (peer, table_name, row_key)
  ) WITHOUT ROWID;`;

// Columns a database made before peers synced lacks.
const added_state_columns = {
  device: "TEXT NOT NULL DEFAULT ''",
  claim_generation: "TEXT NOT NULL DEFAULT ''",
  // How many times a row moved between scopes here, so each filtered peer is sent everything again after one.
  scope_moves: "INTEGER NOT NULL DEFAULT 0",
  refused_count: "INTEGER NOT NULL DEFAULT 0",
};

// Columns a database made before access checks lacks: a resend owed to the peer, and the generation it is answered under.
const added_peer_columns = {
  resend: "INTEGER NOT NULL DEFAULT 0",
  answer_generation: "TEXT NOT NULL DEFAULT ''",
  scope_moves_seen: "INTEGER NOT NULL DEFAULT 0",
  // Whether what the peer may see changed since its sent rows were last checked, and whether it was once sent all rows unrecorded.
  withdraw_due: "INTEGER NOT NULL DEFAULT 0",
  sent_unknown: "INTEGER NOT NULL DEFAULT 1",
  // Counts the asks for all the peer's changes again since it last gave them, as after this device applied withdrawals.
  ask_again: "INTEGER NOT NULL DEFAULT 0",
  // Whether the peer said it takes secrets sealed beside an exchange, which a device older than that does not.
  takes_secrets: "INTEGER NOT NULL DEFAULT 0",
};

function add_missing_state_columns(database: SqlDatabase): void {
  for (const [table, added] of [["sync_state", added_state_columns], ["sync_peers", added_peer_columns]] as const) {
    const present = (database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name);
    for (const [column, type] of Object.entries(added)) {
      if (!present.includes(column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
}

interface CellRow {
  table_name: string;
  row_key: string;
  column_name: string;
  ts: number;
  site: string;
}

// ── Engine ───────────────────────────────────────────────────────────────────

export function create_sync_engine(options: SyncEngineOptions) {
  const tables = options.tables.map((table) => ({
    ...table,
    local_columns: table.local_columns ?? [],
    local_keys: table.local_keys ?? [],
    map_columns: table.map_columns ?? [],
    rows_never_change: table.rows_never_change ?? false,
  }));
  const tables_by_name = new Map(tables.map((table) => [table.name, table]));
  const unnamed_writer = tables.find((table) => table.device_writes_only && !table.device_column);
  if (unnamed_writer) throw new Error(`The synced table ${unnamed_writer.name} is written only by its device but names no device_column.`);
  type Table = (typeof tables)[number];
  interface KnownColumns {
    columns: string[];
    map_columns: string[];
  }

  // The map column and key a cell names, or null for a cell of a whole value.
  function split_map_cell(table: Table, cell_name: string): { column: string; key: string } | null {
    const at = cell_name.indexOf(map_separator);
    if (at < 0 || !table.map_columns.includes(cell_name.slice(0, at))) return null;
    return { column: cell_name.slice(0, at), key: cell_name.slice(at + map_separator.length) };
  }

  // The Secrets scope a cell is in, or null for an ordinary cell.
  function secret_scope(table: Table, row_key: string, column: string): string | null {
    if (table.secret_keys && Object.hasOwn(table.secret_keys, row_key)) return table.secret_keys[row_key]!;
    const base = split_map_cell(table, column)?.column ?? column;
    return table.secret_columns && Object.hasOwn(table.secret_columns, base) ? table.secret_columns[base]! : null;
  }

  function key_sql(table: Table, alias: string): string {
    return table.key_columns.map((column) => `${alias}."${column}"`).join(` || '/' || `);
  }

  // The condition a row must meet to sync, written against the given row alias.
  function filter_sql(table: Table, alias: string): string {
    if (table.local_keys.length === 0) return "1";
    return `${key_sql(table, alias)} NOT IN (${table.local_keys.map((key) => `'${key.replaceAll("'", "''")}'`).join(", ")})`;
  }

  function column_names(database: SqlDatabase, table: Table): string[] {
    return (database.prepare(`PRAGMA table_info("${table.name}")`).all() as { name: string }[]).map((column) => column.name);
  }

  // The columns that keep a version of their own; a row that never changes keeps only the one saying it exists.
  function stamped_columns(database: SqlDatabase, table: Table): string[] {
    return table.rows_never_change ? [] : synced_columns(database, table);
  }

  // The columns that sync as one value each.
  function synced_columns(database: SqlDatabase, table: Table): string[] {
    return column_names(database, table).filter((name) => !table.local_columns.includes(name) && !table.map_columns.includes(name));
  }

  // The map columns the table has, each of whose keys syncs as a value of its own.
  function synced_map_columns(database: SqlDatabase, table: Table): string[] {
    const names = column_names(database, table);
    return table.map_columns.filter((name) => names.includes(name) && !table.local_columns.includes(name));
  }

  // ── Triggers ─────────────────────────────────────────────────────────────

  function trigger_name(table: Table, event: (typeof trigger_events)[number]): string {
    return `sync_${table.name}_${event}`;
  }

  // A local write is stamped with the current time, or just after the cell's last version when this clock is behind it.
  function stamp_cell_sql(table: Table, row_key: string, column: string, condition = "1"): string {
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
  function object_sql(value: string): string {
    return `(CASE WHEN json_valid(${value}) THEN (CASE WHEN json_type(${value}) = 'object' THEN ${value} ELSE '{}' END) ELSE '{}' END)`;
  }

  // Stamps a cell for each key the select names, in a column called key, as stamp_cell_sql does for one.
  function stamp_map_sql(table: Table, row_key: string, column: string, keys_select: string): string {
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
  function changed_keys_sql(column: string): string {
    const old_object = object_sql(`OLD."${column}"`);
    const new_object = object_sql(`NEW."${column}"`);
    return `SELECT now.key AS key FROM json_each(${new_object}) AS now
        WHERE now.value IS NOT (SELECT was.value FROM json_each(${old_object}) AS was WHERE was.key = now.key)
      UNION SELECT was.key AS key FROM json_each(${old_object}) AS was
        WHERE NOT EXISTS (SELECT 1 FROM json_each(${new_object}) AS now WHERE now.key = was.key)`;
  }

  function drop_triggers(database: SqlDatabase): void {
    for (const table of tables) for (const event of trigger_events) database.exec(`DROP TRIGGER IF EXISTS ${trigger_name(table, event)}`);
    for (const table of tables) database.exec(`DROP TRIGGER IF EXISTS sync_${table.name}_scope_move`);
  }

  // Run after every schema change, since the triggers name each column.
  function install(database: SqlDatabase): void {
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
      if (update_steps.length > 0) database.exec(`CREATE TRIGGER ${trigger_name(table, "update")} AFTER UPDATE ON "${table.name}"
        WHEN ${is_local} AND ${filter_sql(table, "NEW")}
        BEGIN ${update_steps.join("\n")} END`);

      database.exec(`CREATE TRIGGER ${trigger_name(table, "delete")} AFTER DELETE ON "${table.name}"
        WHEN ${is_local} AND ${filter_sql(table, "OLD")}
        BEGIN ${stamp_cell_sql(table, old_key, exists_column)} END`);
    }

    // A device column names a column of its table, once the table exists.
    for (const table of tables) {
      const names = column_names(database, table);
      if (table.device_column && names.length > 0 && !names.includes(table.device_column)) throw new Error(`The synced table ${table.name} names the device column ${table.device_column}, which it does not have.`);
      const missing_secret = Object.keys(table.secret_columns ?? {}).find((column) => names.length > 0 && !names.includes(column));
      if (missing_secret !== undefined) throw new Error(`The synced table ${table.name} names the secret column ${missing_secret}, which it does not have.`);
    }

    // A row whose scope or device column changes, here or from elsewhere, counts a move between scopes.
    for (const table of tables) {
      const names = column_names(database, table);
      const moving = [table.row_scope?.column, table.device_column].filter((column): column is string => column !== undefined && names.includes(column)).map((column) => `"${column}"`);
      if (moving.length === 0) continue;
      database.exec(`CREATE TRIGGER sync_${table.name}_scope_move AFTER UPDATE OF ${moving.join(", ")} ON "${table.name}"
        WHEN ${moving.map((column) => `OLD.${column} IS NOT NEW.${column}`).join(" OR ")}
        BEGIN UPDATE sync_state SET scope_moves = scope_moves + 1; END`);
    }

    backfill_cells(database);
    compact_unchanging_rows(database);
  }

  // A row that never changes needs only its existence cell, which takes the newest version any of its cells had.
  function compact_unchanging_rows(database: SqlDatabase): void {
    for (const table of tables.filter((each) => each.rows_never_change)) {
      const has_extra = database.prepare("SELECT 1 FROM sync_cells WHERE table_name = ? AND column_name != ? LIMIT 1").get(table.name, exists_column);
      if (!has_extra) continue;
      database
        .prepare(
          `UPDATE sync_cells AS row_cell SET
             ts = (SELECT max(ts) FROM sync_cells AS cell WHERE cell.table_name = row_cell.table_name AND cell.row_key = row_cell.row_key),
             seq = (SELECT max(seq) FROM sync_cells AS cell WHERE cell.table_name = row_cell.table_name AND cell.row_key = row_cell.row_key)
           WHERE table_name = ? AND column_name = ?`,
        )
        .run(table.name, exists_column);
      database.prepare("DELETE FROM sync_cells WHERE table_name = ? AND column_name != ?").run(table.name, exists_column);
    }
  }

  // Rows written before sync existed, and columns added since, get a version older than any real write.
  function backfill_cells(database: SqlDatabase): void {
    for (const table of tables) {
      for (const column of [exists_column, ...stamped_columns(database, table)]) {
        database
          .prepare(
            `INSERT OR IGNORE INTO sync_cells (table_name, row_key, column_name, ts, site, seq)
             SELECT '${table.name}', ${key_sql(table, "row")}, '${column}', 0, '', 0 FROM "${table.name}" AS row WHERE ${filter_sql(table, "row")}`,
          )
          .run();
      }
      // A column that has just become a map column gives each of its keys the version the whole value had.
      for (const column of table.rows_never_change ? [] : synced_map_columns(database, table)) {
        const row_key = key_sql(table, "row");
        database
          .prepare(
            `INSERT OR IGNORE INTO sync_cells (table_name, row_key, column_name, ts, site, seq)
             SELECT '${table.name}', ${row_key}, '${column}${map_separator}' || entry.key, coalesce(whole.ts, 0), coalesce(whole.site, ''), coalesce(whole.seq, 0)
             FROM "${table.name}" AS row
               JOIN json_each(${object_sql(`row."${column}"`)}) AS entry
               LEFT JOIN sync_cells AS whole ON whole.table_name = '${table.name}' AND whole.row_key = ${row_key} AND whole.column_name = '${column}'
             WHERE ${filter_sql(table, "row")}`,
          )
          .run();
        database.prepare("DELETE FROM sync_cells WHERE table_name = ? AND column_name = ?").run(table.name, column);
      }
    }
  }

  // Rows a table held before it synced are sent as this device's own changes, so the other devices get them too.
  function stamp_existing_rows(database: SqlDatabase, table_name: string): void {
    database.exec("UPDATE sync_state SET last_seq = last_seq + 1");
    database
      .prepare(`UPDATE sync_cells SET ts = ${now_ms}, site = (SELECT site FROM sync_state), seq = (SELECT last_seq FROM sync_state) WHERE table_name = ? AND site = ''`)
      .run(table_name);
  }

  // ── State ────────────────────────────────────────────────────────────

  function read_state(database: SqlDatabase): SyncStateRow {
    return database.prepare("SELECT site, generation, device, claim_generation, last_seq FROM sync_state").get() as SyncStateRow;
  }

  function write_state(database: SqlDatabase, changes: Partial<Omit<SyncStateRow, "last_seq">>): void {
    for (const [column, value] of Object.entries(changes)) database.prepare(`UPDATE sync_state SET "${column}" = ?`).run(value as string | number);
  }

  // A database first opened by another device, such as a copied file, takes fresh ids and forgets that device's peers.
  function claim_for_device(database: SqlDatabase, device: string): void {
    if (read_state(database).device === device) return;
    write_state(database, { device, site: crypto.randomUUID(), generation: crypto.randomUUID() });
    database.exec("DELETE FROM sync_peers");
  }

  // A restore is a write made now: it starts a new generation, and each peer is made to match the restored data once.
  function forget_history(database: SqlDatabase): void {
    const generation = crypto.randomUUID();
    write_state(database, { generation, claim_generation: generation });
    // What each peer holds is no longer known from records made before, so a withdraw check looks at every row.
    database.exec("UPDATE sync_peers SET answer_generation = '', sent_unknown = 1");
  }

  // Whether the peer still has to be made to match a restore.
  function needs_claim(database: SqlDatabase, device: string): boolean {
    const { claim_generation } = read_state(database);
    return claim_generation !== "" && read_peer(database, device).claimed !== claim_generation;
  }

  // ── Peers ────────────────────────────────────────────────────────────────

  function read_peer(database: SqlDatabase, device: string): SyncPeerRow {
    const row = database.prepare("SELECT device, site, generation, received_seq, sent_seq, claimed FROM sync_peers WHERE device = ?").get(device) as SyncPeerRow | undefined;
    return row ?? { device, site: "", generation: "", received_seq: 0, sent_seq: 0, claimed: "" };
  }

  function write_peer(database: SqlDatabase, device: string, changes: Partial<Omit<SyncPeerRow, "device">>): void {
    const row = { ...read_peer(database, device), ...changes };
    database
      .prepare(
        `INSERT INTO sync_peers (device, site, generation, received_seq, sent_seq, claimed, sent_unknown) VALUES (?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT (device) DO UPDATE SET site = excluded.site, generation = excluded.generation, received_seq = excluded.received_seq,
           sent_seq = excluded.sent_seq, claimed = excluded.claimed`,
      )
      .run(device, row.site, row.generation, row.received_seq, row.sent_seq, row.claimed);
  }

  function remove_peer(database: SqlDatabase, device: string): void {
    database.prepare("DELETE FROM sync_peers WHERE device = ?").run(device);
    database.prepare("DELETE FROM sync_sent WHERE peer = ?").run(device);
    database.prepare("DELETE FROM sync_withdrawals WHERE peer = ?").run(device);
  }

  // ── Withdrawing ──────────────────────────────────────────────────────────

  // Notes what a page sent a peer: under a filter each row sent is remembered and no longer withdrawn; sent whole, nothing is known.
  function note_sent(database: SqlDatabase, device: string, changes: readonly SyncChange[], may: MaySee | null): void {
    if (!may) {
      database.prepare("INSERT INTO sync_peers (device, sent_unknown) VALUES (?, 1) ON CONFLICT (device) DO UPDATE SET sent_unknown = 1").run(device);
      database.prepare("DELETE FROM sync_withdrawals WHERE peer = ?").run(device);
      return;
    }
    const rows = new Map<string, { table: string; key: string; exists: boolean }>();
    for (const change of changes) {
      const id = `${change.table}\u0000${change.key}`;
      const gone = change.column === exists_column && change.value === 0;
      rows.set(id, { table: change.table, key: change.key, exists: !gone && (rows.get(id)?.exists ?? true) });
    }
    const remember = database.prepare("INSERT OR IGNORE INTO sync_sent (peer, table_name, row_key) VALUES (?, ?, ?)");
    const forget = database.prepare("DELETE FROM sync_sent WHERE peer = ? AND table_name = ? AND row_key = ?");
    const keep = database.prepare("DELETE FROM sync_withdrawals WHERE peer = ? AND table_name = ? AND row_key = ?");
    for (const row of rows.values()) {
      (row.exists ? remember : forget).run(device, row.table, row.key);
      keep.run(device, row.table, row.key);
    }
  }

  // After what a peer may see changed, each row it was sent that it may no longer see is withdrawn; with none recorded, every hidden row.
  function plan_withdrawals(database: SqlDatabase, device: string, may: MaySee | null): void {
    const peer = database.prepare("SELECT withdraw_due, sent_unknown FROM sync_peers WHERE device = ?").get(device) as { withdraw_due: number; sent_unknown: number } | undefined;
    if (!peer || !peer.withdraw_due || !may) return;
    const candidates: { table: Table; key: string }[] = [];
    if (peer.sent_unknown) {
      for (const table of tables) {
        for (const row of database.prepare(`SELECT ${key_sql(table, "row")} AS key FROM "${table.name}" AS row WHERE ${filter_sql(table, "row")}`).all() as { key: string }[]) candidates.push({ table, key: row.key });
      }
    } else {
      for (const row of database.prepare("SELECT table_name, row_key FROM sync_sent WHERE peer = ?").all(device) as { table_name: string; row_key: string }[]) {
        const table = tables_by_name.get(row.table_name);
        if (table) candidates.push({ table, key: row.row_key });
      }
    }
    const memo = new Map<string, boolean>();
    const forget = database.prepare("DELETE FROM sync_sent WHERE peer = ? AND table_name = ? AND row_key = ?");
    const withdraw = database.prepare("INSERT OR IGNORE INTO sync_withdrawals (peer, table_name, row_key) VALUES (?, ?, ?)");
    for (const { table, key } of candidates) {
      // A secret row never goes in ordinary sync, so it is never withdrawn: only its sealed sends stop.
      if (table.secret_keys && Object.hasOwn(table.secret_keys, key)) continue;
      const row = read_row(database, table, key);
      // A row since removed goes as a removal, as before; a row this device never sends is never withdrawn by it either.
      if (!row || !sends_row(database, table, key, row)) forget.run(device, table.name, key);
      else if (!may_send(database, table, key, row, may, memo)) {
        forget.run(device, table.name, key);
        withdraw.run(device, table.name, key);
      }
    }
    database.prepare("UPDATE sync_peers SET withdraw_due = 0, sent_unknown = 0 WHERE device = ?").run(device);
  }

  // The withdrawals waiting to reach a peer, children before the rows they point at; one for a row gone or visible again is dropped.
  function pending_withdrawals(database: SqlDatabase, device: string, may: MaySee): WithdrawnRow[] {
    const rows = database.prepare("SELECT table_name AS 'table', row_key AS key FROM sync_withdrawals WHERE peer = ?").all(device) as unknown as WithdrawnRow[];
    const memo = new Map<string, boolean>();
    const drop = database.prepare("DELETE FROM sync_withdrawals WHERE peer = ? AND table_name = ? AND row_key = ?");
    const waiting = rows.filter((row) => {
      const table = tables_by_name.get(row.table);
      const values = table ? read_row(database, table, row.key) : undefined;
      if (table && values && !may_send(database, table, row.key, values, may, memo)) return true;
      drop.run(device, row.table, row.key);
      return false;
    });
    const order = (row: WithdrawnRow) => tables.findIndex((table) => table.name === row.table);
    const cells = database.prepare("SELECT column_name AS 'column', ts, site FROM sync_cells WHERE table_name = ? AND row_key = ?");
    return waiting.map((row) => ({ table: row.table, key: row.key, cells: (cells.all(row.table, row.key) as { column: string; ts: number; site: string }[]).map((cell) => ({ column: cell.column, ts: cell.ts, site: cell.site })) })).sort((first, second) => order(second) - order(first));
  }

  // Asks every peer but the one named for all its changes again, so a row withdrawn by one comes back from another still showing it.
  function ask_peers_again(database: SqlDatabase, except: string): void {
    database.prepare("UPDATE sync_peers SET ask_again = ask_again + 1 WHERE device != ?").run(except);
  }

  // How many asks for all of a peer's changes wait, 0 for none.
  function asked_again(database: SqlDatabase, device: string): number {
    return (database.prepare("SELECT ask_again FROM sync_peers WHERE device = ?").get(device) as { ask_again: number } | undefined)?.ask_again ?? 0;
  }

  // The peer gave all its changes again; an ask made since, counted past the one read, still waits.
  function answered_again(database: SqlDatabase, device: string, asked?: number): void {
    if (asked === undefined) database.prepare("UPDATE sync_peers SET ask_again = 0 WHERE device = ?").run(device);
    else database.prepare("UPDATE sync_peers SET ask_again = 0 WHERE device = ? AND ask_again = ?").run(device, asked);
  }

  // The peer dealt with these withdrawals, taking or refusing each, so they are not sent again.
  function withdrawals_delivered(database: SqlDatabase, device: string, rows: readonly WithdrawnRow[]): void {
    const done = database.prepare("DELETE FROM sync_withdrawals WHERE peer = ? AND table_name = ? AND row_key = ?");
    for (const row of rows) done.run(device, row.table, row.key);
  }

  // Rows of any synced table that point at this row.
  function has_children(database: SqlDatabase, table: Table, key: string): boolean {
    const row = read_row(database, table, key);
    if (!row) return false;
    for (const child of tables) {
      const links = database.prepare(`PRAGMA foreign_key_list("${child.name}")`).all() as { id: number; table: string; from: string; to: string | null }[];
      for (const id of new Set(links.filter((link) => link.table === table.name).map((link) => link.id))) {
        const parts = links.filter((link) => link.id === id);
        const parent_key = parts.some((link) => link.to === null) ? table.key_columns : parts.map((link) => link.to!);
        const where = parts.map((link) => `"${link.from}" = ?`).join(" AND ");
        if (database.prepare(`SELECT 1 FROM "${child.name}" WHERE ${where} LIMIT 1`).get(...parent_key.map((column) => row[column] as SqlValue)) !== undefined) return true;
      }
    }
    return false;
  }

  // Removes each withdrawn row the sender may write and that nothing points at, triggers off and cells dropped, so nothing travels on; one holding an unsent change is kept for a later offer.
  function apply_withdrawals(database: SqlDatabase, withdrawn: readonly WithdrawnRow[], from: { sender: string; sent_up_to: number; check: ApplyCheck | null }): { removed: number; refused: number; kept: WithdrawnRow[] } {
    return in_sync_transaction(database, () => {
      let removed = 0;
      let refused = 0;
      const kept: WithdrawnRow[] = [];
      const local_cells = database.prepare("SELECT column_name AS 'column', ts, site FROM sync_cells WHERE table_name = ? AND row_key = ? AND seq > ?");
      for (const { table: table_name, key, cells } of withdrawn) {
        const table = tables_by_name.get(table_name);
        // A secret row is changed only by the sealed secrets, so no withdrawal removes it.
        if (!table || table.local_keys.includes(key) || (table.secret_keys && Object.hasOwn(table.secret_keys, key))) continue;
        const held = read_row(database, table, key);
        if (!held) continue;
        const writes = (of: Table, of_key: string, values: Record<string, unknown>) => !from.check || from.check.may_write({ table: of.name, key: of_key, ...access_in(database, of, values) });
        const may_write = written_by(table, held, from.sender) && writes(table, key, held) && parents_of(database, table, key).every((parent) => { const row = read_row(database, parent.table, parent.key); return !row || writes(parent.table, parent.key, row); });
        // Unsent is a cell past what the sender was sent that wins over the sender's own, so one it holds or refused already does not count.
        const theirs = new Map((cells ?? []).map((cell) => [cell.column, cell]));
        const unsent = (local_cells.all(table.name, key, from.sent_up_to) as { column: string; ts: number; site: string }[]).some((cell) => {
          const other = theirs.get(cell.column);
          return !other || cell.ts > other.ts || (cell.ts === other.ts && cell.site > other.site);
        });
        const children = has_children(database, table, key);
        if (!may_write || (children && kept.length === 0)) {
          record_refusal(database, from.sender, table.name, key);
          refused += 1;
          continue;
        }
        // Nothing is recorded for a row kept this way, or one whose rows below were: the change goes out next and the row is offered again.
        if (unsent || children) {
          kept.push({ table: table.name, key });
          continue;
        }
        database.prepare(`DELETE FROM "${table.name}" AS row WHERE ${key_sql(table, "row")} = ? AND ${filter_sql(table, "row")}`).run(key);
        database.prepare("DELETE FROM sync_cells WHERE table_name = ? AND row_key = ?").run(table.name, key);
        removed += 1;
      }
      return { removed, refused, kept };
    });
  }

  // Where to answer a calling peer from: its cursor, or the start, a resend under a generation of its own so a lost answer repeats.
  function answer_cursor(database: SqlDatabase, device: string, cursor: { generation?: unknown; seq?: unknown } | undefined): { generation: string; since: number } {
    const row = database.prepare("SELECT resend, answer_generation FROM sync_peers WHERE device = ?").get(device) as { resend: number; answer_generation: string } | undefined;
    if (row?.resend) {
      const generation = crypto.randomUUID();
      database.prepare("UPDATE sync_peers SET resend = 0, answer_generation = ? WHERE device = ?").run(generation, device);
      return { generation, since: 0 };
    }
    const generation = row?.answer_generation || read_state(database).generation;
    return { generation, since: cursor?.generation === generation ? Number(cursor.seq) || 0 : 0 };
  }

  // After a row moved between scopes, a peer sent only part of the rows is sent everything again, children included.
  function catch_up_scope_moves(database: SqlDatabase, device: string, filtered: boolean): void {
    const { scope_moves } = database.prepare("SELECT scope_moves FROM sync_state").get() as { scope_moves: number };
    const seen = database.prepare("SELECT scope_moves_seen FROM sync_peers WHERE device = ?").get(device) as { scope_moves_seen: number } | undefined;
    if (!seen || seen.scope_moves_seen === scope_moves) return;
    if (filtered) mark_peer_for_resend(database, device);
    database.prepare("UPDATE sync_peers SET scope_moves_seen = ? WHERE device = ?").run(scope_moves, device);
  }

  // Whether a peer's cursor has everything this device would answer it with now.
  function cursor_is_current(database: SqlDatabase, device: string, cursor: { generation?: unknown; seq?: unknown } | undefined): boolean {
    const row = database.prepare("SELECT resend, answer_generation FROM sync_peers WHERE device = ?").get(device) as { resend: number; answer_generation: string } | undefined;
    const state = read_state(database);
    if (row?.resend || cursor?.generation !== (row?.answer_generation || state.generation)) return false;
    return state.last_seq <= Number(cursor.seq);
  }

  // Whether this copy holds changes the peer has not had, leaving out the ones it made itself.
  function has_unsent_changes(database: SqlDatabase, device: string): boolean {
    const peer = read_peer(database, device);
    return database.prepare("SELECT 1 FROM sync_cells WHERE seq > ? AND site != ? LIMIT 1").get(peer.sent_seq, peer.site) !== undefined;
  }

  // How many rows this device changed that at least one of the peers has not had yet.
  function count_unsent_rows(database: SqlDatabase, devices: readonly string[]): number {
    if (devices.length === 0) return 0;
    const sent_seq = Math.min(...devices.map((device) => read_peer(database, device).sent_seq));
    const { site } = read_state(database);
    const row = database.prepare("SELECT count(DISTINCT table_name || char(0) || row_key) AS count FROM sync_cells WHERE seq > ? AND site = ?").get(sent_seq, site);
    return (row as { count: number }).count;
  }

  // ── Reading changes ──────────────────────────────────────────────────────

  // The synced tables with a change after the cursor, and how far that reaches; tables with rows kept on one device always count, as those rows' writes leave no version.
  function changed_tables_since(database: SqlDatabase, cursor: number): { tables: string[]; up_to_seq: number } {
    const { last_seq } = read_state(database);
    const stamped = (database.prepare("SELECT DISTINCT table_name FROM sync_cells WHERE seq > ? AND seq <= ?").all(cursor, last_seq) as { table_name: string }[]).map((row) => row.table_name);
    const unstamped = tables.filter((table) => table.local_keys.length > 0).map((table) => table.name);
    return { tables: [...new Set([...stamped, ...unstamped])], up_to_seq: last_seq };
  }

  // The rows stamped after the cursor, added, changed or removed, in the order they were last written.
  function changed_rows_since(database: SqlDatabase, cursor: number): { table: string; row_key: string }[] {
    const rows = database.prepare("SELECT table_name, row_key FROM sync_cells WHERE seq > ? GROUP BY table_name, row_key ORDER BY max(seq)").all(cursor) as { table_name: string; row_key: string }[];
    return rows.map(({ table_name, row_key }) => ({ table: table_name, row_key }));
  }

  function read_row(database: SqlDatabase, table: Table, row_key: string): Record<string, unknown> | undefined {
    return database.prepare(`SELECT * FROM "${table.name}" AS row WHERE ${key_sql(table, "row")} = ? AND ${filter_sql(table, "row")}`).get(row_key) as
      | Record<string, unknown>
      | undefined;
  }

  // ── Access ───────────────────────────────────────────────────────────────

  // The scope a row is in: the one its scope column picks, else its table's own.
  function scope_in(table: Table, values: Record<string, unknown> | undefined): string | undefined {
    const own = table.access?.scope;
    if (!table.row_scope || !values) return own;
    const value = values[table.row_scope.column];
    if (value === null || value === undefined) return own;
    return Object.hasOwn(table.row_scope.scopes, String(value)) ? table.row_scope.scopes[String(value)] : own;
  }

  function snapshot_of(value: unknown): Record<string, unknown> | undefined {
    try {
      const parsed: unknown = typeof value === "string" ? JSON.parse(value) : undefined;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  // Whether the peer may be sent the row (undefined once removed): its domain and scope, and every row it points at.
  function may_send(database: SqlDatabase, table: Table, key: string, row: Record<string, unknown> | undefined, may: MaySee, memo: Map<string, boolean>): boolean {
    const id = `${table.name}\u0000${key}`;
    const known = memo.get(id);
    if (known !== undefined) return known;
    // A loop of foreign keys counts as allowed on its way round; each row on it is still checked itself.
    memo.set(id, true);
    const parents_allowed = (of: Table, of_key: string) => parents_of(database, of, of_key).every((parent) => may_send(database, parent.table, parent.key, read_row(database, parent.table, parent.key), may, memo));
    const item = table.access_of_item ? tables_by_name.get(table.access_of_item.table) : undefined;
    let allowed: boolean;
    if (table.access_of_item && item) {
      const item_key = row?.[table.access_of_item.item_column];
      const item_row = item_key === undefined || item_key === null ? undefined : read_row(database, item, String(item_key));
      const { domain, scope, about } = access_in(database, table, row);
      allowed = may(domain, scope, about, { table: table.name, key, values: row }) && (item_row === undefined || parents_allowed(item, String(item_key)));
    } else {
      const { domain, scope, about } = access_in(database, table, row);
      allowed = may(domain, scope, about, { table: table.name, key, values: row }) && (row === undefined || parents_allowed(table, key));
    }
    memo.set(id, allowed);
    return allowed;
  }

  // Whether the peer may be sent one row by table and key, as a change to it would be; an unknown table is ordinary Data.
  function may_send_row(database: SqlDatabase, table_name: string, key: string, may: MaySee): boolean {
    const table = tables_by_name.get(table_name);
    if (!table) return may("data", undefined);
    return may_send(database, table, key, read_row(database, table, key), may, new Map());
  }

  // The cells of the rows the peer may be sent, each whole so a row new to its view arrives complete; a hidden row sends nothing.
  function visible_cells(database: SqlDatabase, cells: CellRow[], may: MaySee): CellRow[] {
    const memo = new Map<string, boolean>();
    const by_row = new Map<string, CellRow[]>();
    for (const cell of cells) {
      const row_id = `${cell.table_name}\u0000${cell.row_key}`;
      by_row.set(row_id, [...(by_row.get(row_id) ?? []), cell]);
    }
    const visible: CellRow[] = [];
    for (const row_cells of by_row.values()) {
      const { table_name, row_key } = row_cells[0]!;
      const table = tables_by_name.get(table_name);
      if (!table) continue;
      const row = read_row(database, table, row_key);
      if (!may_send(database, table, row_key, row, may, memo)) continue;
      if (!row) visible.push(...row_cells);
      else visible.push(...(database.prepare("SELECT table_name, row_key, column_name, ts, site FROM sync_cells WHERE table_name = ? AND row_key = ?").all(table_name, row_key) as CellRow[]));
    }
    return visible;
  }

  // Whether this device sends a row of a table only its device writes: one naming this device, or a removal made here; any row of another table.
  function sends_row(database: SqlDatabase, table: Table, key: string, row: Record<string, unknown> | undefined): boolean {
    if (!table.device_writes_only) return true;
    const { device, site } = read_state(database);
    if (!device) return true;
    if (row) return about_in(table, row).about === device;
    const removal = database.prepare("SELECT site FROM sync_cells WHERE table_name = ? AND row_key = ? AND column_name = ?").get(table.name, key, exists_column) as { site: string } | undefined;
    return removal?.site === site;
  }

  // Values are read as they are now; a row since removed sends only that it is gone; given a peer's view, only rows it may see; secrets apart.
  function cells_to_changes(database: SqlDatabase, all_cells: CellRow[], may?: MaySee | null, secrets = false): SyncChange[] {
    const cells = may ? visible_cells(database, all_cells, may) : all_cells;
    const sent_rows = new Map<string, boolean>();
    const rows = new Map<string, Record<string, unknown> | undefined>();
    const changes: SyncChange[] = [];

    for (const cell of cells) {
      const table = tables_by_name.get(cell.table_name);
      if (!table || (secret_scope(table, cell.row_key, cell.column_name) !== null) !== secrets) continue;
      const row_id = `${cell.table_name}\u0000${cell.row_key}`;
      if (!rows.has(row_id)) rows.set(row_id, read_row(database, table, cell.row_key));
      const row = rows.get(row_id);
      // A row only another device writes travels only from that device, so it is never passed on.
      if (!sent_rows.has(row_id)) sent_rows.set(row_id, sends_row(database, table, cell.row_key, row));
      if (!sent_rows.get(row_id)) continue;

      const base = { table: cell.table_name, key: cell.row_key, column: cell.column_name, ts: cell.ts, site: cell.site };
      const map_cell = split_map_cell(table, cell.column_name);
      if (cell.column_name === exists_column) {
        changes.push({ ...base, value: row ? 1 : 0 });
        // A row that never changes sends all its values under the version of its existence.
        if (row && table.rows_never_change) {
          for (const column of Object.keys(row).filter((name) => !table.local_columns.includes(name) && (secret_scope(table, cell.row_key, name) !== null) === secrets)) changes.push({ ...base, column, value: row[column] });
        }
      } else if (map_cell) {
        if (row && map_cell.column in row) changes.push({ ...base, value: object_of(row[map_cell.column])[map_cell.key] ?? null });
      }
      else if (row && cell.column_name in row) changes.push({ ...base, value: row[cell.column_name] });
    }
    return changes;
  }

  // Every change after the cursor that another device should hear about, leaving out the ones it made itself.
  function collect_changes_since(database: SqlDatabase, cursor: number, except_site: string, may?: MaySee | null): CollectedChanges {
    const { last_seq } = read_state(database);
    const cells = database
      .prepare("SELECT table_name, row_key, column_name, ts, site FROM sync_cells WHERE seq > ? AND seq <= ? AND site != ? ORDER BY seq")
      .all(cursor, last_seq, except_site) as CellRow[];
    return { changes: cells_to_changes(database, cells, may), up_to_seq: last_seq };
  }

  // The rows a row points at by its foreign keys, as synced tables and keys.
  function parents_of(database: SqlDatabase, table: Table, row_key: string): { table: Table; key: string }[] {
    const links = database.prepare(`PRAGMA foreign_key_list("${table.name}")`).all() as { id: number; table: string; from: string; to: string | null }[];
    const parents: { table: Table; key: string }[] = [];
    for (const id of new Set(links.map((link) => link.id))) {
      const parts = links.filter((link) => link.id === id);
      const parent = tables_by_name.get(parts[0]!.table);
      if (!parent) continue;
      const parent_key = parts.some((link) => link.to === null) ? parent.key_columns : parts.map((link) => link.to!);
      const match = parts.map((link, index) => `parent."${parent_key[index]}" = row."${link.from}"`).join(" AND ");
      const found = database
        .prepare(`SELECT ${key_sql(parent, "parent")} AS key FROM "${parent.name}" AS parent JOIN "${table.name}" AS row ON ${match} WHERE ${key_sql(table, "row")} = ?`)
        .all(row_key) as { key: string }[];
      for (const each of found) parents.push({ table: parent, key: each.key });
    }
    return parents;
  }

  // About `limit` cells since the cursor, each row whole and with the rows it points at, so the receiver can add it on its own.
  function collect_changes_page(database: SqlDatabase, cursor: number, except_site: string, limit: number, may?: MaySee | null): CollectedPage {
    const { last_seq } = read_state(database);
    const cut = database
      .prepare("SELECT seq FROM sync_cells WHERE seq > ? AND seq <= ? AND site != ? ORDER BY seq LIMIT 1 OFFSET ?")
      .get(cursor, last_seq, except_site, Math.max(1, limit) - 1) as { seq: number } | undefined;
    const more = cut !== undefined && database.prepare("SELECT 1 FROM sync_cells WHERE seq > ? AND seq <= ? AND site != ? LIMIT 1").get(cut.seq, last_seq, except_site) !== undefined;
    if (!cut || !more) return { ...collect_changes_since(database, cursor, except_site, may), more: false };

    const cells = database
      .prepare("SELECT table_name, row_key, column_name, ts, site FROM sync_cells WHERE seq > ? AND seq <= ? AND site != ? ORDER BY seq")
      .all(cursor, cut.seq, except_site) as CellRow[];
    const sent = new Set(cells.map((cell) => `${cell.table_name}\u0000${cell.row_key}\u0000${cell.column_name}`));
    const done = new Set<string>();
    const rows = cells.map((cell) => ({ table: tables_by_name.get(cell.table_name), key: cell.row_key }));
    for (let row = rows.pop(); row !== undefined; row = rows.pop()) {
      if (!row.table || done.has(`${row.table.name}\u0000${row.key}`)) continue;
      done.add(`${row.table.name}\u0000${row.key}`);
      if (!read_row(database, row.table, row.key)) continue;
      const whole = database.prepare("SELECT table_name, row_key, column_name, ts, site FROM sync_cells WHERE table_name = ? AND row_key = ?").all(row.table.name, row.key) as CellRow[];
      for (const cell of whole) {
        const id = `${cell.table_name}\u0000${cell.row_key}\u0000${cell.column_name}`;
        if (sent.has(id)) continue;
        sent.add(id);
        cells.push(cell);
      }
      rows.push(...parents_of(database, row.table, row.key));
    }
    return { changes: cells_to_changes(database, cells, may), up_to_seq: cut.seq, more: true };
  }

  // Every row there is now, with its versions, enough to rebuild the data elsewhere.
  function collect_snapshot(database: SqlDatabase, may?: MaySee | null): CollectedChanges {
    const { last_seq } = read_state(database);
    const changes: SyncChange[] = [];

    for (const table of tables) {
      const cells = database
        .prepare(
          `SELECT table_name, row_key, column_name, ts, site FROM sync_cells
           WHERE table_name = ? AND row_key IN (SELECT ${key_sql(table, "row")} FROM "${table.name}" AS row WHERE ${filter_sql(table, "row")})`,
        )
        .all(table.name) as CellRow[];
      changes.push(...cells_to_changes(database, cells, may));
    }
    return { changes, up_to_seq: last_seq };
  }

  // The secret cells after the cursor, up to the counter given, in the Secrets scopes the peer may have; a secret row goes whole.
  function collect_secrets(database: SqlDatabase, cursor: number, up_to_seq: number, except_site: string, may_have: SecretGrant): SyncChange[] {
    const holding = tables.filter((table) => table.secret_columns || table.secret_keys);
    if (holding.length === 0) return [];
    const cells = database
      .prepare(`SELECT table_name, row_key, column_name, ts, site FROM sync_cells WHERE seq > ? AND seq <= ? AND site != ? AND table_name IN (${holding.map(() => "?").join(", ")}) ORDER BY seq`)
      .all(cursor, up_to_seq, except_site, ...holding.map((table) => table.name)) as CellRow[];
    const wanted: CellRow[] = [];
    const whole = new Set<string>();
    for (const cell of cells) {
      const table = tables_by_name.get(cell.table_name)!;
      const scope = secret_scope(table, cell.row_key, cell.column_name);
      if (scope === null || !may_have(scope, about_in(table, read_row(database, table, cell.row_key)).about)) continue;
      if (!table.secret_keys || !Object.hasOwn(table.secret_keys, cell.row_key)) wanted.push(cell);
      else if (!whole.has(`${cell.table_name}\u0000${cell.row_key}`)) {
        whole.add(`${cell.table_name}\u0000${cell.row_key}`);
        wanted.push(...(database.prepare("SELECT table_name, row_key, column_name, ts, site FROM sync_cells WHERE table_name = ? AND row_key = ?").all(cell.table_name, cell.row_key) as CellRow[]));
      }
    }
    return cells_to_changes(database, wanted, null, true);
  }

  // ── Applying changes ─────────────────────────────────────────────────────

  function is_newer(change: { ts: number; site: string }, current: { ts: number; site: string } | undefined): boolean {
    return !current || change.ts > current.ts || (change.ts === current.ts && change.site > current.site);
  }

  function record_cell(database: SqlDatabase, change: SyncChange): void {
    database.exec("UPDATE sync_state SET last_seq = last_seq + 1");
    database
      .prepare(
        `INSERT INTO sync_cells (table_name, row_key, column_name, ts, site, seq) VALUES (?, ?, ?, ?, ?, (SELECT last_seq FROM sync_state))
         ON CONFLICT (table_name, row_key, column_name) DO UPDATE SET ts = excluded.ts, site = excluded.site, seq = excluded.seq`,
      )
      .run(change.table, change.key, change.column, change.ts, change.site);
  }

  // Changes from another device for one row: whether it should exist, then each value newer than this device's.
  function apply_row_changes(database: SqlDatabase, table: Table, known: KnownColumns, row_key: string, changes: SyncChange[]): number {
    const { columns: known_columns, map_columns: known_map_columns } = known;
    const current_cells = new Map(
      (database.prepare("SELECT column_name, ts, site FROM sync_cells WHERE table_name = ? AND row_key = ?").all(table.name, row_key) as CellRow[]).map(
        (cell) => [cell.column_name, cell],
      ),
    );
    const where_row = `${key_sql(table, "row")} = ? AND ${filter_sql(table, "row")}`;
    let exists = database.prepare(`SELECT 1 FROM "${table.name}" AS row WHERE ${where_row}`).get(row_key) !== undefined;
    let applied = 0;

    const exists_change = changes.find((change) => change.column === exists_column);
    if (exists_change && is_newer(exists_change, current_cells.get(exists_column))) {
      record_cell(database, exists_change);
      applied += 1;
      if (exists_change.value === 1 && !exists) {
        const values: [string, SqlValue][] = [
          ...changes.filter((change) => change.column !== exists_column && known_columns.includes(change.column)).map((change) => [change.column, change.value as SqlValue] as [string, SqlValue]),
          ...known_map_columns.map((column) => [column, table.rows_never_change ? ((changes.find((change) => change.column === column)?.value ?? "{}") as SqlValue) : "{}"] as [string, SqlValue]),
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
            .prepare(`UPDATE "${table.name}" AS row SET "${change.column}" = ? WHERE ${where_row}`)
            .run(change.value as SqlValue, row_key);
        }
      }
      if (exists_change.value === 0 && exists) {
        database.prepare(`DELETE FROM "${table.name}" AS row WHERE ${where_row}`).run(row_key);
        exists = false;
      }
    }

    // A row that never changes took its values with its existence above.
    if (table.rows_never_change) return applied;

    for (const change of changes) {
      const map_cell = split_map_cell(table, change.column);
      const is_known = map_cell ? known_map_columns.includes(map_cell.column) : known_columns.includes(change.column);
      if (change.column === exists_column || !is_known || !is_newer(change, current_cells.get(change.column))) continue;
      record_cell(database, change);
      applied += 1;
      if (exists && map_cell) {
        const select = `SELECT "${map_cell.column}" AS value FROM "${table.name}" AS row WHERE ${where_row}`;
        const object = object_of((database.prepare(select).get(row_key) as { value: unknown }).value);
        if (change.value === null || change.value === undefined) delete object[map_cell.key];
        else object[map_cell.key] = change.value;
        database
          .prepare(`UPDATE "${table.name}" AS row SET "${map_cell.column}" = ? WHERE ${where_row}`)
          .run(JSON.stringify(object), row_key);
      } else if (exists) {
        database
          .prepare(`UPDATE "${table.name}" AS row SET "${change.column}" = ? WHERE ${where_row}`)
          .run(change.value as SqlValue, row_key);
      }
    }
    return applied;
  }

  // Rows left pointing at something another device removed go too; every device removes the same ones.
  function remove_orphans(database: SqlDatabase): void {
    for (;;) {
      const orphans = database.prepare("PRAGMA foreign_key_check").all() as { table: string; rowid: number | null; parent: string; fkid: number }[];
      if (orphans.length === 0) return;
      for (const orphan of orphans) {
        if (orphan.rowid !== null) {
          database.prepare(`DELETE FROM "${orphan.table}" WHERE rowid = ?`).run(orphan.rowid);
          continue;
        }
        // A table WITHOUT ROWID has no rowid to name the row by, so its rows whose link finds no parent go by the link.
        const links = (database.prepare(`PRAGMA foreign_key_list("${orphan.table}")`).all() as { id: number; from: string; to: string | null }[]).filter((link) => link.id === orphan.fkid);
        const parent_key = links.some((link) => link.to === null) ? (database.prepare(`PRAGMA table_info("${orphan.parent}")`).all() as { name: string; pk: number }[]).filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk).map((column) => column.name) : links.map((link) => link.to!);
        const set = links.map((link) => `row."${link.from}" IS NOT NULL`).join(" AND ");
        const match = links.map((link, index) => `parent."${parent_key[index]}" = row."${link.from}"`).join(" AND ");
        database.prepare(`DELETE FROM "${orphan.table}" AS row WHERE ${set} AND NOT EXISTS (SELECT 1 FROM "${orphan.parent}" AS parent WHERE ${match})`).run();
      }
    }
  }

  function in_sync_transaction<Result>(database: SqlDatabase, work: () => Result): Result {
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
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  // The domain and scope a row's values put it in, a version's by its item.
  function access_in(database: SqlDatabase, table: Table, values: Record<string, unknown> | undefined): { domain: AccessDomain; scope: string | undefined; about?: string } {
    const item = table.access_of_item ? tables_by_name.get(table.access_of_item.table) : undefined;
    if (!table.access_of_item || !item) return { domain: table.access?.domain ?? "data", scope: scope_in(table, values), ...about_in(table, values) };
    const snapshot = snapshot_of(values?.[table.access_of_item.snapshot_column]);
    const item_key = values?.[table.access_of_item.item_column];
    const item_row = () => (item_key === undefined || item_key === null ? undefined : read_row(database, item, String(item_key)));
    const has = (column: string | undefined) => snapshot !== undefined && column !== undefined && Object.hasOwn(snapshot, column);
    const scope_from = has(item.row_scope?.column) ? snapshot : item_row();
    const about_from = has(item.device_column) ? snapshot : item_row();
    return { domain: item.access?.domain ?? "data", scope: scope_in(item, scope_from), ...about_in(item, about_from) };
  }

  // The device a row is about, by its table's device column; none for a table without one.
  function about_in(table: Table, values: Record<string, unknown> | undefined): { about?: string } {
    const value = table.device_column && values ? values[table.device_column] : undefined;
    return value === undefined || value === null ? {} : { about: String(value) };
  }

  // The key of the row a foreign key points at, from a row's values; null when it names no synced row's key.
  function parent_keys(database: SqlDatabase, table: Table, values: Record<string, unknown>): { table: string; key: string }[] {
    const links = database.prepare(`PRAGMA foreign_key_list("${table.name}")`).all() as { id: number; table: string; from: string; to: string | null }[];
    const keys: { table: string; key: string }[] = [];
    for (const id of new Set(links.map((link) => link.id))) {
      const parts = links.filter((link) => link.id === id);
      const parent = tables_by_name.get(parts[0]!.table);
      if (!parent) continue;
      const to = parts.some((link) => link.to === null) ? parent.key_columns : parts.map((link) => link.to!);
      if (to.length !== parent.key_columns.length || !to.every((column, index) => column === parent.key_columns[index])) continue;
      const own = parts.map((link) => values[link.from]);
      if (own.some((value) => value === null || value === undefined)) continue;
      keys.push({ table: parent.name, key: own.map(String).join("/") });
    }
    return keys;
  }

  // Whether a sender may change a row as these changes would: as held here, as it would be after, and its parents.
  function may_apply(database: SqlDatabase, table: Table, key: string, changes: SyncChange[], check: ApplyCheck, refused: Set<string>): boolean {
    const held = read_row(database, table, key);
    const current = new Map((database.prepare("SELECT column_name, ts, site FROM sync_cells WHERE table_name = ? AND row_key = ?").all(table.name, key) as CellRow[]).map((cell) => [cell.column_name, cell]));
    const newer = changes.filter((change) => is_newer(change, current.get(change.column)));
    if (newer.length === 0) return true;
    const may = (values: Record<string, unknown> | undefined) => check.may_write({ table: table.name, key, ...access_in(database, table, values) });
    // A row this device holds is written only by a sender that may write it and every row it points at here.
    if (held && !may(held)) return false;
    if (held && !parents_of(database, table, key).every((parent) => { const row = read_row(database, parent.table, parent.key); return !row || check.may_write({ table: parent.table.name, key: parent.key, ...access_in(database, parent.table, row) }); })) return false;
    // Removing a row this device does not hold, whose scope it cannot read, needs every scope the table's rows can be in.
    const removed = newer.some((change) => change.column === exists_column && change.value === 0);
    const scoped = (table.access_of_item && tables_by_name.get(table.access_of_item.table)) || table;
    if (removed) return held !== undefined || [scoped.access?.scope, ...Object.values(scoped.row_scope?.scopes ?? {})].every((scope) => check.may_write({ table: table.name, key, domain: scoped.access?.domain ?? "data", scope }));
    const after: Record<string, unknown> = { ...held };
    for (const change of changes.filter((each) => each.column !== exists_column && (!held || newer.includes(each)))) after[change.column] = change.value;
    if (!may(after)) return false;
    return parent_keys(database, table, after).every((parent) => !refused.has(`${parent.table}\u0000${parent.key}`) || read_row(database, tables_by_name.get(parent.table)!, parent.key) !== undefined);
  }

  // Whether a row of a table written only by its device names the sender; true for every other table.
  function written_by(table: Table, values: Record<string, unknown> | undefined, sender: string): boolean {
    if (!table.device_writes_only) return true;
    const about = about_in(table, values).about;
    return about !== undefined && about === sender;
  }

  // Whether the sender may make these changes to a row only its device writes: the row as held here and as it would be after must both name the sender.
  function device_may_apply(database: SqlDatabase, table: Table, key: string, changes: SyncChange[], sender: string): boolean {
    if (!table.device_writes_only) return true;
    const held = read_row(database, table, key);
    const current = new Map((database.prepare("SELECT column_name, ts, site FROM sync_cells WHERE table_name = ? AND row_key = ?").all(table.name, key) as CellRow[]).map((cell) => [cell.column_name, cell]));
    const newer = changes.filter((change) => is_newer(change, current.get(change.column)));
    if (newer.length === 0) return true;
    if (held && !written_by(table, held, sender)) return false;
    // Removing a row not held here could hide its device's later write, and nothing says whose it was.
    if (newer.some((change) => change.column === exists_column && change.value === 0)) return held !== undefined;
    const after: Record<string, unknown> = { ...held };
    for (const change of changes.filter((each) => each.column !== exists_column && (!held || newer.includes(each)))) after[change.column] = change.value;
    return written_by(table, after, sender);
  }

  function record_refusal(database: SqlDatabase, sender: string, table: string, key: string): void {
    database.exec("UPDATE sync_state SET refused_count = refused_count + 1");
    database.prepare("INSERT INTO sync_refused (at, sender, table_name, row_key) VALUES (?, ?, ?, ?)").run(new Date().toISOString(), sender, table, key);
    database.exec("DELETE FROM sync_refused WHERE id <= (SELECT max(id) - 20 FROM sync_refused)");
  }

  // The changes refused from other devices, newest first.
  function read_refusals(database: SqlDatabase): Refusals {
    const { refused_count } = database.prepare("SELECT refused_count FROM sync_state").get() as { refused_count: number };
    const latest = database.prepare("SELECT at, sender, table_name AS 'table', row_key AS key FROM sync_refused ORDER BY id DESC").all() as Refusals["latest"];
    return { count: refused_count, latest: latest.map((each) => ({ ...each })) };
  }

  // Whether a vetted table takes the row as these changes would leave it; a removal is always taken.
  function vet_takes(database: SqlDatabase, table: Table, key: string, changes: SyncChange[], vet: RowVet): boolean {
    if (!vet.tables.has(table.name)) return true;
    const held = read_row(database, table, key);
    const current = new Map((database.prepare("SELECT column_name, ts, site FROM sync_cells WHERE table_name = ? AND row_key = ?").all(table.name, key) as CellRow[]).map((cell) => [cell.column_name, cell]));
    const newer = changes.filter((change) => is_newer(change, current.get(change.column)));
    if (newer.length === 0 || newer.some((change) => change.column === exists_column && change.value === 0)) return true;
    const after: Record<string, unknown> = { ...held };
    for (const change of changes.filter((each) => each.column !== exists_column && (!held || newer.includes(each)))) after[change.column] = change.value;
    return vet.takes({ table: table.name, key, values: after });
  }

  function apply_each_row(database: SqlDatabase, changes: SyncChange[], check?: ApplyCheck, vet?: RowVet, sender?: string): number {
    const from = check?.sender ?? sender;
    const rows = new Map<string, { table: Table; key: string; changes: SyncChange[] }>();
    for (const change of changes) {
      const table = tables_by_name.get(change.table);
      if (!table || table.local_keys.includes(change.key)) continue;
      const row_id = `${change.table}\u0000${change.key}`;
      const row = rows.get(row_id) ?? { table, key: change.key, changes: [] };
      row.changes.push(change);
      rows.set(row_id, row);
    }

    const ordered_rows = [...rows.values()].sort((first, second) => tables.indexOf(first.table) - tables.indexOf(second.table));
    const known_columns = new Map(tables.map((table): [Table, KnownColumns] => [table, { columns: synced_columns(database, table), map_columns: synced_map_columns(database, table) }]));
    let applied = 0;
    // A row the sender may not write is refused whole, and a new row pointing at one refused goes with it.
    const refused = new Set<string>();
    for (const row of ordered_rows) {
      // A secret never comes as an ordinary cell, whoever sends it; a device older than secrets sends it so and is refused.
      const holds_secret = row.changes.some((change) => secret_scope(row.table, row.key, change.column) !== null);
      const device_refuses = from !== undefined && !device_may_apply(database, row.table, row.key, row.changes, from);
      if (holds_secret || device_refuses || (check && !may_apply(database, row.table, row.key, row.changes, check, refused)) || (vet && !vet_takes(database, row.table, row.key, row.changes, vet))) {
        refused.add(`${row.table.name}\u0000${row.key}`);
        record_refusal(database, from ?? "", row.table.name, row.key);
        continue;
      }
      applied += apply_row_changes(database, row.table, known_columns.get(row.table)!, row.key, row.changes);
    }
    return applied;
  }

  // Applies secrets a peer sent sealed, each row only when the sender may set its Secrets scope here, else refused and recorded; the newest write wins.
  function apply_secrets(database: SqlDatabase, changes: SyncChange[], may_set: SecretGrant, sender: string): number {
    return in_sync_transaction(database, () => {
      const rows = new Map<string, { table: Table; key: string; changes: SyncChange[] }>();
      for (const change of changes) {
        const table = tables_by_name.get(change.table);
        if (!table || table.local_keys.includes(change.key)) continue;
        const row_id = `${change.table}\u0000${change.key}`;
        const row = rows.get(row_id) ?? { table, key: String(change.key), changes: [] };
        row.changes.push(change);
        rows.set(row_id, row);
      }
      let applied = 0;
      for (const row of rows.values()) {
        const scopes = row.changes.map((change) => secret_scope(row.table, row.key, change.column));
        // A secret about the sender is judged as this device holds its row, so a peer cannot point one at itself to set it.
        const about = about_in(row.table, read_row(database, row.table, row.key)).about;
        if (!scopes.every((scope) => scope !== null && may_set(scope, about)) || (row.table.device_writes_only && about !== sender)) {
          record_refusal(database, sender, row.table.name, row.key);
          continue;
        }
        // A secret column of a row not here yet waits for a resend, so its version is not recorded without its value.
        const whole = row.table.secret_keys !== undefined && Object.hasOwn(row.table.secret_keys, row.key);
        if (!whole && !read_row(database, row.table, row.key)) continue;
        applied += apply_row_changes(database, row.table, { columns: synced_columns(database, row.table), map_columns: synced_map_columns(database, row.table) }, row.key, row.changes);
      }
      return applied;
    });
  }

  // Whether the peer said it takes secrets sealed; the first time it does, a peer synced before is sent everything again, so it gets the secrets it missed.
  function heard_takes_secrets(database: SqlDatabase, device: string): boolean {
    const row = database.prepare("SELECT takes_secrets, sent_seq, received_seq FROM sync_peers WHERE device = ?").get(device) as { takes_secrets: number; sent_seq: number; received_seq: number } | undefined;
    if (!row || row.takes_secrets) return false;
    database.prepare("UPDATE sync_peers SET takes_secrets = 1 WHERE device = ?").run(device);
    const holds_secrets = collect_secrets(database, 0, read_state(database).last_seq, "", () => true).length > 0;
    if (!holds_secrets || (row.sent_seq === 0 && row.received_seq === 0)) return false;
    mark_peer_for_resend(database, device);
    return true;
  }

  function takes_secrets(database: SqlDatabase, device: string): boolean {
    const row = database.prepare("SELECT takes_secrets FROM sync_peers WHERE device = ?").get(device) as { takes_secrets: number } | undefined;
    return row?.takes_secrets === 1;
  }

  // Applies changes from another device as one transaction, given its sender only the rows it may write and the vetted rows their vet takes; returns how many were newer.
  // The sender, from the check, the vet or given alone, is held to the tables written only by their device; with none known they are not checked.
  function apply_changes(database: SqlDatabase, changes: SyncChange[], check?: ApplyCheck | null, vet?: (RowVet & { sender: string }) | null, sender?: string): number {
    return in_sync_transaction(database, () => apply_each_row(database, changes, check ?? undefined, vet ?? undefined, sender ?? vet?.sender));
  }

  // Makes this copy win over a peer's, as after a restore: every value here is stamped newer than any either copy holds, and each row or
  // map key only the other copy has is stamped as removed, so sending this copy's changes makes the other match it.
  function claim_everything(database: SqlDatabase, theirs: SyncChange[]): void {
    database.exec("BEGIN");
    try {
      const add_cell = database.prepare("INSERT OR IGNORE INTO sync_cells (table_name, row_key, column_name, ts, site, seq) VALUES (?, ?, ?, ?, '', 0)");
      const { device } = read_state(database);
      for (const change of theirs) {
        const table = tables_by_name.get(change.table);
        // A row only its device writes is never removed from the peer by a claim; its own device keeps it current.
        if (table?.device_writes_only && device) continue;
        const is_unstamped = table?.rows_never_change && change.column !== exists_column;
        if (table && !table.local_keys.includes(change.key) && !is_unstamped && secret_scope(table, change.key, change.column) === null) add_cell.run(change.table, change.key, change.column, change.ts);
      }
      const newest_here = (database.prepare("SELECT coalesce(max(ts), 0) AS ts FROM sync_cells").get() as { ts: number }).ts;
      const newest = Math.max(Date.now(), newest_here + 1, ...theirs.map((change) => change.ts + 1));
      database.exec("UPDATE sync_state SET last_seq = last_seq + 1");
      const others = tables.filter((table) => table.device_writes_only && device).map((table) => [table.name, table.device_column!] as const);
      // Only this device's own rows of such a table are claimed; the rest keep their versions, so their devices' next writes still win here.
      const unclaimed = others.map(([name, column]) => `(table_name = '${name}' AND row_key NOT IN (SELECT ${key_sql(tables_by_name.get(name)!, "row")} FROM "${name}" AS row WHERE row."${column}" IS ?))`);
      const keep_others = unclaimed.length === 0 ? "" : ` WHERE NOT (${unclaimed.join(" OR ")})`;
      database.prepare(`UPDATE sync_cells SET ts = ?, site = (SELECT site FROM sync_state), seq = (SELECT last_seq FROM sync_state)${keep_others}`).run(newest, ...others.map(() => device));
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    permission_scopes: options.permission_scopes,
    answer_cursor,
    note_sent,
    plan_withdrawals,
    pending_withdrawals,
    withdrawals_delivered,
    apply_withdrawals,
    ask_peers_again,
    asked_again,
    answered_again,
    cursor_is_current,
    catch_up_scope_moves,
    may_send_row,
    read_refusals,
    record_refusal,
    collect_secrets,
    apply_secrets,
    heard_takes_secrets,
    takes_secrets,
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
    collect_changes_page,
    changed_tables_since,
    changed_rows_since,
    collect_snapshot,
    apply_changes,
    claim_everything,
  };
}
