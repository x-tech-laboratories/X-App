import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { conformance_findings, item_findings, read_only_findings } from "../src/app/conformance.ts";
import { define_app, type Manifest } from "../src/app/manifest.ts";
import { entity_tables } from "../src/app/entity_tables.ts";
import { build_app, call_tools, host_routes, host_services, next_run, records_of } from "../src/app/manifest_app.ts";
import { getTableConfig } from "../src/drizzle.ts";
import { current_caller, type Caller } from "../src/caller.ts";
import type { HostContext, HostServices } from "../src/app/services.ts";

const migrations = [
  {
    name: "1_start",
    statements: [
      "CREATE TABLE tasks (id text PRIMARY KEY NOT NULL, title text NOT NULL, done integer DEFAULT 0 NOT NULL, notes text DEFAULT '' NOT NULL)",
      "CREATE TABLE pads (id text PRIMARY KEY NOT NULL, text text DEFAULT '' NOT NULL)",
    ],
  },
];

const make = (more: Partial<Manifest> = {}): Manifest => ({
  ...define_app({
    id: "x-notes",
    name: "X-Notes",
    description: "Notes and tasks",
    summary: "Serves X-Notes as a web app and syncs its devices.",
    instructions: "X-Notes holds tasks and one pad.",
    data_name: "notes and tasks",
    ports: { server: 7800, sync: 27801, mcp: 3920 },
    server_example: "https://notes.example.org",
    entities: {
      task: { label: "Task", add_with: ["title"], body: "notes", order: "title", fields: { title: { type: "text", required: true, title: true, hint: "Its title." }, done: { type: "boolean", hint: "Whether it is done." }, notes: { type: "markdown", hint: "Notes on it." } } },
      pad: { label: "Pad", single: true, body: "text", fields: { text: { type: "markdown", hint: "What it says.", placeholder: "Write anything" } } },
    },
    commands: (command) => ({
      finish_task: command({ does: "Marks a task done.", takes: { note: { type: "text", hint: "What to add.", optional: true }, id: "text" }, run: ({ entities }, { id, note }) => (entities.task.update(id, { done: true, ...(note ? { notes: note } : {}) }), id) }),
      get_task_count: command({ does: "Counts the tasks.", run: ({ entities }) => entities.task.list().length }),
    }),
    pages: { tasks: { label: "Tasks", shows: "task" } },
    widgets: { pad: { name: "Pad", shows: "pad", sizes: ["fill"], places: ["sidebar"] } },
    security: { images_from: ["https:"] },
    dev: { seed: ({ commands }) => void commands.finish_task({ id: commands.add_task("Water the plants") }) },
  }),
  ...more,
});

type Calls = Record<string, (...args: unknown[]) => unknown>;

function opened(manifest: Manifest, steps = migrations) {
  const app = build_app(manifest, { version: "1.2.3", migrations: steps });
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  return { app, database, calls: app.bind_methods(() => database, () => undefined) as unknown as Calls };
}

