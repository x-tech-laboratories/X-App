// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DataTable, picture_column, use_table_layout, type RowGroup, type Sorting, type TableColumn, type TableLayoutValue } from "../src/web/react/table.tsx";
import { move_column, ordered_columns, sort_after_click, sorted_rows, sorted_tree, type SortableColumn } from "../src/web/tables.ts";

afterEach(cleanup);

// ============================================================================
// Rows
// ============================================================================

interface Task {
  id: string;
  title: string;
  size: number | null;
  children?: Task[];
}

const tasks: Task[] = [
  { id: "b", title: "Bake", size: 2, children: [{ id: "b2", title: "Weigh", size: 1 }, { id: "b1", title: "Mix", size: 1 }] },
  { id: "a", title: "Answer", size: null },
  { id: "c", title: "Clean", size: 2, children: [{ id: "c1", title: "Dust", size: 3 }, { id: "c2", title: "Air", size: null }] },
];

const sortable: SortableColumn<Task>[] = [
  { label: "Title", sort: (task) => task.title },
  { label: "Size", sort: (task) => task.size },
];

const columns: TableColumn<Task>[] = [
  { label: "Title", cell: (task) => task.title, sort: (task) => task.title },
  { label: "Size", id: "size", cell: (task) => task.size ?? "", sort: (task) => task.size, min_width: 60, max_width: 200 },
  { label: "Note", cell: () => "" },
];

const titles = (rows: { title: string }[]) => rows.map((row) => row.title);
const shown_titles = () => screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell")[0]!.textContent!.replace(/[▸▾\d]/g, ""));
const header_labels = () => screen.getAllByRole("columnheader").map((cell) => cell.textContent!.replace(/[↑↓\d]/g, "").trim());

// ============================================================================
// Sorting rules
// ============================================================================

