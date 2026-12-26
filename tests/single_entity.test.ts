import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { conformance_findings, item_findings, read_only_findings } from "../src/app/conformance.ts";
import { define_app } from "../src/app/define.ts";
import { single_entity_feature } from "../src/app/single_entity.ts";

const pad = single_entity_feature({
  name: "pad",
  label: "Pad",
  table: "pads",
  fields: { text: { type: "markdown", hint: "What the pad says." }, due: { type: "date", nullable: true, hint: "A day." } },
  text_field: "text",
  migrations: ["CREATE TABLE pads (id TEXT PRIMARY KEY, text TEXT NOT NULL DEFAULT '', due TEXT)"],
  link_scheme: "x-pad",
});

const app = define_app({
  id: "x-pad",
  name: "X-Pad",
  env_prefix: "X_PAD",
  version: "0.1.0",
  summary: "Serves X-Pad.",
  instructions: "One pad.",
  data_name: "pad",
  database_file: "pad.db",
  backup_prefix: "pad",
  ports: { server: 7830, peer: 27831 },
  server_example: "https://pad.example.org",
  link_scheme: "x-pad",
  features: [pad],
});

function open() {
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  return { database, calls: app.bind_methods(() => database, () => undefined) };
}

const summaries = (calls: ReturnType<typeof open>["calls"]) => calls.list_item_history("pad", "pad").map((version) => version.summary);
const minute = 60_000;

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-12-26T10:00:00Z") }));
afterEach(() => void vi.useRealTimers());

describe("the record", () => {
  it("reads as empty with no row until the first change, so a new device has nothing to sync over a filled one", () => {
    const { database, calls } = open();
    expect(pad.schema_problems(database)).toEqual([]);
    expect(calls.get_pad()).toEqual({ id: "pad", text: "", due: null });
    expect(database.prepare("SELECT count(*) AS count FROM pads").get()).toEqual({ count: 0 });
  });

  it("changes only the fields given, in one row", () => {
    const { database, calls } = open();
    calls.update_pad({ text: "Milk", due: "2026-12-27" });
    calls.update_pad({ text: "Milk and eggs" });
    expect(calls.get_pad()).toEqual({ id: "pad", text: "Milk and eggs", due: "2026-12-27" });
    expect(database.prepare("SELECT count(*) AS count FROM pads").get()).toEqual({ count: 1 });
  });

  it("refuses a required field, which an unfilled record could not have", () => {
    expect(() => single_entity_feature({ name: "pad", label: "Pad", table: "pads", fields: { text: { type: "text", required: true, hint: "Text." } }, text_field: "text", migrations: [], link_scheme: "x-pad" })).toThrow("cannot be required");
  });
});

describe("its history", () => {
  it("folds typing, wherever in the text, into one version for a while", () => {
    const { calls } = open();
    for (const text of ["ad", "abd", "abcd", "abcde"]) {
      calls.update_pad({ text });
      vi.advanceTimersByTime(1000);
    }
    expect(summaries(calls)).toEqual(["abcde", "ad"]);
    vi.advanceTimersByTime(5 * minute);
    calls.update_pad({ text: "abcdef" });
    expect(summaries(calls)).toEqual(["abcdef", "abcde", "ad"]);
  });

  it("keeps text that was cleared, and restores it", () => {
    const { calls } = open();
    for (const text of ["a", "a long note", ""]) {
      calls.update_pad({ text });
      vi.advanceTimersByTime(1000);
    }
    const lost = calls.list_item_history("pad", "pad")[1]!;
    expect(lost.summary).toBe("a long note");
    calls.restore_item_version("pad", lost.id);
    expect(calls.get_pad().text).toBe("a long note");
  });
});

describe("its item calls", () => {
  it("finds it by its words and gives its text", async () => {
    const { calls } = open();
    calls.update_pad({ text: "Call the **dentist**" });
    expect(await calls.search_items("DENTIST call")).toMatchObject([{ id: "pad", link: "x-pad://pad/pad" }]);
    expect(await calls.search_items("plumber")).toEqual([]);
    expect(await calls.get_item_texts(["pad"])).toMatchObject([{ text: "Call the **dentist**", format: "markdown" }]);
  });

  it("meets the Application Standard", async () => {
    vi.useRealTimers();
    const seed = (calls: object) => (calls as { update_pad: (changes: object) => void }).update_pad({ text: "Milk" });
    expect([...conformance_findings(app), ...(await read_only_findings(app, { seed })), ...(await item_findings(app, { seed }))]).toEqual([]);
  });
});