// The daemon's side: every write is told to the services as a host does.
async function hosted(manifest: Manifest, kind: HostContext["kind"] = "desktop", steps = migrations) {
  const { app, database } = opened(manifest, steps);
  const errors: string[] = [];
  let services: HostServices | null = null;
  const changed = (): void => services?.after_change?.(null);
  const context = { kind, database: () => database, announce: changed, notify: vi.fn(), withdraw: vi.fn() } as unknown as HostContext;
  services = await host_services(manifest, app, (message) => errors.push(message))(context);
  return { app, database, context, services, errors, calls: app.bind_methods(() => database, changed) as unknown as Calls };
}

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("build_app", () => {
  it("works out every name from the id", () => {
    const { app } = opened(make());
    expect(app).toMatchObject({ id: "x-notes", env_prefix: "X_NOTES", version: "1.2.3", database_file: "notes.db", link_scheme: "x-notes", phone: "daemon", ports: { server: 7800, peer: 27801 }, local_mcp: { default_port: 3920 } });
  });

  it("keeps an older app's own names", () => {
    const { app } = opened(make({ env_prefix: "NOTES", database_file: "old.db", link_scheme: "notes", migrations_owner: "library" }));
    expect(app).toMatchObject({ env_prefix: "NOTES", database_file: "old.db", link_scheme: "notes" });
    expect(app.features.some((feature) => feature.id === "library")).toBe(true);
  });

  it("gives each record its table and its calls", () => {
    const { app, database, calls } = opened(make());
    const id = calls.add_task!("Wash up");
    calls.update_task!(id, { notes: "With hot water" });
    calls.update_pad!({ text: "Milk" });
    expect(calls.list_tasks!()).toEqual([{ id, title: "Wash up", done: 0, notes: "With hot water" }]);
    expect(calls.get_pad!()).toEqual({ id: "pad", text: "Milk" });
    expect(app.schema_problems(database)).toEqual([]);
  });

  it("keeps one history and one set of item calls over every record", async () => {
    const { calls } = opened(make());
    const id = calls.add_task!("Wash up");
    calls.update_pad!({ text: "Wash the car" });
    expect((calls.list_recent_changes!(10) as { kind: string; item_name: string }[]).map((change) => [change.kind, change.item_name]).toSorted()).toEqual([["pad", "Pad"], ["task", "Wash up"]]);
    expect(((await calls.search_items!("wash")) as { kind: string; link: string }[]).map((item) => item.link).toSorted()).toEqual(["x-notes://pad/pad", `x-notes://task/${id as string}`]);
    expect(await calls.list_item_kinds!()).toHaveLength(2);
  });

  it("runs a command from the page, by name in the API and with its arguments in the API's order", () => {
    const manifest = make();
    const { app, calls } = opened(manifest);
    const id = calls.add_task!("Wash up") as string;
    expect(call_tools(manifest, calls).commands.finish_task!({ id })).toBe(id);
    calls.finish_task!(id, "By hand");
    expect(calls.get_task!(id)).toMatchObject({ done: 1, notes: "By hand" });
    expect(calls.get_task_count!()).toBe(1);
    expect((app.api_spec as Record<string, unknown>).finish_task).toEqual({ description: "Marks a task done.", params: [{ name: "id", schema: { type: "string" } }, { name: "note", schema: { type: "string", description: "What to add." }, optional: true }] });
  });

  it("gives an entity kept in an order its move_ call, in the API and by entity, and no other entity one", () => {
    const step = { label: "Step", add_with: ["title"], order: "position", fields: { title: { type: "text", required: true, title: true, hint: "Its title." }, parent_id: { type: "link", to: "steps", nullable: true, tree: true, hint: "The step it is under." }, position: { type: "integer", writable: false, hint: "Its place." } } } as const;
    const manifest = make({ entities: { ...make().entities, step } });
    const app = build_app(manifest, { version: "1.2.3", migrations: [...migrations, { name: "2_steps", statements: ["CREATE TABLE steps (id text PRIMARY KEY NOT NULL, title text NOT NULL, parent_id text, position integer DEFAULT 0 NOT NULL)"] }] });
    const database = new DatabaseSync(":memory:");
    app.open_store(database);
    const calls = app.bind_methods(() => database, () => undefined) as unknown as Calls;
    const tools = call_tools(manifest, calls).entities as unknown as Record<string, Calls>;
    const first = calls.add_step!("First");
    const second = calls.add_step!("Second");

    tools.step!.move!(second, 0);
    calls.move_step!(first, 0, second);

    expect(calls.get_step!(second)).toEqual({ id: second, title: "Second", parent_id: null, position: 0 });
    expect(calls.get_step!(first)).toEqual({ id: first, title: "First", parent_id: second, position: 0 });
    expect(() => calls.move_step!(second, 0, first)).toThrow("A step cannot go under itself or one under it");
    expect(Object.keys(app.api_spec as Record<string, unknown>)).toContain("move_step");
    expect(Object.keys(app.api_spec as Record<string, unknown>)).not.toContain("move_task");
    expect(tools.task!.move).toBeUndefined();
    expect(app.schema_problems(database)).toEqual([]);
  });

  it("gives an entity what it asks for by name, and leaves every other entity's calls as they were", async () => {
    const hint = "What it is.";
    const item_fields = (row: Record<string, unknown>) => ({ title: `${String(row.name)} ${String(row.is_rule)}`, snippet: "" });
    const is_rule = (value: unknown): value is { all: string[] } => typeof value === "object" && value !== null && Array.isArray((value as { all: unknown }).all);
    const tag_group = { label: "Tag group", add_with: ["name", "is_rule"], order: "position", must_exist: true, item_fields, fields: { name: { type: "text", required: true, not_blank: true, title: true, hint }, is_rule: { type: "boolean", parsed: true, hint }, position: { type: "integer", writable: false, hint }, created_at: { type: "text", required: true, created: true, hint } } } as const;
    const tag = { label: "Tag", add_with: ["group_id", "name", "parent_id", "rule"], order: "position", must_exist: true, fields: { group_id: { type: "link", to: "tag_groups", on_delete: "cascade", must_exist: true, hint }, parent_id: { type: "link", to: "tags", nullable: true, tree: true, hint }, name: { type: "text", required: true, not_blank: true, title: true, hint }, rule: { type: "json", nullable: true, parsed: true, check: is_rule, hint }, color: { type: "text", nullable: true, blank_as_null: true, hint }, position: { type: "integer", writable: false, hint }, created_at: { type: "text", required: true, created: true, hint } } } as const;
    const desk = { label: "Desk", single: true, body: "text", fields: { text: { type: "markdown", hint }, is_wide: { type: "boolean", parsed: true, hint }, layout: { type: "json", nullable: true, parsed: true, check: is_rule, hint } } } as const;
    const statements = [
      "CREATE TABLE tag_groups (id text PRIMARY KEY NOT NULL, name text NOT NULL, is_rule integer DEFAULT 0 NOT NULL, position integer DEFAULT 0 NOT NULL, created_at text NOT NULL)",
      "CREATE TABLE tags (id text PRIMARY KEY NOT NULL, group_id text NOT NULL, parent_id text, name text NOT NULL, rule text, color text, position integer DEFAULT 0 NOT NULL, created_at text NOT NULL)",
      "CREATE TABLE desks (id text PRIMARY KEY NOT NULL, text text DEFAULT '' NOT NULL, is_wide integer DEFAULT 0 NOT NULL, layout text)",
    ];
    const manifest = make({ entities: { ...make().entities, tag_group, tag, desk } });
    const app = build_app(manifest, { version: "1.2.3", migrations: [...migrations, { name: "2_tags", statements }] });
    const database = new DatabaseSync(":memory:");
    app.open_store(database);
    const calls = app.bind_methods(() => database, () => undefined) as unknown as Calls;
    const tools = call_tools(manifest, calls).entities as unknown as Record<string, Calls>;

    const group = calls.add_tag_group!(" Work ", true) as string;
    const first = calls.add_tag!(group, "First", null, null) as string;
    const second = tools.tag!.add!(group, " Second ", first, { all: [] }) as string;
    calls.move_tag!(second, 0, null);

    expect(calls.get_tag_group!(group)).toMatchObject({ name: "Work", is_rule: true, position: 0, created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) as unknown });
    expect(calls.list_tags!({ group_id: group })).toMatchObject([{ id: second, name: "Second", parent_id: null, rule: { all: [] }, position: 0 }, { id: first, rule: null, position: 1 }]);
    expect(() => calls.add_tag!(group, "  ", null, null)).toThrow("Name cannot be empty");
    expect(() => calls.add_tag!(group, "Third", null, { any: 1 })).toThrow('Not a rule: {"any":1}');
    calls.update_tag!(first, { color: " red " });
    calls.update_tag!(second, { color: "  " });
    expect(calls.list_tags!({ group_id: group })).toMatchObject([{ color: null }, { color: "red" }]);
    expect(() => calls.update_tag!("zz", { name: "Third" })).toThrow("No tag zz");
    expect(() => tools.tag_group!.remove!("zz")).toThrow("No tag group zz");
    expect(() => calls.update_tag!(first, { created_at: "2020-01-01T00:00:00.000Z" })).toThrow("Created at is not changed this way");
    const titles = (items: unknown) => (items as { kind: string; title?: string }[]).filter((item) => item.kind === "tag_group").map((item) => item.title);
    expect(titles(await calls.search_items!("work"))).toEqual(["Work true"]);
    expect(titles(await calls.list_item_changes!())).toEqual(["Work true"]);
    expect(calls.get_desk!()).toMatchObject({ is_wide: false });
    calls.update_desk!({ is_wide: true });
    expect(calls.get_desk!()).toMatchObject({ is_wide: true, layout: null });
    calls.update_desk!({ layout: { all: ["a"] } });
    expect(() => calls.update_desk!({ layout: "wide", is_wide: false })).toThrow('Not a layout: "wide"');
    expect(calls.get_desk!()).toMatchObject({ is_wide: true, layout: { all: ["a"] } });
    expect((app.api_spec as Record<string, { description: string }>).remove_tag!.description).toBe('Deletes a tag, and every tag under it. The call is refused with "No tag <id>" when no tag has that id.');
    expect(app.schema_problems(database)).toEqual([]);
    const task = calls.add_task!("  Water  ") as string;
    calls.update_task!("zz", { done: true });
    calls.remove_task!("zz");
    expect(calls.get_task!(task)).toEqual({ id: task, title: "  Water  ", done: 0, notes: "" });
    expect((app.api_spec as Record<string, { description: string }>).remove_task!.description).toBe("Deletes a task.");
    expect(() => opened(make({ entities: { ...make().entities, desk: { ...desk, fields: { ...desk.fields, made: { type: "text", created: true, hint } } } } }))).toThrow("desk is never added, so made cannot be created: true");
    expect(() => opened(make({ entities: { ...make().entities, desk: { ...desk, fields: { ...desk.fields, text: { type: "markdown", not_blank: true, hint } } } } }))).toThrow("desk is saved as it is typed, so text cannot be not_blank: true");
    expect(() => opened(make({ entities: { ...make().entities, desk: { ...desk, fields: { ...desk.fields, note: { type: "text", nullable: true, blank_as_null: true, hint } } } } }))).toThrow("desk is saved as it is typed, so note cannot be blank_as_null: true");
    expect(() => opened(make({ entities: { ...make().entities, desk: { ...desk, must_exist: true } } }))).toThrow("desk is there before anyone fills it in, so it cannot be must_exist: true");
  });

  it("keeps an entity with a key by that key, in its calls, its table and sync, with no page, widget, history or item", async () => {
    const hint = "What it is.";
    const task_tag = { label: "Task tag", key: ["task_id", "tag"], add_with: ["note"], must_exist: true, fields: { task_id: { type: "link", to: "tasks", on_delete: "cascade", must_exist: true, hint }, tag: { type: "text", required: true, hint }, note: { type: "text", hint } } } as const;
    const statements = ["CREATE TABLE task_tags (task_id text NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, tag text NOT NULL, note text DEFAULT '' NOT NULL, PRIMARY KEY (task_id, tag))"];
    const manifest = make({ entities: { ...make().entities, task_tag } });
    const with_tags = [...migrations, { name: "2_task_tags", statements }];
    const app = build_app(manifest, { version: "1.2.3", migrations: with_tags });
    const database = new DatabaseSync(":memory:");
    app.open_store(database);
    const calls = app.bind_methods(() => database, () => undefined) as unknown as Calls;
    const tools = call_tools(manifest, calls).entities as unknown as Record<string, Calls>;
    const task = calls.add_task!("Water the plants") as string;

    expect(calls.add_task_tag!(task, "home", "first")).toBeUndefined();
    tools.task_tag!.add!(task, "garden", "second");
    expect(() => calls.add_task_tag!(task, "home", "again")).toThrow(`There is already a task tag ${task}/home`);
    expect(() => calls.add_task_tag!("nobody", "home", "lost")).toThrow("No task nobody");
    calls.update_task_tag!(task, "home", { note: "changed" });
    expect(calls.get_task_tag!(task, "home")).toEqual({ task_id: task, tag: "home", note: "changed" });
    expect(tools.task_tag!.list!()).toEqual([{ task_id: task, tag: "garden", note: "second" }, { task_id: task, tag: "home", note: "changed" }]);
    calls.remove_task_tag!(task, "garden");
    expect(() => calls.get_task_tag!(task, "garden")).toThrow(`No task tag ${task}/garden`);
    expect((app.api_spec as Record<string, { params: { name: string }[] }>).update_task_tag!.params.map((param) => param.name)).toEqual(["task_id", "tag", "changes"]);
    expect(app.schema_problems(database)).toEqual([]);

    expect(records_of(manifest, with_tags).tables.find((table) => table.name === "task_tags")!.key_columns).toEqual(["task_id", "tag"]);
    const table = getTableConfig(entity_tables(manifest).task_tags!);
    expect(table.columns.map((column) => column.name)).toEqual(["task_id", "tag", "note"]);
    expect(table.primaryKeys.map((primary) => primary.columns.map((column) => column.name))).toEqual([["task_id", "tag"]]);
    expect([...app.histories_by_kind.keys()]).toEqual(["task", "pad"]);
    expect(((await calls.list_item_kinds!()) as { kind: string }[]).map((each) => each.kind)).toEqual(["task", "pad"]);

    const refused = (more: Partial<Manifest>) => () => build_app(make({ entities: { ...make().entities, task_tag }, ...more }), { version: "1.2.3", migrations: with_tags });
    const entity = (more: object, others: object = {}) => ({ entities: { ...make().entities, task_tag: { ...task_tag, ...more }, ...others } }) as Partial<Manifest>;
    expect(refused({ pages: { tags: { label: "Tags", shows: "task_tag" } } })).toThrow("X-Notes's page tags shows task_tag, which has a key: a page shows only records with an id.");
    expect(refused({ widgets: { tags: { name: "Tags", shows: "task_tag", sizes: ["fill"], places: ["sidebar"] } } })).toThrow("X-Notes's widget tags shows task_tag, which has a key: a widget shows only records with an id.");
    expect(refused(entity({ single: true, body: "note", must_exist: false }))).toThrow("task_tag is the only one kept, under its name as its id, so it cannot have a key");
    expect(refused(entity({ part_of: "task_id" }))).toThrow("task_tag has a key, so it cannot be part_of task_id");
    expect(refused(entity({ history: true }))).toThrow("task_tag has a key, so it cannot be history: true");
    expect(refused(entity({ item: true }))).toThrow("task_tag has a key, so it cannot be item: true");
    const own_view = { web: { views: { task_tag: () => null } }, pages: { tags: { label: "Tags", shows: "task_tag" } } } as unknown as Partial<Manifest>;
    expect(refused(own_view)).not.toThrow();
    expect(refused(entity({}, { vote: { label: "Vote", fields: { on: { type: "link", to: "task_tags", hint } } } }))).toThrow("vote's on links to task_tags, whose records have a key and no id, so no link can name one.");
  });

  it("stamps a changed field, checks a choice and takes a given id, for the entity that asks", () => {
    const hint = "What it is.";
    const route = { label: "Route", add_with: ["name", "mode"], order: "position", given_id: true, fields: { name: { type: "text", required: true, hint }, mode: { type: "choice", options: ["auto", "ask"], hint }, position: { type: "integer", writable: false, hint }, updated_at: { type: "text", required: true, changed: true, hint } } } as const;
    const desk = { label: "Desk", single: true, body: "text", fields: { text: { type: "markdown", hint }, updated_at: { type: "text", changed: true, hint } } } as const;
    const statements = ["CREATE TABLE routes (id text PRIMARY KEY NOT NULL, name text NOT NULL, mode text DEFAULT 'auto' NOT NULL, position integer DEFAULT 0 NOT NULL, updated_at text NOT NULL)", "CREATE TABLE desks (id text PRIMARY KEY NOT NULL, text text DEFAULT '' NOT NULL, updated_at text DEFAULT '' NOT NULL)"];
    const manifest = make({ entities: { ...make().entities, route, desk } });
    const app = build_app(manifest, { version: "1.2.3", migrations: [...migrations, { name: "2_routes", statements }] });
    const database = new DatabaseSync(":memory:");
    app.open_store(database);
    const calls = app.bind_methods(() => database, () => undefined) as unknown as Calls;
    const tools = call_tools(manifest, calls).entities as unknown as Record<string, Calls>;
    const stamp = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) as unknown;

    expect(calls.add_route!("in", "Inbox", "auto")).toBe("in");
    expect(tools.route!.add!("out", "Outbox", "ask")).toBe("out");
    expect(calls.list_routes!()).toMatchObject([{ id: "in", mode: "auto", position: 0, updated_at: stamp }, { id: "out", mode: "ask", position: 1, updated_at: stamp }]);
    expect(() => calls.add_route!("in", "Other", "auto")).toThrow("There is already a route in");
    expect(() => calls.update_route!("in", { mode: "never" })).toThrow('Mode must be one of auto, ask, not "never"');
    expect(() => calls.update_route!("in", { updated_at: "2020-01-01T00:00:00.000Z" })).toThrow("Updated at is not changed this way");
    expect((app.api_spec as Record<string, { params: { name: string }[] }>).add_route!.params.map((param) => param.name)).toEqual(["id", "name", "mode"]);
    expect(app.schema_problems(database)).toEqual([]);

    expect(calls.get_desk!()).toMatchObject({ updated_at: "" });
    calls.update_desk!({ text: "Hello" });
    expect(calls.get_desk!()).toMatchObject({ text: "Hello", updated_at: stamp });
    expect(() => opened(make({ entities: { ...make().entities, desk: { ...desk, given_id: true } } }))).toThrow("desk is never added, so it cannot be given_id: true");
    expect((app.api_spec as Record<string, { params: { name: string }[] }>).add_task!.params.map((param) => param.name)).toEqual(["title"]);
  });

  it("refuses a command named as a record's call, and one whose function a build left out", () => {
    expect(() => opened(make({ commands: () => ({ add_task: { does: "Adds.", run: () => 1 } }) }))).toThrow("command add_task has the name of a call");
    const { calls } = opened(make({ commands: () => ({ finish: { does: "Finishes." } as never }) }));
    expect(() => calls.finish!()).toThrow("finish runs in X-Notes's daemon, not here.");
  });

  it("shows a record in a widget, empty as its field says", () => {
    expect(opened(make()).app.widgets).toEqual([expect.objectContaining({ id: "pad", shows: expect.objectContaining({ empty: "Write anything", entity: expect.objectContaining({ name: "pad" }) }) })]);
    expect(() => opened(make({ widgets: { pad: { name: "Pad", shows: "nothing", sizes: ["fill"], places: ["sidebar"] } } }))).toThrow("which is none of its entities");
  });

  it("passes the Application Standard's checks", async () => {
    const manifest = make();
    const { app } = opened(manifest);
    const seed = (calls: unknown): void => manifest.dev!.seed!({ ...call_tools(manifest, calls as Calls), database: null as never });
    expect(conformance_findings(app)).toEqual([]);
    expect(await read_only_findings(app, { seed })).toEqual([]);
    expect(await item_findings(app, { seed })).toEqual([]);
  });
});

