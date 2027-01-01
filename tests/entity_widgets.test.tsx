// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { entity_widget_problem, read_widget_records, type EntityWidget } from "../src/app/entity_widgets.ts";
import { single_entity_feature } from "../src/app/single_entity.ts";
import { EntityWidgetView } from "../src/app/web/entity_widget.tsx";
import { RecordsPage } from "../src/app/web/records_page.tsx";
import { home_widget, markdown_rows, save_home_edit, type HomeEdit } from "../src/app/home_widgets.ts";
import { start_home_screen, type HomeWidgetsPlugin } from "../src/app/web/home_screen.ts";
import { data_watch, set_page_api } from "../src/app/web/page.ts";
import type { PageApi } from "../src/app/protocol.ts";
import type { WidgetSpec } from "../src/app/widgets.ts";
import { define_entity } from "../src/entity.ts";
import { leaf } from "../src/filter.ts";

afterEach(cleanup);
beforeEach(() => void (location.hash = ""));

// ============================================================================
// Sample
// ============================================================================

const chore = define_entity({
  name: "chore",
  plural: "chores",
  label: "Chore",
  table: "chores",
  fields: {
    title: { type: "text", title: true, hint: "" },
    day: { type: "date", nullable: true, hint: "" },
    room: { type: "choice", options: ["kitchen", "living_room"], hint: "" },
    done: { type: "boolean", hint: "" },
    notes: { type: "markdown", hint: "" },
  },
  add_with: ["title"],
  order: "title",
});
const pad = single_entity_feature({ name: "pad", label: "Pad", table: "pads", fields: { text: { type: "markdown", hint: "" } }, text_field: "text", migrations: ["CREATE TABLE pads (id TEXT PRIMARY KEY, text TEXT NOT NULL DEFAULT '')"], link_scheme: "x-sample" });

const chores = [
  { id: "c1", title: "Dust & sweep", day: "2026-12-28", room: "living_room", done: 0, notes: "" },
  { id: "c2", title: "Mop", day: "2026-12-26", room: "kitchen", done: 1, notes: "" },
  { id: "c3", title: "Wipe", day: "2026-12-27", room: "kitchen", done: 0, notes: "" },
];

const to_do: EntityWidget = { entity: chore, filter: leaf("done", "is", 0), sort: [{ field: "day" }], limit: 5 };

