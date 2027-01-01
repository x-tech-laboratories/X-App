// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { DatabaseSync } from "node:sqlite";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { define_app, type Manifest } from "../src/app/manifest.ts";
import { build_app } from "../src/app/manifest_app.ts";
import type { PageApi } from "../src/app/protocol.ts";
import { AppView } from "../src/app/web/app_page.tsx";
import { manifest_pages } from "../src/app/web/manifest_page.tsx";
import { data_watch, set_page_api } from "../src/app/web/page.ts";
import { close_all_dialogs } from "../src/web/react/dialog.tsx";
import { append_markdown } from "../src/web/markdown_text.ts";

const manifest = define_app({
  id: "x-list", name: "X-List", description: "Lists", summary: "Serves X-List.", instructions: "Holds lists.", data_name: "lists",
  ports: { server: 7801, sync: 27802 }, server_example: "https://list.example.org",
  entities: {
    task: { label: "Task", add_with: ["title"], fields: { title: { type: "text", required: true, title: true, hint: "" }, count: { type: "integer", hint: "" }, urgent: { type: "boolean", hint: "" }, due: { type: "date", nullable: true, hint: "" }, state: { type: "choice", options: ["open", "done"], hint: "" }, extra: { type: "json", hint: "" }, made: { type: "text", created: true, hint: "" } } },
    pad: { label: "Pad", single: true, body: "text", fields: { text: { type: "markdown", hint: "" }, color: { type: "text", hint: "" } } },
  },
  pages: { tasks: { label: "Tasks", shows: "task" }, scratch: { label: "Scratch", shows: "pad" } },
});
const app = build_app(manifest, {
  version: "1.0.0",
  migrations: [{ name: "1", statements: ["CREATE TABLE tasks (id text PRIMARY KEY NOT NULL, title text NOT NULL, count integer DEFAULT 0 NOT NULL, urgent integer DEFAULT 0 NOT NULL, due text, state text DEFAULT 'open' NOT NULL, extra text DEFAULT '[]' NOT NULL, made text DEFAULT '' NOT NULL)", "CREATE TABLE pads (id text PRIMARY KEY NOT NULL, text text DEFAULT '' NOT NULL, color text DEFAULT '' NOT NULL)"] }],
});

// The whole page on a store of its own, as the desktop app shows it.
function open_app() {
  const database = new DatabaseSync(":memory:");
  app.open_store(database);
  const bound = app.bind_methods(() => database, () => data_watch.bump()) as unknown as Record<string, (...args: unknown[]) => unknown>;
  const calls = Object.fromEntries(Object.entries(bound).map(([name, call]) => [name, async (...args: unknown[]) => call(...args)]));
  set_page_api({ host: "desktop", calls: calls as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
  render(<AppView pages={manifest_pages(manifest, app)} />);
  return bound;
}

const follow = (route: string) => act(async () => {
  location.hash = route;
  await new Promise((resolve) => setTimeout(resolve, 20));
});

afterEach(() => {
  cleanup();
  close_all_dialogs();
  location.hash = "";
});

describe("a link that adds", () => {
  it("adds text to the end of the one record only once the user agrees, and asks once", async () => {
    const bound = open_app();
    bound.update_pad!({ text: "- Eggs" });
    await follow("#/pad/add?text=-%20Milk");

    expect(await screen.findByRole("dialog", { name: "Add to Pad?" })).toBeTruthy();
    expect(screen.getByText("- Milk")).toBeTruthy();
    expect(location.hash).toBe("#/scratch");
    expect(bound.get_pad!()).toMatchObject({ text: "- Eggs" });

    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(bound.get_pad!()).toMatchObject({ text: "- Eggs\n- Milk" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("asks, or says why not, when the app opens on the link", async () => {
    location.hash = "#/pad/add?text=Early";
    open_app();
    expect(await screen.findByRole("dialog", { name: "Add to Pad?" })).toBeTruthy();
    cleanup();
    close_all_dialogs();

    location.hash = "#/pad/add?color=red";
    open_app();
    expect((await screen.findAllByText(/^This link gives Pad/)).length).toBeGreaterThan(0);
  });

  it("adds nothing when the user cancels", async () => {
    const bound = open_app();
    await follow("#/task/add?title=Nope");
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(bound.list_tasks!()).toEqual([]);
  });

  it("adds a record with each value as its field's type", async () => {
    const bound = open_app();
    await follow("#/task/add?title=Call&count=3&urgent=true&due=2026-12-28&state=done");
    fireEvent.click(await screen.findByRole("button", { name: "Add" }));
    await waitFor(() => expect(bound.list_tasks!()).toEqual([expect.objectContaining({ title: "Call", count: 3, urgent: 1, due: "2026-12-28", state: "done" })]));
  });

  it.each([
    ["#/task/add?title=A&count=1.5", "count"],
    ["#/task/add?title=A&due=soon", "due"],
    ["#/task/add?title=A&extra=%5B%5D", "extra"],
    ["#/task/add?title=A&made=2020-01-01", "made"],
    ["#/task/add?title=A&__proto__=1", "__proto__"],
    ["#/pad/add?text=A&color=red", "color"],
    ["#/task/add?count=1", "title"],
  ])("refuses %s, saying why, and asks nothing", async (route, named) => {
    open_app();
    await follow(route);
    expect((await screen.findAllByText(new RegExp(`^This link .*${named}`))).length).toBeGreaterThan(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("has none for an entity with a key, which a view of the app's own draws", () => {
    const keyed: Manifest = {
      ...manifest,
      entities: { cost: { label: "Cost", key: ["year"], add_with: ["amount"], fields: { year: { type: "integer", required: true, hint: "" }, amount: { type: "integer", hint: "" } } } },
      pages: { costs: { label: "Costs", shows: "cost" } },
      web: { views: { cost: () => <p>Costs</p> } },
    };
    const built = build_app(keyed, { version: "1.0.0", migrations: [{ name: "1", statements: ["CREATE TABLE costs (year integer PRIMARY KEY NOT NULL, amount integer DEFAULT 0 NOT NULL)"] }] });
    expect(manifest_pages(keyed, built).link_adds).toEqual({});
  });
});

describe("append_markdown", () => {
  it("goes on with a list, and starts a paragraph after anything else", () => {
    expect(append_markdown("- [ ] a\n", "- b")).toBe("- [ ] a\n- b");
    expect(append_markdown("- a", "Words")).toBe("- a\n\nWords");
    expect(append_markdown("Words\n\n", "- a\n")).toBe("Words\n\n- a");
    expect(append_markdown("", "a")).toBe("a");
    expect(append_markdown("a", " ")).toBe("a");
  });
});
