// What an entity asks for by name: text cleaned and never empty, a creation time, real values read back, and a missing id refused.

import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { define_entity, type EntityField } from "../src/entity.ts";
import type { SqlDatabase } from "../src/sql.ts";

// ── The entities ─────────────────────────────────────────────────────────────

const tag_group = define_entity({
  name: "tag_group",
  plural: "tag_groups",
  label: "Tag group",
  table: "tag_groups",
  fields: {
    name: { type: "text", required: true, not_blank: true, title: true, hint: "What the group is called." },
    is_rule: { type: "boolean", parsed: true, hint: "Whether its tags are given by rules." },
    is_single_choice: { type: "boolean", parsed: true, hint: "Whether a thing takes only one of its tags." },
    position: { type: "integer", writable: false, hint: "Its place among the groups." },
    created_at: { type: "text", required: true, created: true, hint: "When it was added." },
  },
  add_with: ["name", "is_rule", "is_single_choice"],
  order: "position",
  must_exist: true,
});

const tag = define_entity({
  name: "tag",
  plural: "tags",
  label: "Tag",
  table: "tags",
  fields: {
    group_id: { type: "link", to: "tag_groups", on_delete: "cascade", must_exist: true, hint: "The group it is in." },
    parent_id: { type: "link", to: "tags", nullable: true, tree: true, hint: "The tag it sits under." },
    name: { type: "text", required: true, not_blank: true, title: true, hint: "What the tag is called." },
    rule: { type: "json", nullable: true, parsed: true, hint: "The rule that gives the tag, when it has one." },
    position: { type: "integer", writable: false, hint: "Its place among the tags beside it." },
    created_at: { type: "text", required: true, created: true, hint: "When it was added." },
  },
  add_with: ["group_id", "name", "parent_id", "rule"],
  order: "position",
  must_exist: true,
});

const plain_fields = {
  title: { type: "text", title: true, hint: "What it is called." },
  done: { type: "boolean", hint: "Whether it is done." },
  data: { type: "json", hint: "What it holds." },
} satisfies Record<string, EntityField>;

const plain = define_entity({ name: "item", plural: "items", label: "Item", table: "items", fields: plain_fields, add_with: ["title"], order: "id" });

function open(): SqlDatabase {
  const database = new DatabaseSync(":memory:");
  database.exec(`PRAGMA foreign_keys = ON; ${tag_group.create_sql}; ${tag.create_sql}; ${plain.create_sql}`);
  return database;
}

const groups = tag_group.methods;
const tags = tag.methods;
const items = plain.methods;

// ── Tests ────────────────────────────────────────────────────────────────────

describe("an entity's table", () => {
  it("is the same SQL whatever the entity asks of its calls", () => {
    expect(tag_group.create_sql).toBe("CREATE TABLE tag_groups (\n  id TEXT PRIMARY KEY,\n  name TEXT NOT NULL,\n  is_rule INTEGER NOT NULL DEFAULT 0,\n  is_single_choice INTEGER NOT NULL DEFAULT 0,\n  position INTEGER NOT NULL DEFAULT 0,\n  created_at TEXT NOT NULL\n)");
    expect(tag.create_sql).toContain("  rule TEXT,\n");
  });
});