describe("sorting rules", () => {
  it("sorts by one column on a click, and adds, flips and drops columns on Shift+click", () => {
    const by_title: Sorting = { key: "Title", descending: false };
    const by_size: Sorting = { key: "Size", descending: false };

    expect(sort_after_click([], "Title", false)).toEqual([by_title]);
    expect(sort_after_click([by_title], "Title", false)).toEqual([{ key: "Title", descending: true }]);
    expect(sort_after_click([{ key: "Title", descending: true }], "Title", false)).toEqual([]);
    expect(sort_after_click([by_title, by_size], "Title", false)).toEqual([by_title]);
    expect(sort_after_click([by_title], "Size", true)).toEqual([by_title, by_size]);
    expect(sort_after_click([by_title, by_size], "Size", true)).toEqual([by_title, { key: "Size", descending: true }]);
    expect(sort_after_click([by_title, { key: "Size", descending: true }], "Size", true)).toEqual([by_title]);
  });

  it("breaks ties with the next column and keeps empty values last either way", () => {
    const sorting: Sorting[] = [{ key: "Size", descending: true }, { key: "Title", descending: false }];

    expect(titles(sorted_rows(sortable, tasks, sorting))).toEqual(["Bake", "Clean", "Answer"]);
    expect(titles(sorted_rows(sortable, tasks, { key: "Size", descending: false }))).toEqual(["Bake", "Clean", "Answer"]);
  });

  it("sorts each level of a tree on its own so children stay under their parents", () => {
    const tree = sorted_tree(sortable, tasks, [{ key: "Size", descending: true }, { key: "Title", descending: true }], (task) => task.children);

    expect(titles(tree.map((node) => node.row))).toEqual(["Clean", "Bake", "Answer"]);
    expect(titles(tree[0]!.children.map((node) => node.row))).toEqual(["Dust", "Air"]);
    expect(titles(tree[1]!.children.map((node) => node.row))).toEqual(["Weigh", "Mix"]);
  });

  it("keeps saved column order, placing new columns after their neighbour, and moves a column", () => {
    expect(ordered_columns(["c", "a", "gone"], ["a", "b", "c"])).toEqual(["c", "a", "b"]);
    expect(move_column(["a", "b", "c"], "a", "c", true)).toEqual(["b", "c", "a"]);
    expect(move_column(["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"]);
  });
});

// ============================================================================
// Headers
// ============================================================================

describe("table headers", () => {
  it("shows columns with an empty label and no id instead of throwing", () => {
    const unlabelled: TableColumn<Task>[] = [...columns, { label: "", cell: () => "x" }, { label: "", cell: () => "y" }];
    render(<DataTable columns={unlabelled} rows={tasks.slice(0, 1)} />);

    expect(screen.getAllByRole("cell").map((cell) => cell.textContent).slice(-2)).toEqual(["x", "y"]);
  });

  it("keeps the single sort, the phone labels and the header scope", () => {
    const on_sort = vi.fn();
    render(<DataTable columns={columns} rows={tasks} row_key={(task) => task.id} sorting={{ key: "Title", descending: false }} on_sort={on_sort} />);

    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));

    expect(on_sort).toHaveBeenCalledWith({ key: "Title", descending: true });
    expect(screen.getAllByRole("columnheader")[0]!.getAttribute("aria-sort")).toBe("ascending");
    expect(screen.getAllByRole("columnheader")[0]!.getAttribute("scope")).toBe("col");
    expect(screen.getAllByRole("cell")[1]!.dataset.label).toBe("Size");
    expect(shown_titles()).toEqual(["Answer", "Bake", "Clean"]);
  });

  it("adds a column to the sort on Shift+click and ranks the sorted columns", () => {
    const on_sorting_change = vi.fn();
    render(<DataTable columns={columns} rows={tasks} sorting={[{ key: "size", descending: true }, { key: "Title", descending: false }]} on_sorting_change={on_sorting_change} />);

    fireEvent.click(screen.getByRole("button", { name: /^Title/ }), { shiftKey: true });

    expect(on_sorting_change).toHaveBeenCalledWith([{ key: "size", descending: true }, { key: "Title", descending: true }]);
    expect(document.querySelectorAll(".sort-rank")).toHaveLength(2);
    expect(screen.getAllByRole("columnheader")[1]!.querySelector(".sort-rank")!.textContent).toBe("1");
  });

  it("shows columns in the saved order and moves one with Alt and an arrow", () => {
    const on_column_order_change = vi.fn();
    render(<DataTable columns={columns} rows={tasks} column_order={["size", "Title", "Note"]} on_column_order_change={on_column_order_change} on_sort={() => {}} />);

    fireEvent.keyDown(screen.getByRole("button", { name: /^Size/ }), { key: "ArrowRight", altKey: true });

    expect(header_labels()).toEqual(["Size", "Title", "Note"]);
    expect(on_column_order_change).toHaveBeenCalledWith(["Title", "size", "Note"]);
  });

  it("sets saved widths and resizes a column within its limits", () => {
    const on_column_widths_change = vi.fn();
    render(<DataTable columns={columns} rows={tasks} column_widths={{ size: 190 }} on_column_widths_change={on_column_widths_change} />);

    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize the Size column" }), { key: "ArrowRight" });

    expect(screen.getAllByRole("columnheader")[1]!.style.width).toBe("190px");
    expect(on_column_widths_change).toHaveBeenCalledWith({ size: 200 }, true);
  });

  it("shows a column's header in its heading and keeps its label for readers, hover, menus and phone cards", () => {
    const iconic: TableColumn<Task>[] = [columns[0]!, { ...columns[1]!, header: "#" }];
    render(<DataTable columns={iconic} rows={tasks} on_hidden_columns_change={() => {}} />);

    const heading = screen.getAllByRole("columnheader")[1]!;
    expect(heading.querySelector("[aria-hidden]")!.textContent).toBe("#");
    expect(heading.querySelector(".column-header")!.getAttribute("title")).toBe("Size");
    expect(heading.querySelector(".visually-hidden")!.textContent).toBe("Size");
    expect(screen.getAllByRole("cell")[1]!.dataset.label).toBe("Size");
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    expect(screen.getByRole("menuitemcheckbox", { name: "Size" })).toBeTruthy();
  });

  it("hides the hidden columns and offers every column in the Columns menu", () => {
    const on_hidden_columns_change = vi.fn();
    render(<DataTable columns={columns} rows={tasks} hidden_columns={["Note"]} on_hidden_columns_change={on_hidden_columns_change} />);

    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Note" }));

    expect(header_labels()).toEqual(["Title", "Size"]);
    expect(screen.getByRole("menuitemcheckbox", { name: "Title" }).getAttribute("aria-checked")).toBe("true");
    expect(on_hidden_columns_change).toHaveBeenCalledWith([]);
  });

  it("hides columns on its own while the app leaves hiding to it", () => {
    render(<DataTable columns={columns} rows={tasks} hidden_columns={["Note"]} />);

    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Size" }));

    expect(header_labels()).toEqual(["Title"]);
    expect(screen.getByRole("menuitemcheckbox", { name: "Title" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("leaves out the Columns button when column_hiding is false", () => {
    render(<DataTable columns={columns} rows={tasks} column_hiding={false} />);

    expect(screen.queryByRole("button", { name: "Columns" })).toBeNull();
  });

  it("opens a column's filter from its funnel and keeps only the rows that pass", () => {
    const filtered: TableColumn<Task>[] = [{ ...columns[0]!, filter: (close) => <button onClick={close}>Only B</button>, filter_active: true }, columns[1]!];
    const on_clear_filters = vi.fn();
    render(<DataTable columns={filtered} rows={tasks} row_passes={(task) => task.title.startsWith("B")} on_clear_filters={on_clear_filters} />);

    const funnel = screen.getByRole("button", { name: "Filter by Title" });
    fireEvent.click(funnel);

    expect(funnel.className).toContain("active");
    expect(document.querySelector('[role="dialog"][aria-label="Filter by Title"]')!.textContent).toBe("Only B");
    expect(shown_titles()).toEqual(["Bake"]);

    fireEvent.click(screen.getByRole("button", { name: "Only B" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(on_clear_filters).toHaveBeenCalled();
  });
});

// ============================================================================
// Trees
// ============================================================================

describe("table trees", () => {
  it("sorts each level and keeps children under their parents", () => {
    render(<DataTable columns={columns} rows={tasks} row_key={(task) => task.id} get_children={(task) => task.children} sorting={[{ key: "size", descending: true }, { key: "Title", descending: true }]} on_sorting_change={() => {}} />);

    expect(shown_titles()).toEqual(["Clean", "Dust", "Air", "Bake", "Weigh", "Mix", "Answer"]);
  });

  it("collapses a row, hiding its children and showing how many there are", () => {
    const on_expanded_change = vi.fn();
    const { rerender } = render(<DataTable columns={columns} rows={tasks} row_key={(task) => task.id} get_children={(task) => task.children} expanded={true} on_expanded_change={on_expanded_change} />);

    fireEvent.click(screen.getAllByRole("button", { name: "Collapse" })[0]!);
    expect(on_expanded_change).toHaveBeenCalledWith(["c"]);

    rerender(<DataTable columns={columns} rows={tasks} row_key={(task) => task.id} get_children={(task) => task.children} expanded={["c"]} on_expanded_change={on_expanded_change} />);

    expect(shown_titles()).toEqual(["Bake", "Answer", "Clean", "Dust", "Air"]);
    expect(document.querySelector(".tree-count")!.textContent).toBe("2");
    expect(screen.getByRole("button", { name: "Expand" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps a parent whose child passes the filter", () => {
    render(<DataTable columns={columns} rows={tasks} row_key={(task) => task.id} get_children={(task) => task.children} row_passes={(task) => task.title === "Dust"} />);

    expect(shown_titles()).toEqual(["Clean", "Dust"]);
  });
});

// ============================================================================
// Rows that come sorted, and rows worked by keyboard
// ============================================================================

describe("table rows from a sorted source", () => {
  const plain_columns: TableColumn<Task>[] = [
    { label: "Title", cell: (task) => task.title },
    { label: "Size", id: "size", cell: (task) => task.size ?? "" },
    { label: "Note", cell: () => "", sortable: false },
  ];
  const flat = tasks.map(({ children: _children, ...task }) => task);

  it("keeps the rows' own order while showing and changing the sort", () => {
    const on_sorting_change = vi.fn();
    render(<DataTable manual_sorting columns={plain_columns} rows={flat} sorting={[{ key: "size", descending: true }]} on_sorting_change={on_sorting_change} />);

    expect(shown_titles()).toEqual(["Bake", "Answer", "Clean"]);
    expect(screen.getAllByRole("columnheader")[1]!.getAttribute("aria-sort")).toBe("descending");

    fireEvent.click(screen.getByRole("button", { name: /^Title/ }), { shiftKey: true });
    expect(on_sorting_change).toHaveBeenCalledWith([{ key: "size", descending: true }, { key: "Title", descending: false }]);
    expect(screen.queryByRole("button", { name: /^Note/ })).toBeNull();
  });

  it("keeps a sort key that names no column when another is added", () => {
    const on_sorting_change = vi.fn();
    render(<DataTable manual_sorting columns={plain_columns} rows={flat} sorting={[{ key: "disc", descending: false }]} on_sorting_change={on_sorting_change} />);

    fireEvent.click(screen.getByRole("button", { name: /^Size/ }), { shiftKey: true });

    expect(on_sorting_change).toHaveBeenCalledWith([{ key: "disc", descending: false }, { key: "size", descending: false }]);
  });
});

describe("table renders", () => {
  // TanStack resets its page index whenever the sorted rows are rebuilt, which was every render, so each reset drew the table again.
  it("settles after its parent draws it again", async () => {
    let commits = 0;
    const table = () => (
      <Profiler id="table" onRender={() => commits++}>
        <DataTable columns={columns} rows={tasks} sorting={{ key: "Title", descending: false }} on_sort={() => {}} />
      </Profiler>
    );
    const wait = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const { rerender } = render(table());
    await wait();
    rerender(table());
    await wait();
    const settled = commits;
    await wait();

    expect(commits).toBe(settled);
  });
});

describe("table rows by keyboard", () => {
  it("puts only the active row in the Tab order, marks picked rows and hands on keys and double-clicks", () => {
    const on_row_key_down = vi.fn();
    const on_row_double_click = vi.fn();
    const flat = tasks.map(({ children: _children, ...task }) => task);
    render(
      <DataTable columns={columns} rows={flat} row_key={(task) => task.id} active_row="a" row_selected={(task) => task.id === "c"}
        on_row_key_down={on_row_key_down} on_row_double_click={on_row_double_click} />,
    );
    const body_rows = screen.getAllByRole("row").slice(1);

    expect(body_rows.map((row) => row.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(body_rows.map((row) => row.dataset.rowKey)).toEqual(["b", "a", "c"]);
    expect(body_rows.map((row) => row.getAttribute("aria-selected"))).toEqual(["false", "false", "true"]);

    fireEvent.keyDown(body_rows[1]!, { key: "Enter" });
    fireEvent.doubleClick(body_rows[2]!);

    expect(on_row_key_down.mock.calls[0]![0]).toMatchObject({ id: "a" });
    expect(on_row_key_down.mock.calls[0]![1].key).toBe("Enter");
    expect(on_row_key_down.mock.calls[0]![2].rows_per_page).toBeGreaterThan(0);
    expect(on_row_double_click.mock.calls[0]![0]).toMatchObject({ id: "c" });
  });

  it("tells the key handler how many rows a page holds, from the rows' height and what scrolls them", () => {
    const on_row_key_down = vi.fn();
    const rows = Array.from({ length: 500 }, (_, index) => ({ id: `r${index}`, title: `Row ${index}`, size: index }));
    render(<DataTable columns={columns} rows={rows} row_key={(task) => task.id} active_row="r0" virtual={{ row_height: 40 }} on_row_key_down={on_row_key_down} />);
    const box = screen.getByRole("table").parentElement!;
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 20000 });

    fireEvent.keyDown(screen.getAllByRole("row")[1]!, { key: "PageDown" });
    expect(on_row_key_down.mock.calls[0]![2]).toEqual({ rows_per_page: 9 });
  });

  it("leaves rows out of the Tab order when no keys are wanted", () => {
    render(<DataTable columns={columns} rows={tasks} row_key={(task) => task.id} />);
    expect(screen.getAllByRole("row")[1]!.getAttribute("tabindex")).toBeNull();
  });
});

// ============================================================================
// Groups
// ============================================================================

const body_rows = () => [...document.querySelectorAll("tbody tr")].map((row) => row.classList.contains("group-row") ? `# ${row.textContent}` : within(row as HTMLElement).getAllByRole("cell")[0]!.textContent);

describe("table groups", () => {
  const groups = [
    { key: "now", label: "Now", rows: [tasks[1]!, tasks[0]!], class_name: "group-now" },
    { key: "later", label: "Later", rows: [tasks[2]!] },
  ];

  it("shows each group under its heading, sorted on its own", () => {
    render(<DataTable columns={columns} rows={[]} groups={groups} row_key={(task) => task.id} sorting={{ key: "Title", descending: true }} on_sort={() => {}} />);

    expect(body_rows()).toEqual(["# Now", "Bake", "Answer", "# Later", "Clean"]);
    const heading = screen.getByRole("columnheader", { name: "Now" });
    expect(heading.getAttribute("scope")).toBe("colgroup");
    expect(heading.getAttribute("colspan")).toBe("3");
    expect(heading.parentElement!.className).toBe("group-row group-now");
  });

  it("nests and filters within each group", () => {
    render(<DataTable columns={columns} rows={[]} groups={groups} row_key={(task) => task.id} get_children={(task) => task.children} row_passes={(task) => task.title !== "Answer" && task.title !== "Dust"} />);

    expect(body_rows().map((title) => title!.replace(/[▸▾\d]/g, ""))).toEqual(["# Now", "Bake", "Weigh", "Mix", "# Later", "Clean", "Air"]);
  });

  it("hides the heading of a group the filter empties, but keeps one empty all along", () => {
    const with_empty = [...groups, { key: "someday", label: "Someday", rows: [] }];
    render(<DataTable columns={columns} rows={[]} groups={with_empty} row_key={(task) => task.id} row_passes={(task) => task.title === "Clean"} />);

    expect(body_rows()).toEqual(["# Later", "Clean", "# Someday"]);
  });
});

// ============================================================================
// Sorting, filtering and grouping on its own
// ============================================================================

describe("table on its own", () => {
  const places: Record<string, string> = { a: "Desk", b: "Kitchen", c: "Kitchen" };
  const plain: TableColumn<Task>[] = [
    { label: "Title", cell: (task) => task.title },
    { label: "Place", cell: (task) => places[task.id]! },
    { label: "Mark", cell: () => <b>✓</b> },
    { label: "Size", cell: (task) => task.size ?? "", filterable: false, groupable: false },
  ];

  function type_filter(column: string, words: string): void {
    fireEvent.click(screen.getByRole("button", { name: `Filter by ${column}` }));
    const field = screen.getByRole("searchbox", { name: `Filter by ${column}` });
    fireEvent.change(field, { target: { value: words } });
    fireEvent.keyDown(field, { key: "Enter" });
  }

  it("sorts by a column whose cells are text when the app hands it no sorting", () => {
    render(<DataTable columns={plain} rows={tasks} sorting={{ key: "Title", descending: true }} />);

    expect(shown_titles()).toEqual(["Clean", "Bake", "Answer"]);
    fireEvent.click(screen.getByRole("button", { name: /^Place/ }));
    expect(shown_titles()).toEqual(["Answer", "Bake", "Clean"]);
    fireEvent.click(screen.getByRole("button", { name: /^Title/ }), { shiftKey: true });
    expect(shown_titles()).toEqual(["Answer", "Bake", "Clean"]);
    expect(screen.queryByRole("button", { name: /^Mark/ })).toBeNull();
  });

  it("filters a column by every typed word and clears the filters", () => {
    render(<DataTable columns={plain} rows={tasks} row_key={(task) => task.id} get_children={(task) => task.children} />);

    type_filter("Title", "us");
    expect(shown_titles()).toEqual(["Clean", "Dust"]);
    expect(screen.getByRole("button", { name: "Filter by Title" }).className).toContain("active");

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(shown_titles()).toHaveLength(7);
    expect(screen.queryByRole("button", { name: "Filter by Mark" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Filter by Size" })).toBeNull();
  });

  it("groups the rows by a column's words from the Group menu, in the column's order", () => {
    const on_group_by_change = vi.fn();
    render(<DataTable columns={plain} rows={tasks} sorting={{ key: "Place", descending: true }} on_group_by_change={on_group_by_change} group_by={null} />);

    fireEvent.click(screen.getByRole("button", { name: "Group" }));
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["None", "Title", "Place"]);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Place" }));
    expect(on_group_by_change).toHaveBeenCalledWith("Place");
  });

  it("keeps the group it starts with, and leaves grouping to an app that passes groups", () => {
    const { rerender } = render(<DataTable columns={plain} rows={tasks} group_by="Place" sorting={{ key: "Title", descending: false }} />);

    expect(body_rows()).toEqual(["# Desk1", "Answer", "# Kitchen2", "Bake", "Clean"]);
    expect(screen.getByRole("button", { name: "Group: Place" }).className).toBe("active");

    rerender(<DataTable columns={plain} rows={[]} groups={[{ key: "all", label: "All", rows: tasks }]} />);
    expect(screen.queryByRole("button", { name: /^Group/ })).toBeNull();
  });

  it("groups 60,000 rows in a moment", () => {
    const rows: Task[] = Array.from({ length: 60_000 }, (_, index) => ({ id: `r${index}`, title: index % 2 === 0 ? "Even" : "Odd", size: index }));
    const by_title: TableColumn<Task>[] = [{ label: "Title", cell: (task) => task.title }, { label: "Size", cell: (task) => task.size ?? "" }];
    const started = performance.now();

    render(<DataTable columns={by_title} rows={rows} row_key={(task) => task.id} group_by="Title" virtual={{ row_height: 40 }} />);

    expect(document.querySelector(".group-row")!.textContent).toBe("Even30000");
    expect(performance.now() - started).toBeLessThan(4000);
  });
});

// ============================================================================
// Rows
// ============================================================================

// jsdom has no drag events or layout, so the drag carries its own clientY and each row a fixed 40px box.
function drag_row(title: string, type: "dragStart" | "dragOver" | "drop" | "dragEnd", client_y = 0): void {
  const row = screen.getByText(title).closest("tr")!;
  row.getBoundingClientRect = () => ({ top: 100, height: 40, bottom: 140, left: 0, right: 200, width: 200, x: 0, y: 100, toJSON: () => ({}) });
  const event = createEvent[type](row, { dataTransfer: { types: [], setData: () => {} } });
  Object.defineProperty(event, "clientY", { value: client_y });
  fireEvent(row, event);
}

const row_of = (title: string) => screen.getByText(title).closest("tr")!;

describe("table rows", () => {
  it("gives a row the style the app asks for, such as a tint its cells read", () => {
    render(<DataTable columns={columns} rows={tasks} row_style={(task) => (task.id === "a" ? { color: "red" } : undefined)} />);

    expect(row_of("Answer").style.color).toBe("red");
    expect(row_of("Bake").getAttribute("style")).toBeNull();
  });

  it("drops a row dragged in this table before, inside or after another", () => {
    const on_row_drag_start = vi.fn();
    const on_row_drag_end = vi.fn();
    const on_row_drop = vi.fn();
    render(<DataTable columns={columns} rows={tasks} row_key={(task) => task.id} on_row_drag_start={on_row_drag_start} on_row_drag_end={on_row_drag_end} on_row_drop={(row, placement) => on_row_drop(row.id, placement)} />);

    expect(row_of("Answer").getAttribute("draggable")).toBe("true");
    drag_row("Answer", "dragStart");
    drag_row("Bake", "dragOver", 105);
    expect(row_of("Bake").className).toBe("drop-before");
    drag_row("Bake", "dragOver", 120);
    expect(row_of("Bake").className).toBe("drop-inside");
    drag_row("Bake", "drop", 135);
    drag_row("Answer", "dragEnd");

    expect(on_row_drag_start.mock.calls[0]![0].id).toBe("a");
    expect(on_row_drop.mock.calls).toEqual([["b", "after"]]);
    expect(on_row_drag_end).toHaveBeenCalled();
    expect(row_of("Bake").className).toBe("");
  });

  it("refuses drags from elsewhere unless the app's rule takes them, split in halves without inside drops", () => {
    const on_row_drop = vi.fn();
    const { rerender } = render(<DataTable columns={columns} rows={tasks} on_row_drop={(row, placement) => on_row_drop(row.id, placement)} />);

    drag_row("Bake", "drop", 120);
    expect(on_row_drop).not.toHaveBeenCalled();

    rerender(<DataTable columns={columns} rows={tasks} allow_inside_drop={false} can_drop_on_row={(row) => row.id !== "c"} on_row_drop={(row, placement) => on_row_drop(row.id, placement)} />);
    drag_row("Clean", "drop", 110);
    drag_row("Bake", "dragOver", 115);
    expect(row_of("Bake").className).toBe("drop-before");
    drag_row("Bake", "drop", 125);

    expect(on_row_drop.mock.calls).toEqual([["b", "after"]]);
  });

  it("adds a full-width row after a row, and a title", () => {
    render(<DataTable columns={columns} rows={tasks} row_title={(task) => `Task ${task.id}`} render_after_row={(task) => task.id === "a" ? <input aria-label="New subtask" /> : null} />);

    const extra = screen.getByRole("textbox", { name: "New subtask" }).closest("tr")!;
    expect(extra.className).toBe("row-extra");
    expect(extra.previousElementSibling).toBe(row_of("Answer"));
    expect(extra.firstElementChild!.getAttribute("colspan")).toBe("3");
    expect(document.querySelectorAll(".row-extra")).toHaveLength(1);
    expect(row_of("Clean").title).toBe("Task c");
  });
});

// ============================================================================
// Form tables
// ============================================================================

const flat = tasks.map(({ children: _children, ...task }) => task);

// A table whose rows move by their grip, keeping the order the app hands back.
function Reorderable({ initial, tree = false }: { initial: Task[]; tree?: boolean }) {
  const [rows, set_rows] = useState(initial);
  const on_reorder = (next: Task[], parent: Task | null) => {
    if (parent === null) return set_rows(next);
    const swap = (list: Task[]): Task[] => list.map((task) => (task === parent ? { ...task, children: next } : { ...task, children: task.children && swap(task.children) }));
    set_rows(swap(rows));
  };
  return <DataTable form columns={columns} rows={rows} row_key={(task) => task.id} row_label={(task) => task.title} get_children={tree ? (task) => task.children : undefined} on_reorder={on_reorder} />;
}

describe("column sides", () => {
  it("puts a column whose cells read as quantities on the right, and any other, or one that says so, on the left", () => {
    interface Line { name: string; weight: string; rest: string; share: string; day: string; mixed: string }
    const lines: Line[] = [
      { name: "Bench", weight: "60 kg", rest: "1:30", share: "80%", day: "2026-12-13", mixed: "3" },
      { name: "Squat", weight: "100 kg", rest: "2:00", share: "75%", day: "2026-12-14", mixed: "Once" },
    ];
    const line_columns: TableColumn<Line>[] = [
      { label: "Name", cell: (line) => line.name },
      { label: "Weight", cell: (line) => line.weight },
      { label: "Rest", cell: (line) => line.rest },
      { label: "Share", cell: (line) => line.share, align: "left" },
      { label: "Day", cell: (line) => line.day },
      { label: "Mixed", cell: (line) => line.mixed },
      { label: "Sets", cell: () => <b>3</b>, align: "right" },
    ];
    render(<DataTable columns={line_columns} rows={lines} remember={false} />);
    const right = within(row_of("Bench")).getAllByRole("cell").map((cell) => cell.classList.contains("number"));
    expect(right).toEqual([false, true, true, false, false, false, true]);
    expect(screen.getAllByRole("columnheader").map((cell) => cell.classList.contains("number"))).toEqual(right);
  });
});

describe("form tables", () => {
  it("leaves out sorting, filters, grouping, the column menu and remembering, and keeps resizing", () => {
    render(<DataTable form caption="Other units" columns={columns} rows={tasks} />);

    expect(document.querySelector(".table-wrap")!.className).toContain("form-table");
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(screen.getAllByRole("separator", { name: /^Resize the / })).toHaveLength(columns.length);
    expect(screen.getAllByRole("columnheader").every((cell) => !cell.hasAttribute("aria-sort") && !cell.hasAttribute("draggable"))).toBe(true);
    expect(localStorage.getItem("x-app.table.Other units")).toBeNull();
  });

  it("adds a row from the Add button at the end of the control row and deletes one by its red bin, or a form table's row by its ×", () => {
    const on_add = vi.fn();
    const on_remove = vi.fn();
    render(<DataTable columns={columns} rows={tasks} row_key={(task) => task.id} row_label={(task) => task.title} on_add={on_add} add_label="Add task" on_remove={(task) => on_remove(task.id)} />);

    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Clean" }));

    expect(on_add).toHaveBeenCalledTimes(1);
    expect(on_remove.mock.calls).toEqual([["c"]]);
    expect(screen.getByRole("toolbar").firstElementChild).toBe(screen.getByRole("button", { name: "Add task" }));
    expect(screen.getByRole("button", { name: "Delete Clean" }).closest("td")!.className).toBe("action-cell");
    expect(screen.getByRole("button", { name: "Delete Clean" }).className).toBe("icon danger");

    cleanup();
    render(<DataTable form columns={columns} rows={tasks} row_key={(task) => task.id} row_label={(task) => task.title} on_remove={(task) => on_remove(task.id)} />);
    expect(screen.getByRole("button", { name: "Remove Clean" }).className).toBe("icon remove");
  });

  it("draws the app's row buttons and the red bin in the table's one Actions column", () => {
    const edit = vi.fn();
    const buttons = (task: Task) => <button type="button" onClick={() => edit(task.id)}>Edit {task.title}</button>;
    render(<DataTable columns={columns} rows={flat} row_key={(task) => task.id} row_label={(task) => task.title} row_actions={buttons} actions_width={120} on_remove={() => {}} />);

    const cell = screen.getByRole("button", { name: "Delete Clean" }).closest("td")!;
    expect(cell.className).toBe("actions-cell");
    expect(within(cell).getAllByRole("button").map((button) => button.textContent || button.getAttribute("aria-label"))).toEqual(["Edit Clean", "Delete Clean"]);
    expect(document.querySelectorAll("th").length).toBe(columns.length + 1);
    fireEvent.click(within(cell).getByRole("button", { name: "Edit Clean" }));
    expect(edit.mock.calls).toEqual([["c"]]);
    expect((screen.getAllByRole("columnheader").at(-1) as HTMLElement).style.width).toBe("120px");
  });

  it("drags a row only from its grip, so a drag from a field is the field's own", () => {
    render(<Reorderable initial={flat} />);

    expect(row_of("Answer").hasAttribute("draggable")).toBe(false);
    drag_row("Answer", "dragStart");
    drag_row("Clean", "drop", 130);
    expect(shown_titles()).toEqual(["Bake", "Answer", "Clean"]);

    fireEvent.pointerDown(screen.getByRole("button", { name: "Move Bake" }));
    expect(row_of("Bake").getAttribute("draggable")).toBe("true");
    drag_row("Bake", "dragStart");
    drag_row("Clean", "dragOver", 125);
    expect(row_of("Clean").className).toBe("drop-after");
    drag_row("Clean", "drop", 125);
    drag_row("Bake", "dragEnd");

    expect(shown_titles()).toEqual(["Answer", "Clean", "Bake"]);
    expect(row_of("Bake").getAttribute("draggable")).toBe("false");
  });

  it("moves a row with the arrow keys on its grip, which keeps the focus", () => {
    render(<Reorderable initial={flat} />);

    fireEvent.keyDown(screen.getByRole("button", { name: "Move Answer" }), { key: "ArrowUp" });
    expect(shown_titles()).toEqual(["Answer", "Bake", "Clean"]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Move Answer" }));

    fireEvent.keyDown(screen.getByRole("button", { name: "Move Answer" }), { key: "ArrowUp" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Move Clean" }), { key: "ArrowDown" });
    expect(shown_titles()).toEqual(["Answer", "Bake", "Clean"]);
  });

  it("moves a tree's rows only among their siblings", () => {
    render(<Reorderable initial={tasks} tree />);

    fireEvent.keyDown(screen.getByRole("button", { name: "Move Mix" }), { key: "ArrowUp" });
    expect(shown_titles()).toEqual(["Bake", "Mix", "Weigh", "Answer", "Clean", "Dust", "Air"]);
    fireEvent.keyDown(screen.getByRole("button", { name: "Move Mix" }), { key: "ArrowUp" });
    expect(shown_titles()[1]).toBe("Mix");

    fireEvent.pointerDown(screen.getByRole("button", { name: "Move Dust" }));
    drag_row("Dust", "dragStart");
    drag_row("Bake", "dragOver", 105);
    expect(row_of("Bake").className).toBe("");
    drag_row("Air", "drop", 130);
    expect(shown_titles().slice(4)).toEqual(["Clean", "Air", "Dust"]);
  });

  it("resizes columns on every table unless column_resizing is false, starting from the widths given", () => {
    const { rerender } = render(<DataTable columns={columns} rows={flat} column_widths={{ size: 90 }} remember={false} />);
    expect(screen.getAllByRole("separator", { name: /^Resize the / })).toHaveLength(columns.length);
    expect(screen.getByRole("columnheader", { name: /Size/ }).style.width).toBe("90px");

    rerender(<DataTable columns={columns} rows={flat} column_resizing={false} remember={false} />);
    expect(screen.queryAllByRole("separator", { name: /^Resize the / })).toEqual([]);
  });

  it("leaves a column's name off its cells in phone cards when card_label is false", () => {
    render(<DataTable columns={[{ ...columns[0]!, card_label: false }, columns[1]!]} rows={flat} />);
    const cells = within(row_of("Bake")).getAllByRole("cell");
    expect(cells.map((cell) => cell.getAttribute("data-label"))).toEqual(["", "Size"]);
  });

  it("hides the grips while the table is sorted", () => {
    render(<DataTable columns={columns} rows={flat} sorting={{ key: "Title", descending: false }} on_reorder={() => {}} />);
    expect(document.querySelector(".row-grip")).toBeNull();
  });
});

// ============================================================================
// Drawing
// ============================================================================

describe("table drawing", () => {
  it("draws again only the rows whose picking changed", () => {
    const drawn: string[] = [];
    const counted: TableColumn<Task>[] = [{ label: "Title", cell: (task) => { drawn.push(task.id); return task.title; } }];
    const flat = tasks.map(({ children: _children, ...task }) => task);
    const table = (picked: string) => <DataTable columns={counted} rows={flat} row_key={(task) => task.id} row_selected={(task) => task.id === picked} on_row_click={() => {}} />;
    const { rerender } = render(table("a"));
    drawn.length = 0;

    rerender(table("c"));

    expect(drawn.sort()).toEqual(["a", "c"]);
    expect(row_of("Clean").getAttribute("aria-selected")).toBe("true");
  });

  it("lets the last column fill the room the fixed widths leave", () => {
    render(<DataTable columns={columns} rows={tasks} fill_last_column column_widths={{ Title: 200, size: 80, Note: 120 }} on_column_widths_change={() => {}} />);
    const [title, , note] = screen.getAllByRole("columnheader");

    expect(title!.style.width).toBe("200px");
    expect(note!.getAttribute("style")).toBeNull();
    expect(screen.queryByRole("separator", { name: "Resize the Note column" })).toBeNull();
    expect(screen.getByRole("table").style.tableLayout).toBe("fixed");
    expect(screen.getByRole("table").classList.contains("fill-last-column")).toBe(true);
  });
});

// ============================================================================
// Virtual rows
// ============================================================================

const many: Task[] = Array.from({ length: 1000 }, (_, index) => ({ id: `r${index}`, title: `Row ${index}`, size: index }));
const drawn_keys = () => [...document.querySelectorAll<HTMLElement>("tbody tr[data-row-key]")].map((row) => row.dataset.rowKey);
const spacers = () => [...document.querySelectorAll<HTMLElement>("tbody tr.virtual-spacer")].map((row) => row.style.height);

// jsdom has no layout, so the scroller gets a fixed 400px height and the scroll it is told.
function scroller(scroll_top = 0): HTMLElement {
  const wrap = document.querySelector<HTMLElement>(".table-wrap")!;
  Object.defineProperty(wrap, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(wrap, "scrollTop", { configurable: true, writable: true, value: scroll_top });
  return wrap;
}

describe("table virtual rows", () => {
  const virtual_table = (active: string) => (
    <DataTable columns={columns} rows={many} row_key={(task) => task.id} manual_sorting virtual={{ row_height: 40, overscan: 2 }} active_row={active} on_row_key_down={() => {}} />
  );

  it("draws only the rows in view, with spacers for the rest", () => {
    render(virtual_table("r0"));
    const wrap = scroller(4000);

    fireEvent.scroll(wrap);

    expect(drawn_keys()).toEqual(Array.from({ length: 14 }, (_, index) => `r${98 + index}`));
    expect(spacers()).toEqual(["3920px", `${(1000 - 112) * 40}px`]);
  });

  it("scrolls the active row into view and hands it focus from the row that had it", () => {
    const { rerender } = render(virtual_table("r0"));
    const wrap = scroller();
    fireEvent.scroll(wrap);
    const first = document.querySelector<HTMLElement>('tr[data-row-key="r0"]')!;
    first.focus();

    rerender(virtual_table("r500"));

    expect(wrap.scrollTop).toBe(500 * 40 + 40 - 400);
    expect(document.activeElement).toBe(document.querySelector('tr[data-row-key="r500"]'));
    expect((document.activeElement as HTMLElement).tabIndex).toBe(0);
  });

  it("measures a drawn row when the app gives no row height", () => {
    const measure = vi.spyOn(HTMLTableRowElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 0, height: 50, bottom: 50, left: 0, right: 200, width: 200, x: 0, y: 0, toJSON: () => ({}) });
    try {
      render(<DataTable columns={columns} rows={many} row_key={(task) => task.id} manual_sorting virtual={{ overscan: 2 }} on_row_key_down={() => {}} />);
      const wrap = scroller(5000);

      fireEvent.scroll(wrap);

      expect(drawn_keys()).toEqual(Array.from({ length: 12 }, (_, index) => `r${98 + index}`));
      expect(spacers()).toEqual(["4900px", `${(1000 - 110) * 50}px`]);
    } finally {
      measure.mockRestore();
    }
  });

  it("draws every row as a card on phones unless a card height is given", () => {
    const before = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    try {
      render(virtual_table("r0"));
      expect(drawn_keys()).toHaveLength(1000);
      expect(spacers()).toEqual([]);
    } finally {
      window.matchMedia = before;
    }
  });
});

describe("the control row", () => {
  it("holds its hidden caption, so a window that keeps still never scrolls to it", () => {
    render(<DataTable caption="Tasks" columns={columns} rows={tasks} />);
    expect(screen.getByText("Tasks", { selector: "caption" }).closest<HTMLElement>(".table-wrap")!.style.position).toBe("relative");
  });

  it("acts on the data at the left and changes how it shows at the right, and leaves out with toolbar false", () => {
    const { rerender } = render(<DataTable caption="Tasks" columns={columns} rows={tasks} tools={<button type="button">Clear done</button>} view_tools={<button type="button">Grid</button>} on_add={() => {}} add_label="Add task" />);
    const bar = screen.getByRole("toolbar", { name: "Tasks tools" });
    expect(within(bar).getAllByRole("button").map((button) => button.textContent)).toEqual(["Add task", "Clear done", "Grid", "Group", "Columns"]);
    expect(within(bar.querySelector<HTMLElement>(".table-bar-end")!).getAllByRole("button").map((button) => button.textContent)).toEqual(["Grid", "Group", "Columns"]);
    expect(bar.nextElementSibling!.className).toContain("table-wrap");
    expect(bar.parentElement!.className).toBe("table-block");

    rerender(<DataTable caption="Tasks" columns={columns} rows={tasks} toolbar={false} />);
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("searches every column's words from its search box, a row passing when it holds each word somewhere", async () => {
    render(<DataTable caption="Tasks" columns={columns} rows={tasks} row_key={(task) => task.id} search />);
    const box = screen.getByRole("searchbox", { name: "Search tasks" });
    fireEvent.change(box, { target: { value: "clean" } });
    await waitFor(() => expect(shown_titles()).toEqual(["Clean"]));
  });
});

describe("the grid view", () => {
  const tile_titles = () => screen.getAllByRole("listitem").map((tile) => tile.querySelector(".media-title")!.textContent);

  it("shows the rows as tiles with the same control row, Sort standing in for the headings", async () => {
    const opened: string[] = [];
    render(<DataTable caption="Tasks" columns={columns} rows={tasks} row_key={(task) => task.id} remember={false} search grid={{ on_open: (task) => opened.push(task.id) }} />);
    const bar = screen.getByRole("toolbar", { name: "Tasks tools" });
    expect(within(bar).queryByRole("button", { name: /^Sort/ })).toBeNull();

    fireEvent.click(within(bar).getByRole("radio", { name: "Grid" }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(tile_titles()).toEqual(["Bake", "Answer", "Clean"]);
    expect(within(screen.getAllByRole("listitem")[0]!).getAllByText("2")).toHaveLength(1);

    fireEvent.click(within(bar).getByRole("button", { name: "Sort" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Title" }));
    expect(tile_titles()).toEqual(["Answer", "Bake", "Clean"]);
    fireEvent.click(within(bar).getByRole("button", { name: "Sort: Title" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Descending" }));
    expect(tile_titles()).toEqual(["Clean", "Bake", "Answer"]);

    fireEvent.change(screen.getByRole("searchbox", { name: "Search tasks" }), { target: { value: "ans" } });
    await waitFor(() => expect(tile_titles()).toEqual(["Answer"]));
    fireEvent.click(screen.getByText("Answer"));
    expect(opened).toEqual(["a"]);

    fireEvent.click(within(bar).getByRole("radio", { name: "Table" }));
    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("runs a tile's values on under its title, named by their columns with labels, leaving out a column marked tile false", () => {
    const with_note: TableColumn<Task>[] = [...columns.slice(0, 2), { label: "Note", cell: () => "secret", tile: false }];
    const { rerender } = render(<DataTable caption="Tasks" columns={with_note} rows={tasks.slice(0, 1)} remember={false} grid={{ view: "grid" }} />);
    const line = () => screen.getByRole("listitem").querySelector(".media-line")!.textContent;
    expect(line()).toBe("2");
    rerender(<DataTable caption="Tasks" columns={with_note} rows={tasks.slice(0, 1)} remember={false} grid={{ view: "grid", labels: true }} />);
    expect(line()).toBe("Size 2");

    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Show labels" }));
    expect(line()).toBe("2");
  });

  it("passes a tile its corner, fading, line below and lead", () => {
    render(<DataTable caption="Tasks" columns={columns.slice(0, 1)} rows={tasks} remember={false} grid={{ view: "grid", corner: (task) => `${task.id}!`, dimmed: (task) => task.id === "a", below: (task) => <progress aria-label={`${task.title} progress`} />, lead: (_task, index) => index + 1 }} />);
    const tiles = screen.getAllByRole("listitem");
    expect(tiles.map((tile) => tile.querySelector(".media-corner")!.textContent)).toEqual(["b!", "a!", "c!"]);
    expect(tiles.map((tile) => tile.querySelector(".media-title-lead")!.textContent)).toEqual(["1", "2", "3"]);
    expect(tiles[1]!.className).toContain("media-dimmed");
    expect(within(tiles[0]!).getByRole("progressbar", { name: "Bake progress" })).toBeTruthy();
  });

  it("puts the tiles under the Group headings", () => {
    render(<DataTable caption="Tasks" columns={columns} rows={tasks} remember={false} group_by="size" grid={{ view: "grid" }} />);
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["22", "None1"]);
    expect(screen.getAllByRole("list")).toHaveLength(2);
  });
});

describe("grouping by a tree column", () => {
  interface Food { id: string; name: string; places: string[][] }
  const foods: Food[] = [
    { id: "c", name: "Chicken", places: [["Protein", "Meat"]] },
    { id: "e", name: "Eggs", places: [["Protein", "Dairy"], ["Breakfast"]] },
    { id: "t", name: "Tofu", places: [["Protein"]] },
    { id: "a", name: "Apple", places: [] },
  ];
  const food_columns: TableColumn<Food>[] = [
    { label: "Name", cell: (food) => food.name, sort: (food) => food.name },
    { label: "Categories", id: "categories", cell: (food) => food.places.map((path) => path.join(" › ")).join(", "), tree_paths: (food) => food.places },
  ];
  const lines = () => [...document.querySelectorAll("tbody tr")].map((row) => row.classList.contains("group-row") ? `# ${row.textContent!.replace(/[▾▸]/g, "")}` : within(row as HTMLElement).getAllByRole("cell")[0]!.textContent);

  it("nests a heading for each level, counting the rows below it, a row under each of its places, and folds a level away", () => {
    render(<DataTable caption="Foods" columns={food_columns} rows={foods} row_key={(food) => food.id} remember={false} group_by="categories" />);
    expect(lines()).toEqual(["# Breakfast1", "Eggs", "# Protein3", "Tofu", "# Dairy1", "Eggs", "# Meat1", "Chicken", "# None1", "Apple"]);

    fireEvent.click(screen.getAllByRole("button", { name: "Collapse" })[1]!);
    expect(lines()).toEqual(["# Breakfast1", "Eggs", "# Protein3", "# None1", "Apple"]);
  });

  it("groups down to a chosen level, such as the top level only", () => {
    render(<DataTable caption="Foods" columns={food_columns} rows={foods} row_key={(food) => food.id} remember={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Group" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Categories: top level" }));
    expect(lines()).toEqual(["# Breakfast1", "Eggs", "# Protein3", "Chicken", "Eggs", "Tofu", "# None1", "Apple"]);
  });

  it("in the grid, makes a folding card per top level with a folding heading inside it for each deeper level", () => {
    const { container } = render(<DataTable caption="Foods" columns={food_columns} rows={foods} row_key={(food) => food.id} remember={false} group_by="categories" grid={{ view: "grid" }} />);
    const cards = () => [...container.querySelectorAll("section.panel")].map((card) => [
      card.querySelector("h3")!.textContent,
      ...[...card.querySelectorAll("h4, .media-tile strong, .media-tile .media-title")].map((each) => (each.tagName === "H4" ? `# ${each.textContent}` : each.textContent)),
    ]);
    expect(cards().map((card) => card[0])).toEqual(["Breakfast1", "Protein3", "None1"]);
    expect(container.querySelectorAll("section.panel h4")).toHaveLength(2);

    const protein = container.querySelectorAll("section.panel")[1]!;
    fireEvent.click(within(protein as HTMLElement).getAllByRole("button", { name: "Fold" })[1]!);
    expect(within(protein as HTMLElement).getByRole("button", { name: "Open" })).toBeTruthy();
    expect(within(protein as HTMLElement).queryByText("Eggs")).toBeNull();

    fireEvent.click(within(protein as HTMLElement).getAllByRole("button", { name: "Fold" })[0]!);
    expect(protein.classList.contains("folded")).toBe(true);
    expect(protein.querySelectorAll("h4")).toHaveLength(0);
  });
});

describe("wrap class", () => {
  it("adds the app's classes to the table's wrapper, such as Halon's scroll", () => {
    const { container } = render(<DataTable columns={columns} rows={[]} wrap_class="scroll sticky-head" />);

    expect(container.querySelector(".table-wrap")!.className).toBe("table-wrap scroll sticky-head");
  });

  it("keeps the rows one line high with Halon's single-line on single_line", () => {
    const { container } = render(<DataTable columns={columns} rows={[]} wrap_class="fit" single_line />);

    expect(container.querySelector(".table-wrap")!.className).toBe("table-wrap single-line fit");
  });
});

describe("collapsible groups and group-row drop", () => {
  it("toggles group rows via collapsed_groups and fires on_group_drop when a dragged row lands on a group", () => {
    const grouped: RowGroup<Task>[] = [
      { key: "g1", label: "First", rows: [tasks[0]!, tasks[1]!] },
      { key: "g2", label: "Second", rows: [tasks[2]!] },
    ];
    const dropped = vi.fn();

    function Host() {
      const [collapsed, set_collapsed] = useState<string[]>([]);
      return (
        <DataTable
          columns={columns}
          rows={[]}
          groups={grouped}
          row_key={(row) => row.id}
          collapsed_groups={collapsed}
          on_collapsed_groups_change={set_collapsed}
          on_row_drag_start={() => {}}
          can_drop_on_group={(group) => group.key === "g2"}
          on_group_drop={dropped}
        />
      );
    }

    render(<Host />);
    expect(screen.getByText("Bake")).toBeTruthy();

    // Collapse group First.
    const collapse_btns = screen.getAllByRole("button", { name: "Collapse" });
    fireEvent.click(collapse_btns[0]!);
    expect(screen.queryByText("Bake")).toBeNull();
    // Expand it again.
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    expect(screen.getByText("Bake")).toBeTruthy();

    // Drag a row onto Second (allowed) and First (disallowed).
    const src = screen.getByText("Bake").closest("tr")!;
    const first_hdr = screen.getByText("First").closest("tr")!;
    const second_hdr = screen.getByText("Second").closest("tr")!;
    fireEvent.dragStart(src);
    fireEvent.dragOver(first_hdr);
    fireEvent.drop(first_hdr);
    expect(dropped).not.toHaveBeenCalled();

    fireEvent.dragOver(second_hdr);
    expect(second_hdr.className).toContain("drop-inside");
    fireEvent.drop(second_hdr);
    fireEvent.dragEnd(src);
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(dropped.mock.calls[0]![0].key).toBe("g2");
  });
});

describe("built-in multi-selection", () => {
  it("supports row checkboxes, Select all / indeterminate, Ctrl+click toggle, and Shift+click range selection", () => {
    const clicked = vi.fn();
    function Host() {
      const [selected, set_selected] = useState<ReadonlySet<string>>(() => new Set());
      return (
        <DataTable
          columns={columns}
          rows={tasks}
          row_key={(row) => row.id}
          row_label={(row) => row.title}
          selected_keys={selected}
          on_selected_keys_change={set_selected}
          on_row_click={clicked}
        />
      );
    }

    render(<Host />);
    // Plain click with nothing selected invokes on_row_click.
    fireEvent.click(screen.getByText("Bake").closest("tr")!);
    expect(clicked).toHaveBeenCalledTimes(1);

    // Checkbox selects one row; Select all becomes indeterminate.
    const select_all = screen.getByRole("checkbox", { name: "Select all" }) as HTMLInputElement;
    const first_cb = screen.getByRole("checkbox", { name: "Select Bake" }) as HTMLInputElement;
    fireEvent.click(first_cb);
    expect(first_cb.checked).toBe(true);
    expect(select_all.indeterminate).toBe(true);

    // Shift+click on third row selects rows 1..3.
    fireEvent.click(screen.getByText("Clean").closest("tr")!, { shiftKey: true });
    expect(select_all.checked).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);

    // Clicking Select all when all are selected clears selection.
    fireEvent.click(select_all);
    expect(first_cb.checked).toBe(false);
    // Clicking Select all again selects all rows.
    fireEvent.click(select_all);
    expect(first_cb.checked).toBe(true);
  });
});

describe("use_table_layout", () => {
  it("merges saved order with new columns while keeping pinned columns fixed and commits widths on release", () => {
    const saved: TableLayoutValue[] = [];
    function Host() {
      const [value, set_value] = useState<TableLayoutValue>({
        column_order: ["priority"],
        column_widths: { title: 220 },
      });
      const layout = use_table_layout({
        all_columns: ["title", "priority", "status", "actions"],
        default_visible: ["title", "priority", "actions"],
        pinned_start: ["title"],
        pinned_end: ["actions"],
        value,
        on_change: (next) => {
          saved.push(next);
          set_value(next);
        },
      });
      return (
        <div>
          <span data-testid="order">{layout.column_order.join(",")}</span>
          <span data-testid="hidden">{layout.hidden_columns.join(",")}</span>
          <span data-testid="width">{layout.column_widths.title ?? 0}</span>
          <button type="button" onClick={() => layout.on_column_widths_change({ title: 300 }, false)}>
            Drag
          </button>
          <button type="button" onClick={() => layout.on_column_widths_change({ title: 320 }, true)}>
            Release
          </button>
          <button type="button" onClick={() => layout.on_column_order_change(["title", "status", "priority", "actions"])}>
            Reorder
          </button>
          <button type="button" onClick={() => layout.on_hidden_columns_change(["title", "priority"])}>
            Hide
          </button>
          <button type="button" onClick={() => layout.on_sorting_change([{ key: "priority", descending: true }])}>
            Sort
          </button>
          <span data-testid="group">{`${layout.group_by}:${layout.collapsed_groups.join(",")}`}</span>
          <button type="button" onClick={() => layout.on_collapsed_groups_change(["High"])}>
            Fold
          </button>
          <button type="button" onClick={() => layout.on_group_by_change("status")}>
            Group
          </button>
        </div>
      );
    }

    render(<Host />);
    expect(screen.getByTestId("order").textContent).toBe("title,priority,status,actions");
    expect(screen.getByTestId("hidden").textContent).toBe("status");
    expect(screen.getByTestId("width").textContent).toBe("220");

    // Drag updates live draft without calling on_change; release commits.
    fireEvent.click(screen.getByRole("button", { name: "Drag" }));
    expect(screen.getByTestId("width").textContent).toBe("300");
    expect(saved).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Release" }));
    expect(saved).toHaveLength(1);
    expect(saved[0]!.column_widths).toEqual({ title: 320 });

    // Reorder strips pinned start/end ids when saving.
    fireEvent.click(screen.getByRole("button", { name: "Reorder" }));
    expect(saved[1]!.column_order).toEqual(["status", "priority"]);

    // Hide strips pinned ids when saving.
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    expect(saved[2]!.hidden_columns).toEqual(["priority"]);

    // Sort persists sorting.
    fireEvent.click(screen.getByRole("button", { name: "Sort" }));
    expect(saved[3]!.sorting).toEqual([{ key: "priority", descending: true }]);

    // Grouping and folded groups are kept, and a new grouping opens every group.
    expect(screen.getByTestId("group").textContent).toBe("null:");
    fireEvent.click(screen.getByRole("button", { name: "Fold" }));
    expect(saved[4]!.collapsed_groups).toEqual(["High"]);
    fireEvent.click(screen.getByRole("button", { name: "Group" }));
    expect(saved[5]).toMatchObject({ group_by: "status", collapsed_groups: [], sorting: [{ key: "priority", descending: true }] });
    expect(screen.getByTestId("group").textContent).toBe("status:");
  });
});

// ============================================================================
// Remembered layout
// ============================================================================

describe("remembered layout", () => {
  afterEach(() => localStorage.clear());

  it("keeps the user's sorting under its caption and sorts the same way next time", () => {
    const { unmount } = render(<DataTable columns={columns} rows={tasks} caption="Chores" />);
    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));
    unmount();

    render(<DataTable columns={columns} rows={tasks} caption="Chores" />);

    expect(shown_titles()).toEqual(["Clean", "Bake", "Answer"]);
    expect(JSON.parse(localStorage.getItem("x-app.table.Chores")!)).toEqual({ sorting: [{ key: "Title", descending: true }] });
  });

  it("keeps hidden columns, moved columns and widths where the app leaves them to it", () => {
    const { unmount } = render(<DataTable columns={columns} rows={tasks} remember="chores" />);
    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Note" }));
    fireEvent.keyDown(screen.getByRole("button", { name: /^Size/ }), { key: "ArrowLeft", altKey: true });
    fireEvent.keyDown(screen.getByRole("separator", { name: "Resize the Size column" }), { key: "ArrowRight" });
    unmount();

    render(<DataTable columns={columns} rows={tasks} remember="chores" />);

    expect(header_labels()).toEqual(["Size", "Title"]);
    const kept = JSON.parse(localStorage.getItem("x-app.table.chores")!);
    expect(kept.hidden_columns).toEqual(["Note"]);
    expect(kept.column_order).toEqual(["size", "Title", "Note"]);
    expect(Object.keys(kept.column_widths)).toEqual(["size"]);
    expect(screen.getAllByRole("columnheader")[0]!.style.width).toBe(`${kept.column_widths.size}px`);
  });

  it("resizes and moves columns on its own when the app gives no handlers", () => {
    render(<DataTable columns={columns} rows={tasks} />);

    fireEvent.keyDown(screen.getByRole("button", { name: /^Size/ }), { key: "ArrowRight", altKey: true });

    expect(header_labels()).toEqual(["Title", "Note", "Size"]);
    expect(screen.getByRole("separator", { name: "Resize the Size column" })).toBeTruthy();
  });

  it("keeps nothing when remember is false, and ignores a kept layout it cannot read", () => {
    const { unmount } = render(<DataTable columns={columns} rows={tasks} caption="Chores" remember={false} />);
    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));
    unmount();
    expect(localStorage.length).toBe(0);

    localStorage.setItem("x-app.table.Chores", JSON.stringify({ sorting: "Title" }));
    render(<DataTable columns={columns} rows={tasks} caption="Chores" />);

    expect(shown_titles()).toEqual(["Bake", "Answer", "Clean"]);
  });

  it("leaves what the app controls to the app", () => {
    const on_sorting_change = vi.fn();
    render(<DataTable columns={columns} rows={tasks} caption="Chores" sorting={[]} on_sorting_change={on_sorting_change} />);

    fireEvent.click(screen.getByRole("button", { name: /^Title/ }));

    expect(on_sorting_change).toHaveBeenCalledWith([{ key: "Title", descending: false }]);
    expect(localStorage.getItem("x-app.table.Chores")).toBeNull();
  });
});

describe("lazy", () => {
  interface Item { id: number; name: string }
  const many: Item[] = Array.from({ length: 150 }, (_, index) => ({ id: index, name: `Item ${index + 1}` }));
  const item_columns: TableColumn<Item>[] = [{ label: "Name", cell: (item) => item.name, text: (item) => item.name }];
  let reveal_more: () => void = () => {};
  beforeEach(() => {
    sessionStorage.clear();
    globalThis.IntersectionObserver = class {
      constructor(callback: IntersectionObserverCallback) {
        reveal_more = () => act(() => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
  });

  it("draws rows a page at a time in both views while search still covers every row", () => {
    const { container } = render(<DataTable caption="Items" columns={item_columns} rows={many} row_key={(item) => item.id} remember={false} lazy search grid={{}} />);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(60);
    reveal_more();
    expect(container.querySelectorAll("tbody tr")).toHaveLength(120);

    fireEvent.click(screen.getByRole("radio", { name: "Grid" }));
    expect(container.querySelectorAll(".media-tile")).toHaveLength(120);

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Item 150" } });
    return waitFor(() => expect([...container.querySelectorAll(".media-tile")].map((tile) => tile.textContent)).toEqual([expect.stringContaining("Item 150")]));
  });

  it("returns to the place kept for the tab under its remember name, with as many rows drawn", () => {
    sessionStorage.setItem("x-app.table-scroll.items", JSON.stringify({ top: 900, count: 120 }));
    const { container } = render(<DataTable columns={item_columns} rows={many} row_key={(item) => item.id} remember="items" lazy />);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(120);
    expect(document.documentElement.scrollTop).toBe(900);
  });
});

describe("the keyboard walk of a tree", () => {
  interface Node { id: string; name: string; children?: Node[] }
  const tree: Node[] = [
    { id: "a", name: "Alpha", children: [{ id: "a1", name: "Alpha one" }, { id: "a2", name: "Alpha two" }] },
    { id: "b", name: "Beta" },
  ];
  const node_columns: TableColumn<Node>[] = [{ label: "Name", cell: (node) => node.name }];
  const names = () => [...document.querySelectorAll("tbody tr")].map((row) => row.textContent!.replace(/[▾▸]/g, "").replace(/\d+$/, "").trim());
  const focused = () => (document.activeElement as HTMLElement).textContent!.replace(/[▾▸]/g, "").replace(/\d+$/, "").trim();

  it("moves with Up and Down, opens and steps in with Right, and folds and steps out with Left", () => {
    render(<DataTable columns={node_columns} rows={tree} row_key={(node) => node.id} get_children={(node) => node.children} remember={false} />);
    const rows = document.querySelectorAll<HTMLElement>("tbody tr");
    expect(rows[0]!.tabIndex).toBe(0);
    expect(rows[1]!.tabIndex).toBe(-1);
    rows[0]!.focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(names()).toEqual(["Alpha", "Alpha one", "Alpha two", "Beta"]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(focused()).toBe("Alpha one");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(focused()).toBe("Alpha two");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(focused()).toBe("Alpha");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(names()).toEqual(["Alpha", "Beta"]);
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(focused()).toBe("Beta");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(focused()).toBe("Alpha");
  });
});

describe("picture columns", () => {
  interface Channel { id: string; name: string; avatar: string | null }
  const channels: Channel[] = [{ id: "c1", name: "Cooking", avatar: "data:image/png;base64,AAAA" }, { id: "c2", name: "Tech", avatar: null }];
  const channel_columns: TableColumn<Channel>[] = [
    picture_column<Channel>({ label: "Avatar", src: (row) => row.avatar, shape: "avatar", name: (row) => row.name }),
    { label: "Name", cell: (row) => row.name },
  ];

  it("draws a small avatar in the table, and the grid takes it as each tile's picture", () => {
    const { container } = render(<DataTable columns={channel_columns} rows={channels} row_key={(row) => row.id} remember={false} grid={{}} />);
    expect(container.querySelector("td img.avatar")!.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(container.querySelector("td .avatar-initial")!.textContent).toBe("T");

    fireEvent.click(screen.getByRole("radio", { name: "Grid" }));
    expect(container.querySelector(".media-tile img")!.getAttribute("src")).toBe("data:image/png;base64,AAAA");
    expect(container.querySelector(".media-tile .avatar")).toBeNull();
    expect(container.querySelector(".media-tile")!.textContent).toContain("Cooking");
  });
});

describe("the cards view", () => {
  it("offers Cards only when the grid turns it on, and lays the tiles out as wide rows", () => {
    const { container, rerender } = render(<DataTable caption="Tasks" columns={columns} rows={tasks} remember={false} grid={{}} />);
    expect(screen.queryByRole("radio", { name: "Cards" })).toBeNull();
    rerender(<DataTable caption="Tasks" columns={columns} rows={tasks} remember={false} grid={{ cards: true }} />);
    fireEvent.click(screen.getByRole("radio", { name: "Cards" }));
    expect(container.querySelector(".media-grid.media-rows .media-tile")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Grid" }));
    expect(container.querySelector(".media-rows")).toBeNull();
  });
});

describe("searchable columns", () => {
  it("keeps the search box out of a column set searchable false", async () => {
    interface Video { id: string; title: string; note: string }
    const videos: Video[] = [{ id: "1", title: "Bread", note: "about cats" }, { id: "2", title: "Cats", note: "" }];
    const { container } = render(<DataTable caption="Videos" columns={[{ label: "Title", cell: (row: Video) => row.title }, { label: "Note", cell: (row: Video) => row.note, searchable: false }]} rows={videos} row_key={(row) => row.id} remember={false} search />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "cats" } });
    await waitFor(() => expect([...container.querySelectorAll("tbody tr")].map((row) => row.querySelector("td")!.textContent)).toEqual(["Cats"]));
  });
});

describe("reordering tiles", () => {
  it("moves a tile a place with Alt and an arrow, and drops a dragged tile after the one it lands on", () => {
    const on_reorder = vi.fn();
    const { container } = render(<DataTable caption="Tasks" columns={columns} rows={tasks} row_key={(row) => row.id} remember={false} grid={{ view: "grid" }} on_reorder={on_reorder} />);
    const slots = container.querySelectorAll<HTMLElement>(".tile-slot");
    expect(slots).toHaveLength(tasks.length);
    fireEvent.keyDown(slots[0]!.querySelector("a")!, { key: "ArrowRight", altKey: true });
    expect(on_reorder).toHaveBeenLastCalledWith([tasks[1], tasks[0], ...tasks.slice(2)], null);

    fireEvent.dragStart(slots[0]!);
    fireEvent.dragOver(slots[2]!);
    fireEvent.drop(slots[2]!);
    expect(on_reorder).toHaveBeenLastCalledWith([tasks[1], tasks[2], tasks[0], ...tasks.slice(3)], null);
  });
});

describe("range filters", () => {
  interface Video { id: string; title: string; views: number }
  const videos: Video[] = [{ id: "a", title: "Small", views: 900 }, { id: "b", title: "Middle", views: 50_000 }, { id: "c", title: "Big", views: 2_000_000 }];
  const video_columns: TableColumn<Video>[] = [
    { label: "Title", cell: (row) => row.title },
    { label: "Views", id: "views", cell: (row) => `${row.views} views`, sort: (row) => row.views, ranges: [{ label: "Under 10K", to: 9_999 }, { label: "Over 1M", from: 1_000_000 }] },
  ];
  const titles = () => [...document.querySelectorAll("tbody tr")].map((row) => row.querySelector("td")!.textContent);
  beforeEach(() => window.localStorage.clear());

  it("picks a range from the list, and keeps a named custom range in the list for next time", () => {
    const { unmount } = render(<DataTable columns={video_columns} rows={videos} row_key={(row) => row.id} remember="videos" />);
    fireEvent.click(screen.getByRole("button", { name: /Filter by Views/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Over 1M" }));
    expect(titles()).toEqual(["Big"]);

    // A click soon after the popover closed counts as the one that closed it.
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 1000);
    fireEvent.click(screen.getByRole("button", { name: /Filter by Views/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Custom…" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "10000" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "100000" } });
    fireEvent.change(screen.getByLabelText("Name to keep it under"), { target: { value: "Mid-size" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(titles()).toEqual(["Middle"]);
    unmount();

    render(<DataTable columns={video_columns} rows={videos} row_key={(row) => row.id} remember="videos" />);
    fireEvent.click(screen.getByRole("button", { name: /Filter by Views/ }));
    expect(screen.getByRole("menuitemradio", { name: "Mid-size" })).toBeTruthy();
    vi.restoreAllMocks();
  });
});
