import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { tidy_database } from "../src/sql.ts";

// ============================================================================
// Helpers
// ============================================================================

function open_file(): { database: DatabaseSync; path: string } {
  const path = join(mkdtempSync(join(tmpdir(), "x-app-tidy-")), "data.db");
  const database = new DatabaseSync(path);
  database.exec("PRAGMA journal_mode = WAL; CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
  const add = database.prepare("INSERT INTO notes (body) VALUES (?)");
  for (let row = 0; row < 2000; row += 1) add.run("x".repeat(500));
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  return { database, path };
}

function free_pages(database: DatabaseSync): number {
  return (database.prepare("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count;
}

// ============================================================================
// Tidying
// ============================================================================

describe("tidy database", () => {
  it("leaves a file with little empty space as it is", () => {
    const { database } = open_file();
    database.exec("DELETE FROM notes WHERE id <= 10");

    expect(tidy_database(database)).toBe(false);
    expect(free_pages(database)).toBeGreaterThanOrEqual(0);
  });

  it("rewrites a file a large clean-up left mostly empty, and empties the write-ahead log", () => {
    const { database, path } = open_file();
    database.exec("DELETE FROM notes WHERE id > 200; PRAGMA wal_checkpoint(TRUNCATE)");
    const size_before = statSync(path).size;
    expect(free_pages(database)).toBeGreaterThan(0);

    expect(tidy_database(database)).toBe(true);
    expect(free_pages(database)).toBe(0);
    expect(statSync(path).size).toBeLessThan(size_before);
    expect(statSync(`${path}-wal`).size).toBe(0);
    expect((database.prepare("SELECT count(*) AS count FROM notes").get() as { count: number }).count).toBe(200);
  });

  it("waits for next time when another connection is writing", () => {
    const { database, path } = open_file();
    database.exec("DELETE FROM notes WHERE id > 200");
    const writer = new DatabaseSync(path);
    writer.exec("BEGIN IMMEDIATE");

    expect(tidy_database(database)).toBe(false);
    writer.exec("COMMIT");
    expect(tidy_database(database)).toBe(true);
  });

  it("takes its own share of empty space", () => {
    const { database } = open_file();
    database.exec("DELETE FROM notes WHERE id <= 10");

    expect(tidy_database(database, { free_share: 0 })).toBe(true);
  });
});
