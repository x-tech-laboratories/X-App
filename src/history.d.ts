import type { SqlDatabase } from "./sql.ts";
import type { SyncedTable } from "./sync_engine.ts";
export interface HistoryWatch {
    table: string;
    item_columns?: readonly string[];
    item_lookup?: (row: "NEW" | "OLD") => string;
}
export interface HistoryOptions<Snapshot> {
    name: string;
    item_table: string;
    item_key?: string;
    item_column?: string;
    watches: readonly HistoryWatch[];
    read: (database: SqlDatabase, item_id: string) => Snapshot | null;
    apply: (database: SqlDatabase, item_id: string, snapshot: Snapshot) => void;
    is_same?: (first: Snapshot, second: Snapshot) => boolean;
    created_at?: (snapshot: Snapshot) => string;
    parent_of?: (snapshot: Snapshot) => string | null;
    site?: (database: SqlDatabase) => string;
}
export type VersionKind = "first_seen" | "created" | "edited" | "deleted" | "restored";
export interface Version<Snapshot> {
    id: string;
    item_id: string;
    changed_at: string;
    kind: VersionKind;
    origin: "here" | "elsewhere";
    restored_from: string | null;
    snapshot: Snapshot;
    previous: Snapshot | null;
}
export type History<Snapshot> = ReturnType<typeof create_history<Snapshot>>;
export declare function create_history<Snapshot>(options: HistoryOptions<Snapshot>): {
    schema: string;
    synced_table: SyncedTable;
    install: (database: SqlDatabase) => void;
    drop_triggers: (database: SqlDatabase) => void;
    forget_touched: (database: SqlDatabase) => void;
    record: (database: SqlDatabase, restored_from?: Map<string, string>) => void;
    prune: (database: SqlDatabase, cutoff: string) => void;
    read_versions: (database: SqlDatabase, item_id: string) => Version<Snapshot>[];
    read_recent: (database: SqlDatabase, limit: number) => Version<Snapshot>[];
    read_changed_since: (database: SqlDatabase, since: string, limit: number) => Version<Snapshot>[];
    restore: (database: SqlDatabase, version_id: string) => void;
};
export interface HistoryMethods<Snapshot> {
    list_versions: (item_id: string) => Version<Snapshot>[];
    list_recent_versions: (limit: number) => Version<Snapshot>[];
    restore_version: (version_id: string) => void;
}
export declare const history_method_names: readonly ["list_versions", "list_recent_versions", "restore_version"];
export declare function history_methods<Snapshot>(history: History<Snapshot>, database: () => SqlDatabase): HistoryMethods<Snapshot>;
