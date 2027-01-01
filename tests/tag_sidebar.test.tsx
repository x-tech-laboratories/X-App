// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ContextMenus } from "../src/web/react/menus.tsx";
import { DataTable } from "../src/web/react/table.tsx";
import { tag_group_columns, TagSidebar, type SidebarTag, type SidebarTagGroup } from "../src/web/react/tag_sidebar.tsx";

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(cleanup);

const groups: SidebarTagGroup[] = [
  { id: "g1", name: "Area", position: 0, is_rule: false },
  { id: "g2", name: "Filters", position: 1, is_rule: true },
];

const tags: SidebarTag[] = [
  { id: "t1", group_id: "g1", parent_id: null, name: "Work", color: "#3b82f6", icon: "💼", position: 0 },
  { id: "t2", group_id: "g1", parent_id: null, name: "Home", color: null, icon: null, position: 1 },
  { id: "t3", group_id: "g2", parent_id: null, name: "Untagged", color: null, icon: null, position: 0, is_rule: true },
];

test("TagSidebar renders groups and tags with counts, rule badge, quick-add, multi-select, and context menu", () => {
  const on_select_tag = vi.fn();
  const on_add_group = vi.fn();
  const on_edit_group = vi.fn();
  const on_delete_group = vi.fn();
  const on_move_group = vi.fn();
  const on_quick_add_tag = vi.fn();
  const on_add_rule_tag = vi.fn();
  const on_edit_tag = vi.fn();
  const on_delete_tag = vi.fn();
  const on_move_tag = vi.fn();

  render(
    <>
      <TagSidebar
        groups={groups}
        tags={tags}
        selected_ids={new Set(["t1"])}
        counts={new Map([["t1", 4], ["t3", 2]])}
        collapsed_pref="test-tag-sidebar"
        on_select_tag={on_select_tag}
        on_add_group={on_add_group}
        on_edit_group={on_edit_group}
        on_delete_group={on_delete_group}
        on_move_group={on_move_group}
        on_quick_add_tag={on_quick_add_tag}
        on_add_rule_tag={on_add_rule_tag}
        on_edit_tag={on_edit_tag}
        on_delete_tag={on_delete_tag}
        on_move_tag={on_move_tag}
      />
      <ContextMenus />
    </>,
  );

  const tree = screen.getByRole("tree", { name: "Tags" });
  expect(within(tree).getByText("Area")).toBeTruthy();
  expect(within(tree).getByText("Filters")).toBeTruthy();
  expect(within(tree).getByText("Work")).toBeTruthy();
  expect(within(tree).getByText("4")).toBeTruthy();
  expect(within(tree).getByText("ƒ")).toBeTruthy();

  // Click tag selects it; Ctrl+click selects with multi=true.
  fireEvent.click(within(tree).getByText("Home"));
  expect(on_select_tag).toHaveBeenLastCalledWith(tags[1], false);
  fireEvent.click(within(tree).getByText("Home"), { ctrlKey: true });
  expect(on_select_tag).toHaveBeenLastCalledWith(tags[1], true);

  // Quick-add tag under manual group.
  fireEvent.click(within(tree).getByRole("button", { name: "Add a tag to Area" }));
  const input = within(tree).getByLabelText("New tag");
  fireEvent.change(input, { target: { value: "Fitness" } });
  fireEvent.submit(input.closest("form")!);
  expect(on_quick_add_tag).toHaveBeenCalledWith({ group_id: "g1", parent_id: null }, "Fitness");

  // Add button on rule group calls on_add_rule_tag.
  fireEvent.click(within(tree).getByRole("button", { name: "Add a tag to Filters" }));
  expect(on_add_rule_tag).toHaveBeenCalledWith({ group_id: "g2", parent_id: null });

  // New group footer button calls on_add_group.
  fireEvent.click(screen.getByRole("button", { name: "New group" }));
  expect(on_add_group).toHaveBeenCalledOnce();

  // Double-click edits group or tag.
  fireEvent.doubleClick(within(tree).getByText("Area"));
  expect(on_edit_group).toHaveBeenCalledWith(groups[0]);
  fireEvent.doubleClick(within(tree).getByText("Work"));
  expect(on_edit_tag).toHaveBeenCalledWith(tags[0]);
});

