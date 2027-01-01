// A manifest's records as Drizzle tables, from which drizzle-kit writes the app's migrations (see app_build's db).

// ── Imports ──────────────────────────────────────────────────────────────────

import { index, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";

import { drizzle_table } from "../entity_drizzle.ts";
import type { Manifest } from "./manifest.ts";
import { kept_entities } from "./manifest_app.ts";

// ── Tables ───────────────────────────────────────────────────────────────────

type AnyTable = ReturnType<typeof drizzle_table>;

// Each record's table by its name in the database; a link that cascades points at the table it names.
export function entity_tables(manifest: Pick<Manifest, "entities">): Record<string, AnyTable> {
  const tables: Record<string, AnyTable> = {};
  for (const { name, table, fields, indexes, key } of kept_entities(manifest)) {
    const references = Object.fromEntries(
      Object.entries(fields)
        .filter(([, field]) => field.on_delete === "cascade")
        .map(([key, field]) => [key, (): AnySQLiteColumn => {
          const target = tables[field.to ?? ""];
          if (!target) throw new Error(`${name}.${key} points at the table ${field.to ?? "it does not name"}, which none of the entities keeps.`);
          return target.id as unknown as AnySQLiteColumn;
        }]),
    );
    const index_entries = Object.entries(indexes ?? {});
    const extra = index_entries.length
      ? (built: Record<string, AnySQLiteColumn>) =>
          index_entries.map(([index_name, columns]) => {
            const cols = columns.map((column) => {
              const target = built[column];
              if (!target) throw new Error(`${name} index ${index_name} names ${column}, which is not one of its fields.`);
              return target;
            });
            if (cols.length === 0) throw new Error(`${name} index ${index_name} names no columns.`);
            return index(index_name).on(cols[0]!, ...cols.slice(1));
          })
      : undefined;
    tables[table] = drizzle_table({ table, fields, ...(key ? { key } : {}) }, { references, extra }) as AnyTable;
  }
  return tables;
}
