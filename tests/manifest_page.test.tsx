// @vitest-environment jsdom
// A manifest's pages as a person sees them: a record's table and form, the one text, the app's own view and its keys.

import "../src/web/react/test_stubs.ts";

import { DatabaseSync } from "node:sqlite";

import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { define_app, type Manifest } from "../src/app/manifest.ts";
import { build_app } from "../src/app/manifest_app.ts";
import type { PageApi } from "../src/app/protocol.ts";
import { manifest_pages } from "../src/app/web/manifest_page.tsx";
import { data_watch, set_page_api } from "../src/app/web/page.ts";

afterEach(cleanup);
beforeEach(() => void (location.hash = ""));

const shortcut = vi.fn();

const manifest: Manifest = define_app({
  id: "x-notes",
  name: "X-Notes",
  description: "Notes",
  summary: "Serves X-Notes.",
  instructions: "Holds notes.",
  data_name: "notes",
  ports: { server: 7800, sync: 27801 },
  server_example: "https://notes.example.org",
  entities: {
    task: { label: "Task", add_with: ["title"], fields: { title: { type: "text", required: true, title: true, hint: "" }, place: { type: "text", hint: "" } } },
    pad: { label: "Pad", single: true, body: "text", fields: { text: { type: "text", hint: "", placeholder: "Write anything" } } },
  },
  commands: (command) => ({ get_task_count: command({ does: "Counts the tasks.", run: ({ entities }) => entities.task.list().length }) }),
  pages: { chores: { label: "Chores", shows: "task", subtitle: "What is left to do." }, pad: { label: "Pad", shows: "pad", in_sidebar: false }, deck: { label: "Deck", shows: "deck" }, history: { label: "History", shows: "history" } },
  web: {
    views: { deck: ({ commands, entities, open }, parts) => <button type="button" onClick={async () => open(`${parts[0]}/${await commands.get_task_count()}/${(await entities.task.list()).length}`)}>Deal</button> },
    shortcuts: { "ctrl+k": (tools) => void shortcut(typeof tools.commands.get_task_count) },
    default_page: "deck",
  },
});

const app = build_app(manifest, { version: "1.0.0", migrations: [{ name: "1", statements: ["CREATE TABLE tasks (id text PRIMARY KEY NOT NULL, title text NOT NULL, place text DEFAULT '' NOT NULL)", "CREATE TABLE pads (id text PRIMARY KEY NOT NULL, text text DEFAULT '' NOT NULL)"] }] });

// The page on a store of its own, each call answered as a host answers it.
let database = new DatabaseSync(":memory:");
const database_of = () => database;

