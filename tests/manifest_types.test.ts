// The manifest's types: every part is checked against the entities, commands and views written before it, in one object.

import { describe, expect, it } from "vitest";

import { define_app, define_commands, define_entities, type DaemonToolsOf, type PageToolsOf } from "../src/app/manifest.ts";

const identity = { id: "x-notes", name: "X-Notes", description: "Notes", summary: "Serves notes.", instructions: "Holds notes.", data_name: "notes", ports: { server: 7800, sync: 27801 }, server_example: "https://notes.example.org" };

const entities = {
  task: {
    label: "Task",
    add_with: ["title"],
    fields: { title: { type: "text", required: true, title: true, hint: "Its title." }, done: { type: "boolean", hint: "Done." }, due: { type: "date", nullable: true, hint: "When." } },
  },
  pad: { label: "Pad", single: true, body: "text", fields: { text: { type: "markdown", hint: "What it says.", placeholder: "Write anything" } } },
} as const;

describe("the manifest's types", () => {
  it("types a function by the entities and commands beside it", () => {
    const app = define_app({
      ...identity,
      entities: {
        task: { label: "Task", add_with: ["title"], fields: { title: { type: "text", required: true, title: true, hint: "Its title." }, done: { type: "boolean", hint: "Done." } } },
        pad: { label: "Pad", single: true, body: "text", fields: { text: { type: "markdown", hint: "What it says." } } },
      },
      commands: (command) => ({
        finish_task: command({ does: "Marks a task done.", takes: { id: "text", note: { type: "text", optional: true } }, run: ({ entities: kept }, { id, note }) => (kept.task.update(id, { done: true }), (note ?? "").length) }),
        count_all: command({ does: "Counts the tasks.", run: ({ entities: kept }) => kept.task.list().length }),
      }),
      pages: { tasks: { label: "Tasks", shows: "task" }, deck: { label: "Deck", shows: "deck" }, history: { label: "History", shows: "history" } },
      widgets: { pad: { name: "Pad", shows: "pad", sizes: ["fill"], places: ["sidebar"] } },
      daemon: {
        schedules: {
          tidy: {
            every: "15m",
            run: ({ commands, entities: kept }) => {
              const id: string = commands.add_task("Wash up");
              const length: number = commands.finish_task({ id });
              const total: number = commands.count_all();
              commands.update_pad({ text: `${length} ${total}` });
              const text: string = kept.pad.get().text;
              // @ts-expect-error -- an argument of the wrong kind
              commands.finish_task({ id: 5 });
              // @ts-expect-error -- a call the app has not
              commands.missing();
              // @ts-expect-error -- a field the entity has not
              kept.task.update(id, { nope: true });
              return text;
            },
          },
        },
        on: { "task.changed": ({ notify }, task) => notify({ title: task.title, body: "", key: task.id, kind: "task", url: "" }), "task.removed": (_tools, id) => id.length },
        services: {
          quiet: () => undefined,
          player: () => () => undefined,
          assistant: async ({ calls_as }) => {
            const total: number = calls_as("engine").commands.count_all();
            // @ts-expect-error -- a caller there is not
            calls_as("somebody");
            return { before_restore: async () => total, after_restore: () => calls_as("engine").entities.pad.get().text };
          },
        },
      },
      web: { views: { deck: ({ commands }) => String(commands.count_all().then((count) => count + 1)) }, shortcuts: { "mod+n": async ({ entities: kept }) => (await kept.task.list()).length } },
      dev: { seed: ({ commands }) => void commands.add_task("Water the plants") },
    });
    expect(app.id).toBe("x-notes");
  });

  it("refuses a name nothing in the app has", () => {
    // @ts-expect-error -- a page of an entity the app has not
    define_app({ ...identity, entities, pages: { tasks: { label: "Tasks", shows: "tsk" } } });
    // @ts-expect-error -- a widget of an entity the app has not
    define_app({ ...identity, entities, pages: {}, widgets: { pad: { name: "Pad", shows: "pd", sizes: ["fill"], places: ["sidebar"] } } });
    // @ts-expect-error -- an event of an entity the app has not
    define_app({ ...identity, entities, pages: {}, daemon: { on: { "tsk.changed": () => 1 } } });
    // @ts-expect-error -- a service's hook there is not
    define_app({ ...identity, entities, pages: {}, daemon: { services: { jobs: () => ({ before_restoring: () => 1 }) } } });
    // @ts-expect-error -- a command that says nothing of what it does
    define_app({ ...identity, entities, pages: {}, commands: (command) => ({ finish: command({ run: () => 1 }) }) });
    expect(entities.task.label).toBe("Task");
  });

  it("types functions kept in files of their own by the entities and commands kept in theirs", () => {
    const kept = define_entities({ task: { label: "Task", add_with: ["title"], fields: { title: { type: "text", required: true, hint: "Its title." } } } });
    const commands = define_commands(kept, (command) => ({ count_all: command({ does: "Counts the tasks.", run: ({ entities: found }) => found.task.list().length }) }));
    const sweep = (tools: DaemonToolsOf<typeof kept, typeof commands>): number => tools.entities.task.add(String(tools.commands.count_all())).length;
    const deck = (tools: PageToolsOf<typeof kept, typeof commands>): string => {
      const count: Promise<number> = tools.commands.count_all();
      // @ts-expect-error -- a call the app has not
      tools.commands.missing?.();
      return String(count);
    };
    const app = define_app({ ...identity, entities: kept, commands, pages: { deck: { label: "Deck", shows: "deck" } }, daemon: { schedules: { sweep: { every: "1h", run: sweep } } }, web: { views: { deck } } });
    expect(Object.keys(app.pages)).toEqual(["deck"]);
  });

  it("types an entity's calls by the ones it offers, each of them the app's own command's", () => {
    const photo = { photo: { label: "Photo", add_with: ["day"], calls: ["list", "remove"], fields: { day: { type: "text", required: true, hint: "Its day." } } } } as const;
    define_app({
      ...identity,
      entities: photo,
      commands: (command) => ({ add_photo: command({ does: "Adds a photo.", takes: { day: "text" }, run: ({ entities: kept }, { day }) => kept.photo.add(day) }) }),
      pages: { photos: { label: "Photos", shows: "photo", active_as: "photos" } },
      web: { page_parts: { photos: { title: ([id]) => id ?? null } } },
      dev: {
        seed: ({ commands }) => {
          const id: string = commands.add_photo({ day: "2026-12-27" });
          commands.remove_photo(id);
          // @ts-expect-error -- a call the entity leaves out
          commands.update_photo?.(id, {});
        },
      },
    });
    expect(photo.photo.calls).toHaveLength(2);
  });

  it("types move_ for an entity kept in an order alone, with the tree link where it is a tree", () => {
    const ordered = {
      step: { label: "Step", add_with: ["title"], order: "position", fields: { title: { type: "text", required: true, hint: "Its title." }, parent_id: { type: "link", to: "steps", nullable: true, tree: true, hint: "The step above." }, position: { type: "integer", writable: false, hint: "Its place." } } },
      row: { label: "Row", add_with: ["title"], order: "position", calls: ["list", "move"], fields: { title: { type: "text", required: true, hint: "Its title." }, position: { type: "integer", writable: false, hint: "Its place." } } },
      note: { label: "Note", add_with: ["title"], order: "position", fields: { title: { type: "text", required: true, hint: "Its title." }, position: { type: "integer", hint: "Its place." } } },
    } as const;
    define_app({
      ...identity,
      entities: ordered,
      commands: (command) => ({ raise_step: command({ does: "Puts a step first.", takes: { id: "text" }, run: ({ entities: kept }, { id }) => (kept.row.move(id, 1), kept.step.move(id, 0, null)) }) }),
      pages: { steps: { label: "Steps", shows: "step" } },
      dev: {
        seed: ({ commands }) => {
          commands.move_step("a", 0, null);
          commands.move_step("a", null, "b");
          commands.move_row("a");
          // @ts-expect-error -- an entity that is no tree takes no record to go under
          commands.move_row("a", 1, "b");
          // @ts-expect-error -- a place anyone may write keeps no order, so there is no move_
          commands.move_note?.("a", 0);
          // @ts-expect-error -- a call the entity leaves out
          commands.update_row?.("a", {});
        },
      },
    });
    expect(ordered.row.calls).toEqual(["list", "move"]);
  });

  it("types a parsed field as the value it gives, and leaves a created field out of what update_ takes", () => {
    const is_rule = (value: unknown): value is { all: string[] } => typeof value === "object" && value !== null && "all" in value;
    const tagged = {
      tag: { label: "Tag", add_with: ["name", "is_rule", "rule"], must_exist: true, fields: { name: { type: "text", required: true, not_blank: true, hint: "Its name." }, is_rule: { type: "boolean", parsed: true, hint: "Whether a rule gives it." }, rule: { type: "json", nullable: true, parsed: true, check: is_rule, hint: "The rule." }, color: { type: "text", nullable: true, blank_as_null: true, hint: "Its colour." }, is_old: { type: "boolean", hint: "Whether it is old." }, created_at: { type: "text", required: true, created: true, hint: "When it was added." } } },
    } as const;
    define_app({
      ...identity,
      entities: tagged,
      commands: (command) => ({
        count_rules: command({
          does: "Counts the tags a rule gives.",
          run: ({ entities: kept }) => {
            const [first] = kept.tag.list({ is_rule: true });
            const is_rule: boolean | undefined = first?.is_rule;
            const is_old: number | undefined = first?.is_old;
            const rule: { all: string[] } | null | undefined = first?.rule;
            const color: string | null | undefined = first?.color;
            kept.tag.update(kept.tag.add("Invoices", true, { all: [] }), { is_rule: false, rule: { all: ["a"] }, color: null });
            // @ts-expect-error -- a checked field takes only its shape
            kept.tag.update("a", { rule: ["a"] });
            // @ts-expect-error -- the time a record was added is never changed
            kept.tag.update("a", { created_at: "2027-01-01T00:00:00.000Z" });
            return [is_rule, is_old, rule, color].length;
          },
        }),
      }),
      pages: { tags: { label: "Tags", shows: "tag" } },
    });
    expect(tagged.tag.must_exist).toBe(true);
  });

  it("types a choice as its options, leaves a changed field out of what update_ takes, and puts a given id first in add_", () => {
    const routed = {
      route: { label: "Route", add_with: ["name", "mode"], given_id: true, fields: { name: { type: "text", required: true, hint: "Its name." }, mode: { type: "choice", options: ["auto", "ask"], hint: "Whether it asks." }, updated_at: { type: "text", required: true, changed: true, hint: "When it was changed." } } },
      task: { label: "Task", add_with: ["title"], fields: { title: { type: "text", required: true, hint: "Its title." } } },
    } as const;
    define_app({
      ...identity,
      entities: routed,
      commands: (command) => ({
        add_inbox: command({
          does: "Adds the inbox.",
          run: ({ entities: kept }) => {
            const id = kept.route.add("inbox", "Inbox", "auto");
            const mode: "auto" | "ask" | undefined = kept.route.list({ mode: "ask" })[0]?.mode;
            kept.route.update(id, { mode: "ask" });
            // @ts-expect-error -- a choice takes only its options
            kept.route.update(id, { mode: "never" });
            // @ts-expect-error -- a choice takes only its options
            kept.route.add("other", "Other", "never");
            // @ts-expect-error -- the time a record was changed is set, never given
            kept.route.update(id, { updated_at: "2027-01-01T00:00:00.000Z" });
            // @ts-expect-error -- the id comes first
            kept.route.add("Inbox", "auto");
            // @ts-expect-error -- an entity that makes its own ids takes none
            kept.task.add("a", "Water");
            return [id, mode, kept.task.add("Water")].length;
          },
        }),
      }),
      pages: { routes: { label: "Routes", shows: "route" } },
    });
    expect(routed.route.given_id).toBe(true);
  });

  it("types the calls and the record of an entity with a key by that key", () => {
    const keyed = {
      task: { label: "Task", add_with: ["title"], fields: { title: { type: "text", required: true, hint: "Its title." } } },
      task_tag: { label: "Task tag", key: ["task_id", "rank"], add_with: ["note"], fields: { task_id: { type: "link", to: "tasks", hint: "The task." }, rank: { type: "integer", required: true, hint: "Its rank." }, note: { type: "text", hint: "A note." } } },
    } as const;
    define_app({
      ...identity,
      entities: keyed,
      commands: (command) => ({
        tag_first: command({
          does: "Tags the first task.",
          run: ({ entities: kept }) => {
            const task = kept.task.add("Water");
            kept.task_tag.add(task, 1, "first");
            const rank: number = kept.task_tag.get(task, 1).rank;
            kept.task_tag.update(task, 1, { note: "changed" });
            kept.task_tag.remove(task, 1);
            // @ts-expect-error -- a record with a key has no id
            const id: string | undefined = kept.task_tag.list({ task_id: task })[0]?.id;
            // @ts-expect-error -- every field of the key is given
            kept.task_tag.get(task);
            // @ts-expect-error -- the key comes first, in its order
            kept.task_tag.add("first", task, 1);
            // @ts-expect-error -- update_ takes no field of the key
            kept.task_tag.update(task, 1, { rank: 2 });
            // @ts-expect-error -- add_ gives back no id
            const added: string = kept.task_tag.add(task, 2, "second");
            return [rank, added, id].length;
          },
        }),
      }),
      pages: { tasks: { label: "Tasks", shows: "task" } },
    });
    define_app({
      ...identity,
      entities: { ...keyed, pair: { label: "Pair", key: ["one", "two"], fields: { one: { type: "text", required: true, hint: "One." }, two: { type: "text", required: true, hint: "Two." } } } },
      commands: (command) => ({
        // @ts-expect-error -- an entity whose fields are all part of its key has no update_
        pair_up: command({ does: "Pairs.", run: ({ entities: kept }) => kept.pair.update("a", "b", {}) }),
      }),
      daemon: {
        on: {
          "task.changed": (_tools, task) => task.title,
          // @ts-expect-error -- an entity with a key has no events
          "task_tag.changed": () => undefined,
        },
      },
      pages: { tasks: { label: "Tasks", shows: "task" } },
    });
    expect(keyed.task_tag.key).toEqual(["task_id", "rank"]);
  });

  it("types a view by the commands with no part before it", () => {
    define_app({ ...identity, entities, commands: (command) => ({ count_all: command({ does: "Counts.", run: () => 1 }) }), pages: { deck: { label: "Deck", shows: "deck" } }, web: { views: { deck: ({ commands }, parts) => String(commands.count_all().then((count) => count + parts.length)) } } });
  });
});
