import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { data_change_text } from "../src/app/server.ts";
import { data_change_of } from "../src/sync_protocol.ts";
import { sample_app } from "./app/sample_app.ts";

// ============================================================================
// Reading a change
// ============================================================================

describe("data change", () => {
  it("reads the tables a change names, and anything else as a change to anything", () => {
    expect(data_change_of(JSON.stringify({ tables: ["notes", "settings"] }))).toEqual({ tables: ["notes", "settings"] });
    expect(data_change_of("null")).toBeNull();
    expect(data_change_of("")).toBeNull();
    expect(data_change_of(JSON.stringify({ tables: [1] }))).toBeNull();
  });

  it("writes the tables changed since the last event, and nothing once the database is closed", () => {
    const database = new DatabaseSync(":memory:");
    sample_app.open_store(database);
    const text = data_change_text(sample_app, () => database);

    expect(text()).toBe("null");
    database.exec("INSERT INTO notes (id, title) VALUES ('n1', 'Groceries')");
    expect(data_change_of(text())?.tables).toContain("notes");

    database.close();
    expect(text()).toBe("");
  });
});
