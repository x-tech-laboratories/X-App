// A manifest's records as Drizzle tables, from which drizzle-kit writes the app's migrations (see app_build's db).

// ── Imports ──────────────────────────────────────────────────────────────────

import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

import { drizzle_table } from "../entity_drizzle.ts";
import type { Manifest } from "./manifest.ts";
import { kept_records } from "./manifest_app.ts";

// ── Tables ───────────────────────────────────────────────────────────────────

type AnyTable = ReturnType<typeof drizzle_table>;

// Each record's table by its name in the database; a link that cascades points at the table it names.
export function record_tables(manifest: Pick<Manifest, "records">): Record<string, AnyTable> {
  const tables: Record<string, AnyTable> = {};
  for (const { name, table, fields } of kept_records(manifest)) {
    const references = Object.fromEntries(
      Object.entries(fields)
        .filter(([, field]) => field.on_delete === "cascade")
        .map(([key, field]) => [key, (): AnySQLiteColumn => {
          const target = tables[field.to ?? ""];
          if (!target) throw new Error(`${name}.${key} points at the table ${field.to ?? "it does not name"}, which none of the records keeps.`);
          return target.id as unknown as AnySQLiteColumn;
        }]),
    );
    tables[table] = drizzle_table({ table, fields }, { references });
  }
  return tables;
}