describe("events", () => {
  it("tells of a record added, changed and removed by anyone, in order", async () => {
    const heard: unknown[] = [];
    const { calls, services } = await hosted(make({ daemon: { on: { "task.changed": (_tools: unknown, task: { title: string }) => heard.push(task.title), "task.removed": (_tools: unknown, id: string) => heard.push(id) } as never } }));
    const id = calls.add_task!("Wash up");
    calls.update_task!(id, { title: "Dry up" });
    calls.update_pad!({ text: "Nobody listens to this" });
    calls.remove_task!(id);
    await settled();
    expect(heard).toEqual(["Wash up", "Dry up", id]);
    await services.stop();
  });

  it("has none for an entity with a key, whose writes go through beside another entity's handler", async () => {
    const hint = "What it is.";
    const entities = { ...make().entities, task_tag: { label: "Task tag", key: ["of", "tag"], add_with: [], fields: { of: { type: "text", required: true, hint }, tag: { type: "text", required: true, hint } } } } as Manifest["entities"];
    const steps = [...migrations, { name: "2_task_tags", statements: ["CREATE TABLE task_tags (of text NOT NULL, tag text NOT NULL, PRIMARY KEY (of, tag))"] }];
    const heard: unknown[] = [];
    const { calls, services, errors } = await hosted(make({ entities, daemon: { on: { "task.changed": (_tools: unknown, task: { title: string }) => heard.push(task.title), "task.removed": (_tools: unknown, id: string) => heard.push(id) } as never } }), "desktop", steps);
    calls.add_task!("Wash up");
    calls.add_task_tag!("t1", "home");
    calls.remove_task_tag!("t1", "home");
    await settled();
    expect(heard).toEqual(["Wash up"]);
    expect(errors).toEqual([]);
    expect(Object.keys(call_tools(make({ entities }), calls).entities.task_tag!)).toEqual(["list", "get", "add", "remove"]);
    await services.stop();
    await expect(hosted(make({ entities, daemon: { on: { "task_tag.changed": () => undefined } as never } }), "desktop", steps)).rejects.toThrow("X-Notes listens to task_tag.changed, but task_tag has a key, and only records with an id have events.");
  });

  it("lets a handler write, and is told of that too, without going round for ever", async () => {
    const heard: number[] = [];
    const on = { "task.changed": ({ commands }: { commands: Calls }, task: { id: string; done: number }) => { heard.push(task.done); commands.finish_task!({ id: task.id }); } };
    const { calls, services, errors } = await hosted(make({ daemon: { on: on as never } }));
    calls.add_task!("Wash up");
    await settled();
    await services.stop();
    expect(heard).toEqual([0, 1]);
    expect(errors).toEqual([]);
  });

  it("says which function failed and carries on", async () => {
    const { calls, services, errors } = await hosted(make({ daemon: { on: { "task.changed": () => { throw new Error("no network"); } } } }));
    calls.add_task!("Wash up");
    await services.stop();
    expect(errors).toEqual(["x-notes task.changed: no network"]);
  });
});