describe("a text field with not_blank", () => {
  it("is trimmed and refused when empty, by add_ and update_", () => {
    const database = open();

    const id = groups.add_tag_group(database, "  Work  ", false, false);

    expect(groups.get_tag_group(database, id).name).toBe("Work");
    expect(() => groups.add_tag_group(database, "   ", false, false)).toThrow("Name cannot be empty");
    expect(() => groups.update_tag_group(database, id, { name: " " })).toThrow("Name cannot be empty");
    groups.update_tag_group(database, id, { name: " Home\n" });
    expect(groups.get_tag_group(database, id).name).toBe("Home");
    expect(groups.list_tag_groups(database)).toHaveLength(1);
  });

  it("leaves the text of any other field as it was given", () => {
    const database = open();

    const id = items.add_item(database, "  ");
    items.update_item(database, id, { title: "" });

    expect(items.get_item(database, id).title).toBe("");
  });

  it("must be taken by add_ when the field would otherwise be added empty", () => {
    const entity = (name: EntityField, add_with: ("name" | "day")[]) => define_entity({ name: "note", plural: "notes", label: "Note", table: "notes", fields: { name, day: { type: "date", nullable: true, hint: "Its day." } }, add_with, order: "id" });
    const hint = "What it is called.";

    expect(() => entity({ type: "text", not_blank: true, hint }, ["day"])).toThrow("add_note must take name, which is not_blank: true and would be added empty");
    expect(() => entity({ type: "text", not_blank: true, hint }, ["name"])).not.toThrow();
    expect(() => entity({ type: "text", not_blank: true, nullable: true, hint }, ["day"])).not.toThrow();
    expect(() => entity({ type: "text", not_blank: true, default: "New", hint }, ["day"])).not.toThrow();
  });

  it("is only for text", () => {
    expect(() => define_entity({ name: "count", plural: "counts", label: "Count", table: "counts", fields: { size: { type: "integer", not_blank: true, hint: "How many." } }, add_with: [], order: "id" })).toThrow("count's size is not_blank: true, so it must be text or markdown.");
  });
});

describe("an entity with must_exist", () => {
  it("refuses to change or remove an id no record has", () => {
    const database = open();

    expect(() => groups.update_tag_group(database, "zz", { name: "Work" })).toThrow("No tag group zz");
    expect(() => groups.update_tag_group(database, "zz", {})).toThrow("No tag group zz");
    expect(() => groups.remove_tag_group(database, "zz")).toThrow("No tag group zz");
    expect(() => tags.update_tag(database, "zz", { name: "Urgent" })).toThrow("No tag zz");
    expect(() => tags.remove_tag(database, "zz")).toThrow("No tag zz");
  });

  it("changes and removes one that is there", () => {
    const database = open();
    const id = groups.add_tag_group(database, "Work", false, false);

    groups.update_tag_group(database, id, { is_single_choice: true });
    expect(groups.get_tag_group(database, id).is_single_choice).toBe(true);
    groups.remove_tag_group(database, id);

    expect(groups.list_tag_groups(database)).toEqual([]);
  });

  it("is not asked of any other entity, which does nothing for such an id", () => {
    const database = open();

    items.update_item(database, "zz", { title: "Milk" });
    items.remove_item(database, "zz");

    expect(items.list_items(database)).toEqual([]);
  });
});

