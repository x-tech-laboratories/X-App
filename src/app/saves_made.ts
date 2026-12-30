// The saves this store has made, by the id a page gave each, so one that arrives again, or whose answer was lost, is
// known for what it is whatever the text has become since. It is this store's own and never syncs: a page asks the one
// it sent the save to.

import type { SqlDatabase } from "../sql.ts";

// ── Table ────────────────────────────────────────────────────────────────────

// Hours of typing without a pause; an id forgotten only means that the person is asked.
export const most_saves_remembered = 10_000;

// Made when the store opens, as the history's tables are, so no app needs a migration for it.
export function install_saves_made(database: SqlDatabase): void {
  database.exec("CREATE TABLE IF NOT EXISTS saves_made (number INTEGER PRIMARY KEY, save_id TEXT NOT NULL UNIQUE, change_hash TEXT NOT NULL)");
}

// The hash of the change saved under the id, or null when none was.
export function save_made(database: SqlDatabase, save_id: string): string | null {
  return (database.prepare("SELECT change_hash FROM saves_made WHERE save_id = ?").get(save_id) as { change_hash: string } | undefined)?.change_hash ?? null;
}

// Called in the transaction that makes the save.
export function note_save_made(database: SqlDatabase, save_id: string, change_hash: string): void {
  database.prepare("INSERT INTO saves_made (save_id, change_hash) VALUES (?, ?)").run(save_id, change_hash);
  database.prepare("DELETE FROM saves_made WHERE number <= (SELECT max(number) FROM saves_made) - ?").run(most_saves_remembered);
}