function sample_page(text = "Milk") {
  const calls = { list_chores: vi.fn(async () => chores), update_chore: vi.fn(async (_id: string, _changes: object) => undefined), get_pad: vi.fn(async () => ({ id: "pad", text })), update_pad: vi.fn(async (_changes: { text: string }) => undefined) };
  set_page_api({ host: "android", calls: calls as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
  return calls;
}

const spec = (shows: EntityWidget): WidgetSpec & { shows: EntityWidget } => ({ id: "one", name: "One", sizes: ["medium"], places: ["home_screen"], shows });

// ============================================================================
// Records
// ============================================================================

describe("the records a widget shows", () => {
  it("are read with the entity's list call, filtered, sorted and cut", async () => {
    const calls = sample_page();
    expect((await read_widget_records(to_do, calls)).map((record) => record.id)).toEqual(["c3", "c1"]);
    expect((await read_widget_records({ ...to_do, limit: 1 }, calls)).map((record) => record.id)).toEqual(["c3"]);
    expect(await read_widget_records({ entity: chore }, calls)).toEqual(chores);
    expect(await read_widget_records({ entity: pad.entity }, calls)).toEqual([{ id: "pad", text: "Milk" }]);
  });

  it("are filtered and sorted by a parsed field as by any other", async () => {
    const fields = { title: { type: "text", title: true, hint: "" }, done: { type: "boolean", parsed: true, hint: "" }, steps: { type: "json", parsed: true, hint: "" } } as const;
    const entity = define_entity({ name: "job", plural: "jobs", label: "Job", table: "jobs", fields, add_with: ["title"], order: "title" });
    const jobs = [{ id: "j1", title: "Dust", done: true, steps: ["b"] }, { id: "j2", title: "Mop", done: false, steps: ["a"] }, { id: "j3", title: "Wipe", done: true, steps: [] }];
    const ids = async (widget: Omit<EntityWidget, "entity">) => ((await read_widget_records({ entity, ...widget }, { list_jobs: async () => jobs })) as { id: string }[]).map((record) => record.id);

    expect(await ids({ filter: leaf("done", "is", 1) })).toEqual(["j1", "j3"]);
    expect(await ids({ filter: leaf("done", "is", true) })).toEqual(["j1", "j3"]);
    expect(await ids({ filter: leaf("done", "is", 0) })).toEqual(["j2"]);
    expect(await ids({ filter: leaf("done", "is", false) })).toEqual(["j2"]);
    expect(await ids({ sort: [{ field: "done" }, { field: "title", descending: true }] })).toEqual(["j2", "j3", "j1"]);
    expect(await ids({ sort: [{ field: "steps" }] })).toEqual(["j2", "j1", "j3"]);
    expect((await read_widget_records({ entity, filter: leaf("done", "is", 0) }, { list_jobs: async () => jobs }))[0]).toBe(jobs[1]);
  });

  it("must be of fields the entity has, and the one record takes no choice of any", () => {
    expect(entity_widget_problem(to_do)).toBeNull();
    expect(entity_widget_problem({ entity: chore, fields: ["due"] })).toContain("the field due");
    expect(entity_widget_problem({ entity: { ...chore, key: ["title"] } })).toBe("shows Chore, whose records have a key and no id");
    expect(() => RecordsPage({ entity: { ...chore, key: ["title"] }, add_with: [], title: "Chores" })).toThrow("Chore has a key: a page shows only records with an id.");
    expect(entity_widget_problem({ entity: chore, filter: leaf("due", "is", 0) })).toContain("the field due");
    expect(entity_widget_problem({ entity: chore, filter: leaf("done", "eq", 0) })).toContain("operator eq");
    expect(entity_widget_problem({ entity: chore, limit: 0 })).toContain("limit");
    expect(entity_widget_problem({ entity: pad.entity, limit: 3 })).toContain("the one Pad");
  });
});

// ============================================================================
// On the page
// ============================================================================

describe("an entity's widget on the page", () => {
  it("draws the records in its order with the fields it names, a tick saving at once", async () => {
    const calls = sample_page();
    render(<EntityWidgetView widget={{ ...to_do, fields: ["done", "title"] }} />);

    const rows = (await screen.findAllByRole("row")).slice(1).map((row) => row.textContent);
    expect(rows).toEqual([expect.stringContaining("Wipe"), expect.stringContaining("Dust & sweep")]);
    expect(screen.queryByText("Kitchen")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Wipe done" }));
    await waitFor(() => expect(calls.update_chore).toHaveBeenCalledWith("c3", { done: true }));
  });

  it("draws the one record's text, saving itself", async () => {
    sample_page();
    render(<EntityWidgetView widget={{ entity: pad.entity }} />);
    expect((await screen.findByRole("textbox", { name: "Pad" })).textContent).toContain("Milk");
  });
});

// ============================================================================
// On Android's home screen
// ============================================================================

describe("Markdown as home-screen rows", () => {
  it("gives a row to each heading, paragraph and list item, a task's box as its tick and nesting as depth", () => {
    expect(markdown_rows("# Shop\n\nGet **milk**\n\n- [x] Bread\n- [ ] Eggs\n  - six\n\n2. b\n3. c")).toEqual([
      { html: "<b>Shop</b>" },
      { html: "Get <strong>milk</strong>" },
      { html: "Bread", done: true, tick: "0:Bread" },
      { html: "Eggs", done: false, tick: "1:Eggs" },
      { html: "• six", depth: 1 },
      { html: "2. b" },
      { html: "3. c" },
    ]);
  });

  it("keeps code's lines apart, tables one row a line, and shows raw HTML as written", () => {
    expect(markdown_rows("```\na\nb\n```")).toEqual([{ html: "<tt>a<br>b</tt>" }]);
    expect(markdown_rows("|a|b|\n|-|-|\n|1|2|")).toEqual([{ html: "a · b" }, { html: "1 · 2" }]);
    expect(markdown_rows("a <script>x</script>")[0]!.html).toContain("&lt;script&gt;");
    expect(markdown_rows("<div>x</div>")).toEqual([{ html: "&lt;div&gt;x&lt;/div&gt;" }]);
  });

  it("keeps a quote's and an item's blocks in one row, a picture as its words, and leaves out rules", () => {
    expect(markdown_rows("> a\n>\n> b\n\n---\n\n- [ ] one\n\n  two ![a cat](cat.png)")).toEqual([{ html: "a<br>b" }, { html: "one<br>two a cat", done: false, tick: "0:one" }]);
  });
});

// The Android side: the edits it keeps, and how it tells the page of one.
function fake_plugin(edits: HomeEdit[] = []) {
  let edited = (): void => {};
  const plugin = {
    set: vi.fn<HomeWidgetsPlugin["set"]>(async ({ saved }) => void edits.splice(0, edits.filter((edit) => edit.id <= saved).length)),
    get_edits: vi.fn(async () => ({ edits: [...edits] })),
    addListener: (_event: "edited", listener: () => void) => void (edited = listener),
  };
  return { plugin, edit: (edit: HomeEdit) => (edits.push(edit), edited()) };
}

describe("a tick changed on the home screen", () => {
  it("changes the record's field, and nothing once the record is gone", async () => {
    const calls = sample_page();
    await save_home_edit(spec(to_do), calls, { id: 1, widget: "one", tick: "c1", done: true });
    await save_home_edit(spec(to_do), calls, { id: 2, widget: "one", tick: "gone", done: true });
    expect(calls.update_chore.mock.calls).toEqual([["c1", { done: true }]]);
  });

  it("changes the text's own task, found again by its words after the text changed", async () => {
    const calls = sample_page("Hello\n- [ ] Eggs\n- [ ] Milk: 2");
    await save_home_edit(spec({ entity: pad.entity }), calls, { id: 1, widget: "one", tick: "0:Milk: 2", done: true });
    await save_home_edit(spec({ entity: pad.entity }), calls, { id: 2, widget: "one", tick: "0:Bread", done: true });
    expect(calls.update_pad.mock.calls).toEqual([[{ text: "Hello\n- [ ] Eggs\n- [x] Milk: 2" }]]);
  });

  it("is saved when the page opens and while it is open, and forgotten only then", async () => {
    const calls = sample_page("- [ ] Milk");
    const { plugin, edit } = fake_plugin([{ id: 4, widget: "one", tick: "0:Milk", done: true }]);
    await start_home_screen({ id: "x-sample", widgets: [spec({ entity: pad.entity })] }, { lifecycle: { addListener: () => undefined }, plugin });
    await vi.waitFor(() => expect(plugin.set.mock.lastCall?.[0].saved).toBe(4));
    expect(calls.update_pad.mock.calls).toEqual([[{ text: "- [x] Milk" }]]);

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    calls.update_pad.mockRejectedValueOnce(new Error("no daemon"));
    edit({ id: 5, widget: "one", tick: "0:Milk", done: true });
    await vi.waitFor(() => expect(calls.update_pad).toHaveBeenCalledTimes(2));
    expect(plugin.set).toHaveBeenCalledTimes(1);
    data_watch.bump();
    await vi.waitFor(() => expect(plugin.set.mock.lastCall?.[0].saved).toBe(5), { timeout: 3000 });
  });

  it("is left to the app's own daemon where it keeps the data", async () => {
    sample_page();
    const { plugin } = fake_plugin([{ id: 4, widget: "one", tick: "0:Milk", done: true }]);
    await start_home_screen({ id: "x-sample", phone: "daemon", widgets: [spec({ entity: pad.entity })] }, { lifecycle: { addListener: () => undefined }, plugin });
    expect(plugin.get_edits).not.toHaveBeenCalled();
  });
});

describe("a widget on the home screen", () => {
  it("shows records as a title, a tick and the other fields, each opening its item", async () => {
    const calls = sample_page();
    const shown = await home_widget(spec({ ...to_do, limit: 2 }), calls, "x-sample");
    expect(shown).toMatchObject({ name: "One", link: "", empty: "No chores yet" });
    expect(shown.rows[1]).toEqual({ html: "Dust &amp; sweep", done: false, tick: "c1", detail: expect.stringMatching(/2026.* · Living room$/), link: "x-sample://chore/c1" });
  });

  it("shows the one record's text, opening it", async () => {
    const calls = sample_page("- [ ] Milk");
    expect(await home_widget(spec({ entity: pad.entity, empty: "Write anything" }), calls, "x-sample")).toEqual({ name: "One", empty: "Write anything", link: "x-sample://pad/pad", rows: [{ html: "Milk", done: false, tick: "0:Milk" }] });
  });

  it("is handed over at the start and after a change that alters it, and a failure is tried again on the next", async () => {
    const calls = sample_page("One");
    const { plugin } = fake_plugin();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await start_home_screen({ id: "x-sample", widgets: [spec({ entity: pad.entity })] }, { lifecycle: { addListener: () => undefined }, plugin });
    await vi.waitFor(() => expect(plugin.set).toHaveBeenCalledTimes(1));

    data_watch.bump();
    data_watch.bump();
    await vi.waitFor(() => expect(plugin.get_edits).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(plugin.set).toHaveBeenCalledTimes(1);

    plugin.set.mockRejectedValueOnce(new Error("gone"));
    calls.get_pad.mockResolvedValue({ id: "pad", text: "Two" });
    data_watch.bump();
    await vi.waitFor(() => expect(plugin.set).toHaveBeenCalledTimes(2), { timeout: 3000 });
    data_watch.bump();
    await vi.waitFor(() => expect(plugin.set).toHaveBeenCalledTimes(3), { timeout: 3000 });
    expect(plugin.set.mock.lastCall![0].widgets.one!.rows).toEqual([{ html: "Two" }]);
  });

  it("opens the item its tap names, on a cold start and while the app is open, but leaves a page loaded again in place", async () => {
    let open = (_event: { url: string }): void => {};
    const lifecycle = { addListener: (event: string, listener: never) => void (event === "appUrlOpen" && (open = listener)), getLaunchUrl: async () => ({ url: "x-sample://pad/pad" }) };
    await start_home_screen({ id: "x-sample" }, { lifecycle });
    expect(location.hash).toBe("#/pad/pad");
    open({ url: "x-sample://chore/c1" });
    expect(location.hash).toBe("#/chore/c1");
    open({ url: "x-sample://link?a=1" });
    open({ url: "other://pad/pad" });
    expect(location.hash).toBe("#/chore/c1");
    await start_home_screen({ id: "x-sample" }, { lifecycle });
    expect(location.hash).toBe("#/chore/c1");
  });
});