describe("a text field with created", () => {
  it("is set by add_ to the time it runs, and update_ refuses it", () => {
    const database = open();
    const before = new Date().toISOString();

    const id = groups.add_tag_group(database, "Work", false, false);

    const { created_at } = groups.get_tag_group(database, id);
    expect(created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(created_at >= before && created_at <= new Date().toISOString()).toBe(true);
    // @ts-expect-error -- update_ takes no field that add_ sets itself
    expect(() => groups.update_tag_group(database, id, { created_at: "2020-01-01T00:00:00.000Z" })).toThrow("Created at is not changed this way");
    expect(groups.get_tag_group(database, id).created_at).toBe(created_at);
  });

  it("cannot be among the fields add_ takes, and must be text", () => {
    const made: EntityField = { type: "text", required: true, created: true, hint: "When it was added." };

    expect(() => define_entity({ name: "note", plural: "notes", label: "Note", table: "notes", fields: { made }, add_with: ["made"], order: "id" })).toThrow("add_note sets made itself, so it cannot take it");
    expect(() => define_entity({ name: "note", plural: "notes", label: "Note", table: "notes", fields: { made: { ...made, type: "integer" } }, add_with: [], order: "id" })).toThrow("note's made is created: true, so it must be text.");
  });
});

describe("a boolean or json field with parsed", () => {
  it("is read as true or false, and as the value its text holds", () => {
    const database = open();
    const group_id = groups.add_tag_group(database, "Work", true, false);
    const rule = { all: [{ field: "title", contains: "invoice" }] };

    const id = tags.add_tag(database, group_id, "Invoices", null, rule);
    const bare = tags.add_tag(database, group_id, "Bare", null, null);

    const group = groups.get_tag_group(database, group_id);
    const is_rule: boolean = group.is_rule;
    expect([is_rule, group.is_single_choice]).toEqual([true, false]);
    expect(groups.list_tag_groups(database).map((each) => each.is_rule)).toEqual([true]);
    expect(tags.get_tag(database, id).rule).toEqual(rule);
    expect(tags.list_tags(database).map((each) => each.rule)).toEqual([rule, null]);
    expect(tags.get_tag(database, bare).rule).toBeNull();
    expect(database.prepare("SELECT is_rule, is_single_choice FROM tag_groups").get()).toEqual({ is_rule: 1, is_single_choice: 0 });
    expect(database.prepare("SELECT rule FROM tags WHERE id = ?").get(id)).toEqual({ rule: JSON.stringify(rule) });
  });

  it("is written by update_ and filtered by list_ with the same values", () => {
    const database = open();
    const group_id = groups.add_tag_group(database, "Work", false, false);
    groups.add_tag_group(database, "Rules", true, false);
    const id = tags.add_tag(database, group_id, "Invoices", null, null);

    groups.update_tag_group(database, group_id, { is_single_choice: true });
    tags.update_tag(database, id, { rule: ["a", "b"] });

    expect(groups.list_tag_groups(database, { is_single_choice: true }).map((each) => each.name)).toEqual(["Work"]);
    expect(groups.list_tag_groups(database, { is_rule: true }).map((each) => each.name)).toEqual(["Rules"]);
    expect(tags.list_tags(database, { rule: ["a", "b"] }).map((each) => each.name)).toEqual(["Invoices"]);
    tags.update_tag(database, id, { rule: null });
    expect(tags.get_tag(database, id).rule).toBeNull();
    expect(tags.list_tags(database, { rule: null })).toHaveLength(1);
  });

  it("takes null only where the field may be null", () => {
    const fields = { data: { type: "json", parsed: true, hint: "What it holds." } } satisfies Record<string, EntityField>;
    const { methods, create_sql } = define_entity({ name: "box", plural: "boxes", label: "Box", table: "boxes", fields, add_with: ["data"], order: "id" });
    const database = open();
    database.exec(create_sql);

    expect(() => methods.add_box(database, null)).toThrow("Not a data: null");
    const id = methods.add_box(database, [1]);
    methods.update_box(database, id, { data: null });

    expect(methods.get_box(database, id).data).toEqual([1]);
  });

  it("gives text that is not JSON as the text", () => {
    const database = open();
    const group_id = groups.add_tag_group(database, "Work", false, false);
    const id = tags.add_tag(database, group_id, "Invoices", null, null);

    database.prepare("UPDATE tags SET rule = 'not json' WHERE id = ?").run(id);

    expect(tags.get_tag(database, id).rule).toBe("not json");
  });

  it("leaves any other field as it is stored", () => {
    const database = open();
    const id = items.add_item(database, "Milk");

    items.update_item(database, id, { done: true, data: '{"a":1}' });

    expect(items.get_item(database, id)).toEqual({ id, title: "Milk", done: 1, data: '{"a":1}' });
    expect(items.list_items(database, { done: 1 })).toHaveLength(1);
  });

  it("is only for a boolean or json", () => {
    expect(() => define_entity({ name: "note", plural: "notes", label: "Note", table: "notes", fields: { words: { type: "text", parsed: true, hint: "What it says." } }, add_with: [], order: "id" })).toThrow("note's words is parsed: true, so it must be a boolean or json.");
  });
});

describe("a nullable text field with blank_as_null", () => {
  const fields = {
    name: { type: "text", hint: "What it is called." },
    color: { type: "text", nullable: true, blank_as_null: true, hint: "Its colour." },
    icon: { type: "text", nullable: true, hint: "Its icon." },
  } satisfies Record<string, EntityField>;
  const label = define_entity({ name: "label", plural: "labels", label: "Label", table: "labels", fields, add_with: ["name", "color"], order: "id" });
  const { add_label, update_label, get_label } = label.methods;

  it("is trimmed, and stored as null when nothing is left, by add_ and update_", () => {
    const database = open();
    database.exec(label.create_sql);

    const empty = add_label(database, "a", "   ");
    const red = add_label(database, "b", "  red ");
    expect(get_label(database, empty).color).toBeNull();
    expect(get_label(database, red).color).toBe("red");

    update_label(database, red, { color: "" });
    update_label(database, empty, { color: " blue", icon: "  ", name: "  " });
    expect(get_label(database, red).color).toBeNull();
    expect(get_label(database, empty)).toMatchObject({ color: "blue", icon: "  ", name: "  " });
    expect(label.api.add_label.description).toContain("The spaces around its color are dropped, and it is null when nothing is left.");
  });

  it("is only for nullable text, and not with not_blank", () => {
    const made = (field: EntityField) => () => define_entity({ name: "label", plural: "labels", label: "Label", table: "labels", fields: { color: field }, add_with: [], order: "id" });
    const refusal = "label's color is blank_as_null: true, so it must be nullable text or markdown, and not not_blank: true.";

    expect(made({ type: "text", blank_as_null: true, hint: "" })).toThrow(refusal);
    expect(made({ type: "integer", nullable: true, blank_as_null: true, hint: "" })).toThrow(refusal);
    expect(made({ type: "markdown", nullable: true, blank_as_null: true, not_blank: true, hint: "" })).toThrow(refusal);
    expect(made({ type: "markdown", nullable: true, blank_as_null: true, hint: "" })).not.toThrow();
  });
});

describe("a parsed json field with a check", () => {
  interface Rule {
    all: string[];
  }
  const is_rule = (value: unknown): value is Rule => typeof value === "object" && value !== null && Array.isArray((value as Rule).all);
  const is_names = (value: unknown): value is string[] => Array.isArray(value) && value.every((each) => typeof each === "string");
  const fields = {
    rule: { type: "json", nullable: true, parsed: true, check: is_rule, hint: "The rule that gives it." },
    names: { type: "json", parsed: true, check: is_names, hint: "Its other names." },
    kinds: { type: "json", parsed: true, check: is_rule, default: '{"all":["any"]}', hint: "The kinds it takes." },
  } satisfies Record<string, EntityField>;
  const filter = define_entity({ name: "filter", plural: "filters", label: "Filter", table: "filters", fields, add_with: ["rule"], order: "id" });
  const { add_filter, update_filter, get_filter, list_filters } = filter.methods;

  it("is typed as the shape its check tells, in what the calls give and take", () => {
    const database = open();
    database.exec(filter.create_sql);
    const id = add_filter(database, { all: ["a"] });
    update_filter(database, id, { names: ["x"], rule: null });

    const row = get_filter(database, id);
    const rule: Rule | null = row.rule;
    const names: string[] = row.names;
    const kinds: Rule = row.kinds;
    // @ts-expect-error a checked field takes only its shape
    const wrong = (): void => update_filter(database, id, { names: [1] });

    expect([rule, names, kinds]).toEqual([null, ["x"], { all: ["any"] }]);
    expect(wrong).toThrow("Not a names: [1]");
  });

  it("refuses a value that does not fit, in add_ and update_, and leaves the record as it was", () => {
    const database = open();
    database.exec(filter.create_sql);
    const id = add_filter(database, { all: [] });

    expect(() => add_filter(database, { any: [] } as never)).toThrow('Not a rule: {"any":[]}');
    expect(() => update_filter(database, id, { rule: "text" as never, names: ["kept"] })).toThrow('Not a rule: "text"');
    expect(() => update_filter(database, id, { names: null as never })).toThrow("Not a names: null");

    expect(list_filters(database)).toEqual([{ id, rule: { all: [] }, names: [], kinds: { all: ["any"] } }]);
    expect(filter.api.update_filter.description).toContain("The call is refused when its rule and names and kinds has not the shape the field holds.");
  });

  it("gives null, or the field's default where it cannot be null, for a stored value that does not fit", () => {
    const database = open();
    database.exec(filter.create_sql);
    const id = add_filter(database, { all: ["a"] });
    database.prepare("UPDATE filters SET rule = ?, names = ?, kinds = ? WHERE id = ?").run('{"any":1}', "not json", "[1]", id);

    expect(get_filter(database, id)).toEqual({ id, rule: null, names: [], kinds: { all: ["any"] } });
    expect(list_filters(database)[0]).toEqual({ id, rule: null, names: [], kinds: { all: ["any"] } });
  });

  it("gives nothing of another shape: a default, and the [] a field that cannot be null starts as, must fit", () => {
    const made = (field: EntityField) => () => define_entity({ name: "filter", plural: "filters", label: "Filter", table: "filters", fields: { rule: field }, add_with: [], order: "id" });

    expect(made({ type: "json", parsed: true, check: is_rule, default: "[1]", hint: "" })).toThrow("filter's rule has the default [1], which its check turns down.");
    expect(made({ type: "json", nullable: true, parsed: true, check: is_rule, default: "{}", hint: "" })).toThrow("filter's rule has the default {}, which its check turns down.");
    expect(made({ type: "json", parsed: true, check: is_rule, hint: "" })).toThrow("filter's rule cannot be null and its check turns down [], which it starts as: make it nullable or give it a default that fits.");
    expect(made({ type: "json", parsed: true, check: is_rule, default: '{"all":[]}', hint: "" })).not.toThrow();
  });

  it("takes a check that throws as one that turns the value down, so one stored value stops no list", () => {
    const strict = (value: unknown): value is Rule => (value as Rule).all.length >= 0;
    const loose = define_entity({ name: "filter", plural: "filters", label: "Filter", table: "filters", fields: { rule: { type: "json", nullable: true, parsed: true, check: strict, hint: "" } }, add_with: ["rule"], order: "id" });
    const database = open();
    database.exec(loose.create_sql);
    const id = loose.methods.add_filter(database, { all: [] });
    database.prepare("UPDATE filters SET rule = '5' WHERE id = ?").run(id);

    expect(loose.methods.list_filters(database)).toEqual([{ id, rule: null }]);
    expect(() => loose.methods.add_filter(database, 5 as never)).toThrow("Not a rule: 5");
  });

  it("shows no more than the start of a refused value, and one that has no JSON as text", () => {
    const database = open();
    database.exec(filter.create_sql);
    const loop: Record<string, unknown> = {};
    loop.self = loop;

    expect(() => add_filter(database, "x".repeat(5000) as never)).toThrow(new Error(`Not a rule: "${"x".repeat(199)}…`));
    expect(() => add_filter(database, loop as never)).toThrow(new Error("Not a rule: [object Object]"));
  });

  it("says in what update_ takes that a value of another shape refuses the call", () => {
    const changes = (spec: { params?: readonly { name: string; schema: { description?: string } }[] }) => spec.params!.find((param) => param.name === "changes")!.schema.description;

    expect(changes(filter.api.update_filter)).toBe("Only the fields given change; a value the field does not take is ignored, except one that has not the shape its field holds, which refuses the call.");
    expect(changes(plain.api.update_item)).toBe("Only the fields given change; a value the field does not take is ignored.");
  });

  it("is only for json with parsed", () => {
    const made = (field: EntityField) => () => define_entity({ name: "filter", plural: "filters", label: "Filter", table: "filters", fields: { rule: field }, add_with: [], order: "id" });

    expect(made({ type: "json", check: is_rule, hint: "" })).toThrow("filter's rule has a check, so it must be json with parsed: true.");
    expect(made({ type: "boolean", parsed: true, check: is_rule, hint: "" })).toThrow("filter's rule has a check, so it must be json with parsed: true.");
  });
});

describe("with an order and a tree", () => {
  it("places, moves and carries records as before, with the values parsed", () => {
    const database = open();
    const work = groups.add_tag_group(database, "Work", false, false);
    const home = groups.add_tag_group(database, "Home", false, true);
    const first = tags.add_tag(database, work, " First ", null, null);
    const second = tags.add_tag(database, work, "Second", null, { any: [] });
    const child = tags.add_tag(database, work, "Child", second, null);

    tags.move_tag(database, second, 0);
    tags.update_tag(database, second, { group_id: home });
    groups.move_tag_group(database, home, 0);

    expect(groups.list_tag_groups(database).map((each) => [each.name, each.position, each.is_single_choice])).toEqual([["Home", 0, true], ["Work", 1, false]]);
    expect(tags.list_tags(database, { group_id: work }).map((each) => [each.name, each.position])).toEqual([["First", 0]]);
    expect(tags.get_tag(database, child)).toMatchObject({ group_id: home, parent_id: second, rule: null });
    expect(tags.get_tag(database, second)).toMatchObject({ group_id: home, position: 0, rule: { any: [] } });
    expect(() => tags.move_tag(database, "zz", 0)).toThrow("No tag zz");
    expect(() => tags.update_tag(database, first, { parent_id: child })).toThrow("A tag can only go under one with the same group id");
    groups.remove_tag_group(database, home);
    expect(tags.list_tags(database).map((each) => each.id)).toEqual([first]);
  });
});

describe("the calls as programs read them", () => {
  it("say what is cleaned, set, parsed and refused", () => {
    expect(tag_group.api.add_tag_group.description).toBe(
      "Adds a tag group; set its other fields with update_tag_group. Gives back its id. It goes last among all the tag groups. The spaces around its name are dropped, and the call is refused when nothing is left. Its created at is set to the time it is added, as ISO 8601 text such as 2027-01-01T12:00:00.000Z, and never changes.",
    );
    expect(tag_group.api.update_tag_group.description).toBe('Changes a tag group\'s name, is rule, is single choice. The spaces around its name are dropped, and the call is refused when nothing is left. The call is refused with "No tag group <id>" when no tag group has that id.');
    expect(tag_group.api.remove_tag_group.description).toBe('Deletes a tag group. The call is refused with "No tag group <id>" when no tag group has that id.');
    expect(tag_group.api.list_tag_groups.description).toBe("Lists the tag groups, those whose fields equal the values given. Each tag group's is_rule and is_single_choice are true or false, not 1 or 0.");
    expect(tag.api.get_tag.description).toBe("Gives one tag. Its rule is the JSON value itself, such as a list or an object, not text holding it.");
    expect(tag.api.add_tag.params.map((param) => [param.name, param.schema])).toEqual([
      ["group_id", { type: "string", description: "The group it is in." }],
      ["name", { type: "string", description: "What the tag is called.", minLength: 1 }],
      ["parent_id", { type: ["string", "null"], description: "The tag it sits under." }],
      ["rule", { description: "The rule that gives the tag, when it has one. Any JSON value, such as a list or an object, or null; it is not given as text." }],
    ]);
    expect(Object.keys((tag.api.update_tag.params[1]!.schema as { properties: object }).properties)).toEqual(["group_id", "parent_id", "name", "rule"]);
  });

  it("say nothing more for an entity that asks for none of it", () => {
    expect(plain.api.list_items.description).toBe("Lists the items, those whose fields equal the values given.");
    expect(plain.api.get_item.description).toBe("Gives one item.");
    expect(plain.api.add_item.description).toBe("Adds an item; set its other fields with update_item. Gives back its id.");
    expect(plain.api.update_item.description).toBe("Changes an item's title, done, data.");
    expect(plain.api.remove_item.description).toBe("Deletes an item.");
    expect(plain.api.add_item.params[0]!.schema).toEqual({ type: "string", description: "What it is called." });
    expect((plain.api.update_item.params[1]!.schema as { properties: Record<string, object> }).properties.data).toEqual({ type: "string", description: "What it holds." });
  });
});
