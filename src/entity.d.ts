import type { MethodSpec } from "./api_spec.ts";
import type { SqlDatabase } from "./sql.ts";
import type { SyncedTable } from "./sync_engine.ts";
export type FieldType = "text" | "markdown" | "number" | "money" | "boolean" | "date" | "link" | "choice";
export interface EntityField {
    type: FieldType;
    hint: string;
    label?: string;
    column?: string;
    writable?: boolean;
    nullable?: boolean;
    to?: string;
    must_exist?: boolean;
    options?: readonly string[];
    places?: number | ((database: SqlDatabase) => number);
    title?: boolean;
}
export declare function column_sql(field: EntityField): string;
export type EntityCall = "list" | "get" | "add" | "update" | "remove";
export interface EntityOptions<Fields extends Record<string, EntityField>> {
    name: string;
    plural: string;
    label: string;
    table: string;
    fields: Fields;
    add_with: readonly (keyof Fields & string)[];
    order: string;
    history?: boolean;
    aliases?: Record<string, EntityCall>;
}
export type EntityRecord<Fields extends Record<string, EntityField>> = {
    id: string;
} & {
    [Key in keyof Fields]: Fields[Key]["type"] extends "number" | "money" | "boolean" ? number : Fields[Key]["nullable"] extends true ? string | null : string;
};
type Method = (database: SqlDatabase, ...args: never[]) => unknown;
export declare function define_entity<const Fields extends Record<string, EntityField>>(options: EntityOptions<Fields>): {
    name: string;
    plural: string;
    label: string;
    table: string;
    fields: Fields;
    keys: (keyof Fields & string)[];
    label_of: (key: string) => string;
    create_sql: string;
    schema_problems: (database: SqlDatabase) => string[];
    call_names: Record<EntityCall, string>;
    methods: Record<string, Method>;
    api: Record<string, MethodSpec>;
    synced_table: SyncedTable;
    history: {
        schema: string;
        synced_table: SyncedTable;
        install: (database: SqlDatabase) => void;
        drop_triggers: (database: SqlDatabase) => void;
        forget_touched: (database: SqlDatabase) => void;
        record: (database: SqlDatabase, restored_from?: Map<string, string>) => void;
        prune: (database: SqlDatabase, cutoff: string) => void;
        read_versions: (database: SqlDatabase, item_id: string) => import("./history.ts").Version<EntityRecord<Fields>>[];
        read_recent: (database: SqlDatabase, limit: number) => import("./history.ts").Version<EntityRecord<Fields>>[];
        read_changed_since: (database: SqlDatabase, since: string, limit: number) => import("./history.ts").Version<EntityRecord<Fields>>[];
        restore: (database: SqlDatabase, version_id: string) => void;
    } | null;
    title_of: (row: EntityRecord<Fields>) => string;
};
export type Entity = ReturnType<typeof define_entity>;
export declare function entity_migration(before: Pick<Entity, "table" | "fields">, after: Pick<Entity, "table" | "fields">): string;
export {};
