import { DatabaseSync } from "node:sqlite";

import { args_in_order, by_name, input_schema, openapi_document, type MethodSpec } from "../src/api_spec.ts";
import { most_saves_remembered, note_save_made, save_made } from "../src/app/saves_made.ts";
import { text_hash } from "../src/text_index.ts";
import { is_typed_on_unknown, refused_over } from "../src/typed_on.ts";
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

describe("a save of words typed on a text named", () => {
  const on = (...texts: string[]) => texts.map(text_hash);

  it("is made only over one of the texts it was typed on", () => {
    const { calls } = open();
    calls.update_pad({ text: "start" });
    calls.update_pad({ text: "start typed" }, on("other", "start"));
    expect(calls.get_pad().text).toBe("start typed");
    expect(() => calls.update_pad({ text: "start more" }, on("start"))).toThrow("Pad has changed since these words were typed");
    expect(calls.get_pad().text).toBe("start typed");
    calls.update_pad({ text: "start more" });
    expect(calls.get_pad().text).toBe("start more");
  });

  it("changes nothing, and is no refusal, once that very save was made, whatever the text and its history are since", () => {
    const { calls } = open();
    calls.update_pad({ text: "start" });
    calls.update_pad({ text: "start typed" }, null, "first");
    calls.update_pad({ text: "start typed on" }, on("start typed"), "second");
    calls.update_pad({ text: "phone start typed on" });
    expect(summaries(calls)).not.toContain("start typed");
    calls.update_pad({ text: "start typed" }, on("start"), "first");
    calls.update_pad({ text: "start typed on" }, on("start"), "second");
    expect(calls.get_pad().text).toBe("phone start typed on");
  });

  it("is not made again though the text was put back to the one it was typed on", () => {
    const { calls } = open();
    calls.update_pad({ text: "A" });
    calls.update_pad({ text: "A W" }, on("A"), "i1");
    calls.update_pad({ text: "A" });
    calls.update_pad({ text: "A W" }, on("A"), "i1");
    calls.update_pad({ text: "A W" }, null, "i1");
    expect(calls.get_pad().text).toBe("A");
  });

  it("is refused as a bad request under an id that was given to another change", () => {
    const { calls } = open();
    calls.update_pad({ text: "A" }, null, "i1");
    for (const [changes, typed_on] of [[{ text: "B" }, null], [{ text: "B" }, on("A")], [{ text: "A", due: "2026-12-27" }, null]] as const) {
      expect(() => calls.update_pad(changes, typed_on, "i1")).toThrow(expect.objectContaining({ statusCode: 400, message: "save_id was given to another change already." }));
    }
    expect(calls.get_pad()).toMatchObject({ text: "A", due: null });
  });

  it("says over which text it was refused, and may use the same id once it names that one", () => {
    const { calls } = open();
    calls.update_pad({ text: "from the phone" });
    let refusal: unknown;
    try {
      calls.update_pad({ text: "typed" }, on("start"), "i1");
    } catch (error) {
      refusal = error;
    }
    expect(refused_over(refusal)).toBe(text_hash("from the phone"));
    expect(refused_over(new Error("offline (now 12ab)"))).toBeNull();
    calls.update_pad({ text: "typed" }, [refused_over(refusal)!], "i1");
    expect(calls.get_pad().text).toBe("typed");
  });

  it("is not made again when its first try arrives late, after newer ones", () => {
    const { calls } = open();
    calls.update_pad({ text: "start typed" }, on(""), "first");
    calls.update_pad({ text: "start typed more" }, null, "second");
    calls.update_pad({ text: "start typed" }, null, "first");
    expect(calls.get_pad().text).toBe("start typed more");
  });

  it.each([
    ["the other text holds the same words", ["Call the dentist"], "Call the dentist not Sam", "Call the dentist but not on Friday, ask Sam"],
    ["they took a word away, which gave a text the record once had", ["milk", "milk eggs"], "milk", "milk eggs bread"],
    ["the text they were typed on was folded away", ["list", "list milk eggs"], "list milk", "list milk eggs bread"],
  ])("is refused when the record never had them, though %s", (_, earlier, words, elsewhere) => {
    const { calls } = open();
    for (const [number, text] of earlier.entries()) calls.update_pad({ text }, null, String(number));
    calls.update_pad({ text: elsewhere });
    expect(() => calls.update_pad({ text: words }, on(earlier.at(-1)!), "typed since")).toThrow(expect.objectContaining({ statusCode: 409 }));
    expect(calls.get_pad().text).toBe(elsewhere);
  });

  it("is made and remembered together, or not at all", () => {
    const { database, calls } = open();
    calls.update_pad({ text: "start" });
    database.exec("DROP TABLE saves_made");
    expect(() => calls.update_pad({ text: "typed" }, on("start"), "first")).toThrow("saves_made");
    expect(calls.get_pad().text).toBe("start");
  });

  it("is refused when no text is named, unless the record has the words already", () => {
    const { calls } = open();
    calls.update_pad({ text: "start" });
    expect(() => calls.update_pad({ text: "typed" }, [])).toThrow("has changed since");
    expect(() => calls.update_pad({ text: "start" }, [])).not.toThrow();
  });

  it("changes the other fields given though the record has the words already, and writes nothing without any", () => {
    const { database, calls } = open();
    calls.update_pad({ text: "" }, on("other"), "nothing new");
    expect(database.prepare("SELECT count(*) AS count FROM pads").get()).toEqual({ count: 0 });
    calls.update_pad({ text: "start" });
    calls.update_pad({ text: "start", due: "2026-12-27" }, on("other"));
    expect(calls.get_pad()).toMatchObject({ text: "start", due: "2026-12-27" });
  });

  it.each([
    ["no text", {}, on("start"), undefined, "typed_on needs the text"],
    ["a text that is a number", { text: 5 }, on("start"), undefined, "typed_on needs the text"],
    ["a typed_on that is a number", { text: "a" }, 5, undefined, "typed_on is a list"],
    ["a typed_on that is an object", { text: "a" }, { hash: 1 }, undefined, "typed_on is a list"],
    ["a typed_on that is a string", { text: "a" }, text_hash("start"), undefined, "typed_on is a list"],
    ["a typed_on of numbers", { text: "a" }, [1], undefined, "typed_on is a list"],
    ["a save_id that is a number", { text: "a" }, undefined, 5, "save_id is a text"],
    ["an empty save_id", { text: "a" }, undefined, "", "save_id is a text"],
    ["a save_id that is too long", { text: "a" }, undefined, "i".repeat(101), "save_id is a text"],
  ])("is refused as a bad request with %s", (_, changes, typed_on, save_id, message) => {
    const { calls } = open();
    const update = calls.update_pad as unknown as (...args: unknown[]) => void;
    expect(() => update(changes, typed_on, save_id)).toThrow(expect.objectContaining({ statusCode: 400, message: expect.stringContaining(message) }));
    expect(calls.get_pad().text).toBe("");
  });

  it("is described with its two arguments as ones that may be left out", () => {
    expect((app.api_spec.update_pad as MethodSpec).params!.map(({ name, optional }) => [name, optional ?? false])).toEqual([["changes", false], ["typed_on", true], ["save_id", true]]);
  });

  it("offers neither argument to programs, which could not tell what they are for", () => {
    const spec = app.api_spec.update_pad as MethodSpec;
    expect(Object.keys(input_schema(spec).properties as object)).toEqual(["changes"]);
    const document = openapi_document({ update_pad: spec }, { title: "Pad", version: "1.0.0", path_of: (method) => method, is_read_only: () => false });
    expect(JSON.stringify(document)).not.toMatch(/typed_on|save_id/);
  });

  it("is refused by a server older than typed_on when it is given by name", () => {
    const older = { params: (app.api_spec.update_pad as MethodSpec).params!.slice(0, 1) };
    let refusal: unknown;
    try {
      args_in_order(older, [by_name({ changes: { text: "a" }, typed_on: [], save_id: "1" })]);
    } catch (error) {
      refusal = error;
    }
    expect(is_typed_on_unknown(refusal)).toBe(true);
    expect(is_typed_on_unknown(new Error("unknown argument sets"))).toBe(false);
  });

  it("remembers the latest saves made, whichever connection asks, and no more than it says", () => {
    const { database } = open();
    for (let number = 0; number <= most_saves_remembered; number += 1) note_save_made(database, `save ${number}`, "hash");
    expect(save_made(database, "save 0")).toBeNull();
    expect(save_made(database, "save 1")).toBe("hash");
    app.open_store(database);
    expect(save_made(database, `save ${most_saves_remembered}`)).toBe("hash");
    expect(pad.tables.map((table) => table.name)).not.toContain("saves_made");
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
