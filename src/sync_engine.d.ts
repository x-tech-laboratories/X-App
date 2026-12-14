import type { SqlDatabase } from "./sql.ts";
import type { SyncChange } from "./sync_protocol.ts";
export interface SyncedTable {
    name: string;
    key_columns: string[];
    local_columns?: string[];
    local_keys?: readonly string[];
    map_columns?: string[];
    rows_never_change?: boolean;
}
export interface SyncEngineOptions {
    tables: SyncedTable[];
    after_apply?: (database: SqlDatabase) => void;
}
export interface SyncStateRow {
    site: string;
    generation: string;
    device: string;
    claim_generation: string;
    last_seq: number;
}
export interface SyncPeerRow {
    device: string;
    site: string;
    generation: string;
    received_seq: number;
    sent_seq: number;
    claimed: string;
}
export interface CollectedChanges {
    changes: SyncChange[];
    up_to_seq: number;
}
export type SyncEngine = ReturnType<typeof create_sync_engine>;
export declare const sync_schema_sql = "\n  CREATE TABLE IF NOT EXISTS sync_state (\n    id INTEGER PRIMARY KEY CHECK (id = 1),\n    site TEXT NOT NULL,\n    generation TEXT NOT NULL,\n    device TEXT NOT NULL DEFAULT '',\n    claim_generation TEXT NOT NULL DEFAULT '',\n    last_seq INTEGER NOT NULL DEFAULT 0,\n    is_applying INTEGER NOT NULL DEFAULT 0\n  );\n  INSERT OR IGNORE INTO sync_state (id, site, generation) VALUES (1, lower(hex(randomblob(16))), lower(hex(randomblob(16))));\n  CREATE TABLE IF NOT EXISTS sync_cells (\n    table_name TEXT NOT NULL,\n    row_key TEXT NOT NULL,\n    column_name TEXT NOT NULL,\n    ts INTEGER NOT NULL,\n    site TEXT NOT NULL,\n    seq INTEGER NOT NULL,\n    PRIMARY KEY (table_name, row_key, column_name)\n  ) WITHOUT ROWID;\n  CREATE INDEX IF NOT EXISTS sync_cells_by_seq ON sync_cells (seq);\n  CREATE TABLE IF NOT EXISTS sync_peers (\n    device TEXT PRIMARY KEY,\n    site TEXT NOT NULL DEFAULT '',\n    generation TEXT NOT NULL DEFAULT '',\n    received_seq INTEGER NOT NULL DEFAULT 0,\n    sent_seq INTEGER NOT NULL DEFAULT 0,\n    claimed TEXT NOT NULL DEFAULT ''\n  ) WITHOUT ROWID;";
export declare function create_sync_engine(options: SyncEngineOptions): {
    install: (database: SqlDatabase) => void;
    drop_triggers: (database: SqlDatabase) => void;
    stamp_existing_rows: (database: SqlDatabase, table_name: string) => void;
    read_state: (database: SqlDatabase) => SyncStateRow;
    write_state: (database: SqlDatabase, changes: Partial<Omit<SyncStateRow, "last_seq">>) => void;
    claim_for_device: (database: SqlDatabase, device: string) => void;
    forget_history: (database: SqlDatabase) => void;
    needs_claim: (database: SqlDatabase, device: string) => boolean;
    read_peer: (database: SqlDatabase, device: string) => SyncPeerRow;
    write_peer: (database: SqlDatabase, device: string, changes: Partial<Omit<SyncPeerRow, "device">>) => void;
    remove_peer: (database: SqlDatabase, device: string) => void;
    has_unsent_changes: (database: SqlDatabase, device: string) => boolean;
    count_unsent_rows: (database: SqlDatabase, devices: readonly string[]) => number;
    collect_changes_since: (database: SqlDatabase, cursor: number, except_site: string) => CollectedChanges;
    changed_tables_since: (database: SqlDatabase, cursor: number) => {
        tables: string[];
        up_to_seq: number;
    };
    collect_snapshot: (database: SqlDatabase) => CollectedChanges;
    apply_changes: (database: SqlDatabase, changes: SyncChange[]) => number;
    claim_everything: (database: SqlDatabase, theirs: SyncChange[]) => void;
};