test("TagSidebar hands a move its whole place among the new siblings beside the sort key", () => {
  const on_move_group = vi.fn();
  const on_move_tag = vi.fn();
  const three: SidebarTagGroup[] = [...groups, { id: "g3", name: "Later", position: 2 }];
  const noop = () => {};
  render(
    <>
      <TagSidebar groups={three} tags={tags} selected_ids={new Set()} collapsed_pref="test-tag-sidebar-places" on_select_tag={noop} on_add_group={noop} on_edit_group={noop} on_delete_group={noop} on_move_group={on_move_group} on_quick_add_tag={noop} on_edit_tag={noop} on_delete_tag={noop} on_move_tag={on_move_tag} />
      <ContextMenus />
    </>,
  );
  const tree = screen.getByRole("tree", { name: "Tags" });

  fireEvent.contextMenu(within(tree).getByText("Area"));
  fireEvent.click(screen.getByText("Move down"));
  expect(on_move_group).toHaveBeenLastCalledWith(three[0], 1.5, 1);

  fireEvent.contextMenu(within(tree).getByText("Later"));
  fireEvent.click(screen.getByText("Move up"));
  expect(on_move_group).toHaveBeenLastCalledWith(three[2], 0.5, 1);

  const row_of = (name: string) => within(tree).getByText(name);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 100, height: 40, bottom: 140, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => ({}) });
  for (const type of ["dragStart", "dragOver", "drop"] as const) {
    const event = createEvent[type](row_of(type === "dragStart" ? "Work" : "Filters"));
    Object.defineProperty(event, "clientY", { value: 120 });
    fireEvent(row_of(type === "dragStart" ? "Work" : "Filters"), event);
  }
  expect(on_move_tag).toHaveBeenLastCalledWith(tags[0], null, 2, "g2", 1);
  vi.restoreAllMocks();
});

test("tag_group_columns builds one sortable, chip-rendering DataTable column per tag group", () => {
  interface Row {
    id: string;
    title: string;
    tag_ids: string[];
  }
  const rows: Row[] = [
    { id: "r1", title: "Alpha", tag_ids: ["t1"] },
    { id: "r2", title: "Beta", tag_ids: [] },
  ];
  const group_cols = tag_group_columns<Row, SidebarTagGroup>({
    groups,
    tags_for: (row, group) => tags.filter((tag) => tag.group_id === group.id && row.tag_ids.includes(tag.id)),
  });
  expect(group_cols.map((col) => col.id)).toEqual(["group:g1", "group:g2"]);
  expect(group_cols[0]!.sort!(rows[0]!)).toBe("work");
  expect(group_cols[0]!.text!(rows[0]!)).toBe("Work");
  expect(group_cols[0]!.text!(rows[1]!)).toBe("");

  render(
    <DataTable
      columns={[{ id: "title", label: "Title", cell: (row) => row.title }, ...group_cols]}
      rows={rows}
      row_key={(row) => row.id}
    />,
  );
  const table = screen.getByRole("table");
  expect(within(table).getByRole("columnheader", { name: /^Area/ })).toBeTruthy();
  expect(within(table).getByRole("columnheader", { name: /^Filters/ })).toBeTruthy();
  expect(within(table).getByText("💼 Work")).toBeTruthy();
});

test("TagSidebar draws a row's picture as a small avatar in place of its colour dot, or its first letter while it has none", () => {
  const pictured: SidebarTag[] = [
    { id: "c1", group_id: "g1", parent_id: null, name: "Cooking", color: "#3b82f6", icon: null, picture: "data:image/png;base64,AAAA", position: 0 },
    { id: "c2", group_id: "g1", parent_id: null, name: "Tech", color: null, icon: null, picture: null, position: 1 },
  ];
  const noop = () => {};
  const { container } = render(
    <TagSidebar groups={groups.slice(0, 1)} tags={pictured} selected_ids={new Set()} counts={new Map()} collapsed_pref="test-tag-sidebar-pictures" on_select_tag={noop} on_add_group={noop} on_edit_group={noop} on_delete_group={noop} on_move_group={noop} on_quick_add_tag={noop} on_add_rule_tag={noop} on_edit_tag={noop} on_delete_tag={noop} on_move_tag={noop} />,
  );
  expect(container.querySelector("img.avatar")!.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  expect(container.querySelector(".avatar-initial")!.textContent).toBe("T");
  expect(container.querySelector(".color-dot")).toBeNull();
});