describe("services", () => {
  it("starts daemon's everywhere and server's in the web server alone, and stops the last started first", async () => {
    const log: string[] = [];
    const service = (name: string) => () => { log.push(name); return () => log.push(`stop ${name}`); };
    const parts = { daemon: { services: { player: service("player"), index: service("index") } }, server: { services: { hooks: service("hooks") } } };
    await (await hosted(make(parts))).services.stop();
    expect(log).toEqual(["player", "index", "stop index", "stop player"]);
    log.length = 0;
    await (await hosted(make(parts), "server")).services.stop();
    expect(log).toEqual(["player", "index", "hooks", "stop hooks", "stop index", "stop player"]);
  });

  it("runs every service's restore hooks in turn, waiting for each, beside one that gives back only its stop", async () => {
    const log: string[] = [];
    const later = (said: string) => async () => { await settled(); log.push(said); };
    const hooks = (name: string) => () => ({ stop: later(`stop ${name}`), before_restore: later(`before ${name}`), after_restore: later(`after ${name}`) });
    const { services } = await hosted(make({ daemon: { services: { jobs: hooks("jobs"), player: () => later("stop player"), quiet: () => undefined } }, server: { services: { hooks: hooks("hooks"), index: () => ({ before_restore: later("before index") }) } } }), "server");
    await services.before_restore!();
    expect(log.splice(0)).toEqual(["before jobs", "before hooks", "before index"]);
    await services.after_restore!();
    expect(log.splice(0)).toEqual(["after jobs", "after hooks"]);
    await services.stop();
    expect(log).toEqual(["stop hooks", "stop player", "stop jobs"]);
  });

  it("refuses the restore when a before_restore throws, and carries on after an after_restore that does", async () => {
    const after = vi.fn();
    const fail = (message: string) => () => { throw new Error(message); };
    const { services, errors } = await hosted(make({ daemon: { services: { jobs: () => ({ before_restore: fail("still writing"), after_restore: fail("no network") }), index: () => ({ after_restore: after }) } } }));
    await expect(services.before_restore!()).rejects.toThrow("still writing");
    await services.after_restore!();
    expect(errors).toEqual(["x-notes jobs: no network"]);
    expect(after).toHaveBeenCalledTimes(1);
    await services.stop();
  });

  it("makes the app's calls as the caller asked for, kept in history and told of as any other", async () => {
    const callers: string[] = [];
    const heard: string[] = [];
    type Made = { commands: Calls; entities: Record<string, Calls> };
    let tools!: Made & { calls_as: (caller: Caller) => Made };
    const commands: Manifest["commands"] = (command) => ({ note_caller: command({ does: "Notes who calls.", run: () => void callers.push(current_caller()) }) });
    const { app, calls, services } = await hosted(make({ commands, daemon: { on: { "task.changed": (_tools: unknown, task: { title: string }) => heard.push(task.title) } as never, services: { assistant: (given) => void (tools = given as never) } } }));
    const engine = tools.calls_as("engine");
    engine.commands.note_caller!();
    tools.commands.note_caller!();
    calls.note_caller!();
    expect(callers).toEqual(["engine", "page", "page"]);

    engine.entities.task!.add!("Wash up");
    await services.stop();
    expect(heard).toEqual(["Wash up"]);
    expect(calls.list_recent_changes!(10)).toEqual([expect.objectContaining({ kind: "task", item_name: "Wash up" })]);
    expect(Object.keys(app.api_spec)).not.toContain("calls_as");
  });

  it("gives the web server one set of routes", () => {
    const routes = { register: () => undefined };
    expect(host_routes(make({ daemon: { routes } }), "server")).toBe(routes);
    expect(host_routes(make({ server: { routes } }), "desktop")).toBeUndefined();
    expect(() => host_routes(make({ daemon: { routes }, server: { routes } }), "server")).toThrow("under both daemon and server");
  });
});

describe("schedules", () => {
  beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 0, 1, 2, 50) }));
  afterEach(() => vi.useRealTimers());

  const run_with = async (schedule: Record<string, unknown>) => hosted(make({ daemon: { schedules: { tidy: schedule as never } } }));

  it("runs one with every as the daemon starts and then that often, until it stops", async () => {
    const run = vi.fn();
    const { services } = await run_with({ every: "15m", run });
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(run).toHaveBeenCalledTimes(3);
    await services.stop();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("runs a cron one only at its time", async () => {
    const run = vi.fn();
    const { services } = await run_with({ cron: "0 3 * * *", run });
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(1);
    await services.stop();
  });

  it("never runs one twice at once, and carries on after a failure", async () => {
    let finish = (): void => undefined;
    const run = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const { services } = await run_with({ every: "1m", run });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(2);
    await services.stop();
  });

  it("refuses one that says no time, two, or no time at all between runs", () => {
    expect(() => next_run("tidy", {}, 0)).toThrow("needs either every or cron");
    expect(() => next_run("tidy", { every: "1m", cron: "0 3 * * *" }, 0)).toThrow("needs either every or cron");
    expect(() => next_run("tidy", { every: "0s" }, 0)).toThrow("at least a second");
  });
});

