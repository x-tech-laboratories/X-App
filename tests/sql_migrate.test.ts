import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { migrate, type SqlDatabase } from "../src/sql.ts";

// ============================================================================
// Migrations
// ============================================================================

describe("migrate", () => {
  it("runs a step of code in its own transaction, once, beside scripts and statement lists", () => {
    const database = new DatabaseSync(":memory:");
    let runs = 0;
    const steps = [
      "CREATE TABLE notes (title TEXT)",
      ["INSERT INTO notes VALUES ('a')", "INSERT INTO notes VALUES ('b')"],
      (connection: SqlDatabase) => {
        runs++;
        connection.exec("UPDATE notes SET title = upper(title)");
      },
    ];
    migrate(database, steps, { owner: "notes" });
    migrate(database, steps, { owner: "notes" });

    expect(runs).toBe(1);
    expect(database.prepare("SELECT title FROM notes ORDER BY title").all().map((row) => (row as { title: string }).title)).toEqual(["A", "B"]);
  });

  it("leaves the version where it was when a step of code fails", () => {
    const database = new DatabaseSync(":memory:");
    const failing = () => {
      throw new Error("no");
    };
    expect(() => migrate(database, ["CREATE TABLE notes (title TEXT)", failing])).toThrow("no");
    expect((database.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(1);
  });
});