function open_page(shown: Manifest = manifest, built = app) {
  database = new DatabaseSync(":memory:");
  built.open_store(database);
  const bound = built.bind_methods(() => database, () => data_watch.bump()) as unknown as Record<string, (...args: unknown[]) => unknown>;
  const calls = Object.fromEntries(Object.entries(bound).map(([name, call]) => [name, async (...args: unknown[]) => call(...args)]));
  set_page_api({ host: "web", calls: calls as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
  const pages = manifest_pages(shown, built);
  return { bound, pages, view: (id: string, parts: string[] = []) => render(pages.pages.find((page) => page.id === id)!.view(parts)) };
}

describe("manifest_pages", () => {
  it("lists the pages in the manifest's order, with what else the page says of itself", () => {
    const { pages } = open_page();
    expect(pages.pages.map(({ id, label, in_sidebar }) => [id, label, in_sidebar])).toEqual([["chores", "Chores", undefined], ["pad", "Pad", false], ["deck", "Deck", undefined], ["history", "History", undefined]]);
    expect(pages.default_page).toBe("deck");
  });

  it("lists a record's rows and adds one through its form, the fields beyond add's own included", async () => {
    const { bound, view } = open_page();
    bound.add_task!("Wash up");
    view("chores");
    expect(await screen.findByText("Wash up")).toBeTruthy();
    expect(screen.getByText("What is left to do.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
    fireEvent.change(await screen.findByLabelText("Title"), { target: { value: "Dry up" } });
    fireEvent.change(screen.getByLabelText("Place"), { target: { value: "Kitchen" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(bound.list_tasks!()).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Dry up", place: "Kitchen" })])));
  });

  it("opens the one text with what its field shows while empty", async () => {
    const { view } = open_page();
    view("pad");
    await waitFor(() => expect(document.querySelector('[placeholder="Write anything"], [data-placeholder="Write anything"]')).toBeTruthy());
  });

  it("lets the one text fill the window, and no other page", () => {
    const { pages } = open_page();
    expect(pages.pages.filter((page) => page.contained).map((page) => page.id)).toEqual(["pad"]);
    expect(pages.pages.find((page) => page.id === "pad")!.view_key!(["a"])).toBe("");
  });

  it("gives the app's own view its commands, entities and the route's parts", async () => {
    const { bound, view } = open_page();
    bound.add_task!("Wash up");
    view("deck", ["left"]);
    fireEvent.click(screen.getByRole("button", { name: "Deal" }));
    await waitFor(() => expect(location.hash).toBe("#/left/1/1"));
  });

  it("runs a shortcut with the page's tools", () => {
    const { pages } = open_page();
    renderHook(() => pages.use_chrome!([]));
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(shortcut).toHaveBeenCalledWith("function");
  });

  it("takes what else a page says, in data and in web.page_parts", () => {
    const use_badge = () => 3;
    const said: Manifest = { ...manifest, pages: { ...manifest.pages, deck: { label: "Deck", shows: "deck", contained: true, active_as: "chores" } }, web: { ...manifest.web, page_parts: { deck: { use_badge, children: [{ id: "left", label: "Left" }] } } } };
    expect(manifest_pages(said, app).pages.find((page) => page.id === "deck")).toMatchObject({ contained: true, active_as: "chores", use_badge, children: [{ id: "left" }] });
    expect(() => manifest_pages({ ...manifest, web: { page_parts: { lost: {} } } }, app)).toThrow("web.page_parts names lost, which is none of its pages");
  });

  it("picks a link from the entities it points at, and offers only what the entity's calls allow", async () => {
    const linked: Manifest = {
      ...manifest,
      entities: {
        task: { label: "Task", add_with: ["title"], fields: { title: { type: "text", required: true, title: true, hint: "" } } },
        note: { label: "Note", add_with: ["title"], fields: { title: { type: "text", required: true, title: true, hint: "" }, task_id: { type: "link", to: "tasks", nullable: true, hint: "" } } },
        photo: { label: "Photo", add_with: ["day"], calls: ["list"], fields: { day: { type: "text", title: true, hint: "" } } },
      },
      commands: () => ({}),
      pages: { notes: { label: "Notes", shows: "note" }, photos: { label: "Photos", shows: "photo" } },
      web: {},
    };
    const made = build_app(linked, { version: "1.0.0", migrations: [{ name: "1", statements: ["CREATE TABLE tasks (id text PRIMARY KEY NOT NULL, title text NOT NULL)", "CREATE TABLE notes (id text PRIMARY KEY NOT NULL, title text NOT NULL, task_id text)", "CREATE TABLE photos (id text PRIMARY KEY NOT NULL, day text DEFAULT '' NOT NULL)"] }] });
    const { bound, view } = open_page(linked, made);
    const task = bound.add_task!("Wash up") as string;
    const note = bound.add_note!("Buy soap") as string;
    bound.update_note!(note, { task_id: task });
    (made.own_calls.add_photo as unknown as (from: unknown, day: string) => string)(database_of(), "2026-12-27");

    view("notes");
    expect(await screen.findByText("Buy soap")).toBeTruthy();
    expect(screen.getByText("Wash up")).toBeTruthy();
    cleanup();
    view("photos");
    expect(await screen.findByText("2026-12-27")).toBeTruthy();
    for (const name of [/^add photo/i, /^edit/i, /^(delete|remove)/i]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("offers no Add button for an entity whose add_ takes an id from its caller", async () => {
    const coded: Manifest = { ...manifest, entities: { code: { label: "Code", add_with: ["title"], given_id: true, fields: { title: { type: "text", required: true, title: true, hint: "" } } } }, commands: () => ({}), pages: { codes: { label: "Codes", shows: "code" } }, web: {} };
    const made = build_app(coded, { version: "1.0.0", migrations: [{ name: "1", statements: ["CREATE TABLE codes (id text PRIMARY KEY NOT NULL, title text NOT NULL)"] }] });
    const { bound, view } = open_page(coded, made);
    bound.add_code!("a1", "First");

    view("codes");
    expect(await screen.findByText("First")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^add code/i })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^edit/i }).length).toBe(1);
  });

  it("refuses a page that shows nothing the app has", () => {
    expect(() => manifest_pages({ ...manifest, pages: { lost: { label: "Lost", shows: "lost" } } }, app)).toThrow("which is none of its entities or views");
  });
});
