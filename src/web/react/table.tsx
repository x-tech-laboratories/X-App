// A React table drawn like the page's own on TanStack Table: sorting by one column or several, columns the user moves, resizes,
// hides and filters, rows nested under rows, rows in groups under headings, rows dragged by the app's rules, long lists drawn
// only where they show, and cards on phones. Sorting, filtering by typed text, grouping by a column and hiding columns work
// on their own unless the app takes them over.

import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactElement, type ReactNode, type RefObject } from "react";
import { columnOrderingFeature, columnVisibilityFeature, createExpandedRowModel, createSortedRowModel, rowExpandingFeature, rowSortingFeature, tableFeatures, useTable, type ColumnDef, type ExpandedState, type Row as TanstackRow, type RowData } from "@tanstack/react-table";
import { cx } from "../dom.ts";
import { browser_storage, read_pref, write_pref } from "../prefs.ts";
import { clamp_width, column_id, compare_values, move_column, ordered_columns, sort_after_click, sorting_list, type Sorting, type SortValue } from "../tables.ts";
import { placement_at, type DropPlacement } from "../tree.ts";
import { virtual_window } from "../virtual.ts";
import { use_reveal } from "./reveal.ts";
import { SearchBox, Segmented } from "./controls.tsx";
import { CloseIcon, DeleteIcon, DragIcon, FoldIcon, Icon } from "./icons.tsx";
import { Section } from "./layout.tsx";
import { Avatar, Cover, MediaGrid, MediaTile, type MediaGridSize } from "./media.tsx";
import { ContextMenu, MenuList, Popover } from "./menus.tsx";
import { use_phone } from "./phone.ts";
import { ResizeHandle } from "./split.tsx";

export type { Sorting } from "../tables.ts";
export type { DropPlacement } from "../tree.ts";

// ── Columns ──────────────────────────────────────────────────────────────────

export interface TableColumn<Row> {
  label: string;
  // What the heading shows in place of the label, such as an icon; the label still names the column to screen readers, menus, filters and phone cards, and shows on hover.
  header?: ReactNode;
  // A name that stays put when the label changes, used by the sorting, order, widths and hidden columns; the label when not given.
  id?: string;
  cell: (row: Row) => ReactNode;
  // A value to sort by; the cell itself when it is text or a number, and otherwise the column does not sort, unless the table's rows come sorted.
  sort?: (row: Row) => string | number | null;
  // Set false to keep a click from sorting by it.
  sortable?: boolean;
  // The words the cell shows, which the column's own filter searches and its groups are named by; the cell or sort value when it is text or a number.
  text?: (row: Row) => string;
  // The row's places in a tree, such as its categories, each the path of names from the top. Group by this column then
  // gives each level its own heading, nested and folding, and offers grouping down to a chosen level, such as the top
  // level only; a row with several places shows under each.
  tree_paths?: (row: Row) => string[][];
  // Set false to leave out the column's own text filter or its Group by choice.
  filterable?: boolean;
  // Set false to keep the search box from looking in this column, such as a long description or a count.
  searchable?: boolean;
  // Ranges the column's filter offers in place of a text search, over its sort value (a number, or a date as epoch
  // seconds): a list picked one at a time, such as Under 10K or This week, with Custom… for exact bounds, which the
  // user may name and keep for next time. range_input says how Custom… asks for a bound.
  ranges?: TableRange[];
  range_input?: "number" | "date";
  groupable?: boolean;
  class?: string;
  // The width it starts at and the narrowest and widest a drag may make it, in pixels.
  width?: number;
  min_width?: number;
  max_width?: number;
  // Whether the user may hide it or move it; both are allowed when not given.
  hideable?: boolean;
  movable?: boolean;
  // What the column's funnel button opens, such as a search box or MenuList choices; a function is handed the close.
  filter?: ReactNode | ((close: () => void) => ReactNode);
  // Lights the funnel up while the column's filter holds back rows.
  filter_active?: boolean;
  // Which side the cells sit on. A column whose cells read as quantities, such as "60 kg", "1:30" or "80%", sits on the
  // right so their digits line up, and any other on the left; set it only to override that, with a comment saying why.
  align?: "left" | "right";
  // Set false to leave the column off a grid's tiles while the table still shows it, such as long notes.
  tile?: false;
  // A picture column (`picture_column`): its picture per row, which the grid also takes as each tile's picture.
  picture?: (row: Row) => string | null | undefined;
  // Set false to leave the column's name off its cells in a phone's cards, for cells that say what they are, such as a
  // nutrient's name and its unit.
  card_label?: false;
}

// A range a column's filter offers: rows whose value lies from `from` up to `to`, either left open; a function gives a
// bound worked out when the filter runs, such as the start of this week.
export interface TableRange {
  label: string;
  from?: number | (() => number);
  to?: number | (() => number);
}

interface SavedRange { label: string; from?: number; to?: number }

// Whether a table with a grid shows its rows as the table or as tiles.
export type TableView = "table" | "grid" | "cards";

// The rows as tiles, one per row, in place of the table, with the same control row: search, filters, Group and Columns
// work as in the table, Columns choosing the lines under each tile's title, and Sort stands in for the headings.
export interface TableGrid<Row> {
  // The tile's picture, such as an exercise's photo.
  image?: (row: Row) => string | null | undefined;
  // Where a tile leads, opened in a new tab, and what a plain click on its picture or title does in place.
  href?: (row: Row) => string;
  on_open?: (row: Row) => void;
  // The buttons in a tile's corner, such as a menu; the actions column's buttons when not given.
  actions?: (row: Row) => ReactNode;
  // Text over the picture's corner, such as a video's length; a faded tile, such as a video already watched; a line
  // after the values, such as how far in a video was left; and what comes before the picture, such as a place in a
  // playlist, handed the row's place among the tiles shown.
  corner?: (row: Row) => ReactNode;
  dimmed?: (row: Row) => boolean;
  below?: (row: Row) => ReactNode;
  lead?: (row: Row, index: number) => ReactNode;
  size?: MediaGridSize;
  // Whether each value under the tile's title starts with its column's name, "Equipment Barbell", or shows alone, until
  // the user ticks Show labels in the Columns menu; either way they run on one after another, parted by a dot, over two
  // lines at most.
  labels?: boolean;
  // Offers Cards beside Table and Grid: each row a wide card, its picture on the left and its words on the right, such
  // as search results with photos. Off unless the app turns it on.
  cards?: boolean;
  // The view shown and its change; the table keeps the user's choice itself, starting as the table, when not given.
  view?: TableView;
  on_view_change?: (view: TableView) => void;
}

export interface RowGroup<Row> {
  key: string;
  label: ReactNode;
  rows: Row[];
  class_name?: string;
  // A heading's place in a tree of headings: its level from 0 and its parent's key, so it sits indented under its parent
  // and folds away with it.
  depth?: number;
  parent?: string;
}

// Draws only the rows in view; the table's .table-wrap scrolls, so the app gives it a height.
export interface TableVirtual {
  // Every row's height in pixels, group headings included; measured from a drawn row when not given.
  row_height?: number;
  // How many rows past each edge of the view are drawn too.
  overscan?: number;
  // A phone card's height in pixels; measured like the rows when neither height is given, and otherwise phones draw every row when it is left out.
  card_height?: number;
}

export interface DataTableProps<Row> {
  columns: TableColumn<Row>[];
  rows: Row[];
  // Rows under headings, each group sorted on its own; used in place of `rows`; a heading hides while the filter empties its group.
  groups?: RowGroup<Row>[];
  // A row's stable key, such as its id; rows keep their place when there is none.
  row_key?: (row: Row) => string | number;
  caption?: string;
  // The name the layout the user gives the table is kept under between visits: its sorting, column order, widths, hidden
  // columns and grouping, each where the app leaves it to the table. The caption when not given, so a table with a caption
  // remembers without app code; false keeps nothing, for a table whose layout the app sets each time, with a comment saying why.
  remember?: string | false;
  virtual?: TableVirtual;
  // Draws the rows or tiles a page at a time, the next page as the end nears, while search, filters, sorting and
  // grouping still cover every row; a remembered table also returns to where the reader was in the tab's session.
  lazy?: boolean;
  // Lets the last column on show take the room the others' fixed widths leave.
  fill_last_column?: boolean;
  // Classes added to the .table-wrap, such as Halon's scroll or sticky-head.
  wrap_class?: string;
  // Keeps every row one line high, cutting long text off with an ellipsis, as a virtual table's fixed row height needs; pair it with Halon's fit or set widths.
  single_line?: boolean;
  // A table inside a form, such as a food's other units: no sorting, filters, grouping, column menu, moving, resizing or
  // remembered layout, Halon's form-table look, and rows that drag only by their grip so their fields keep their text selection.
  form?: boolean;
  // The table's control row above it. Its left side acts on the data: Add, the search box, the app's own actions from
  // tools (such as Clear checked) and Clear filters. Its right side changes how the table shows it: the app's view
  // controls from view_tools (such as Table or Grid), then Group and Columns. toolbar false leaves the row out, for a
  // small table set in a page, with a comment saying why; a form table has only its Add button there.
  tools?: ReactNode;
  view_tools?: ReactNode;
  toolbar?: false;
  // Tiles as a second view of the rows, chosen from Table and Grid at the start of the control row's right side.
  grid?: TableGrid<Row>;
  // A search box after Add that keeps the rows holding every typed word in any column's text; true names it from the
  // caption ("Search exercises"), a string names it.
  search?: boolean | string;
  // The Add button that starts the control row and adds a row; add_label names it, "Add row" when not given.
  on_add?: () => void;
  add_label?: string;
  // The table's one Actions column, last and never hidden or moved, shown when the table has any row action: the app's own
  // buttons from row_actions, such as row_actions' RowActionButtons, then a × from on_remove that removes the row, named by
  // row_label; the app asks first where a removal needs it. Keep row_actions the same function between draws, as with columns.
  row_actions?: (row: Row) => ReactNode;
  on_remove?: (row: Row) => void;
  // The Actions column's width in pixels when it holds the app's buttons; one button's width when it holds only the ×.
  actions_width?: number;
  // Rows the user moves by their grip, dragged or with the arrow keys, handed back as the new order of their parent's rows
  // (the top level's when parent is null); the grips show while the table is neither sorted nor grouped.
  on_reorder?: (rows: Row[], parent: Row | null) => void;

  // One sorting or several, the first deciding first; without on_sort or on_sorting_change it is where the table's own sorting starts.
  sorting?: Sorting | Sorting[];
  // The rows come already in order, such as from a database, so the table only shows and changes the sorting.
  manual_sorting?: boolean;
  // A click sorts by one column, flipping it on a second click.
  on_sort?: (sorting: Sorting) => void;
  // A click sorts by one column and Shift+click adds or flips one; a third click takes a column out.
  on_sorting_change?: (sorting: Sorting[]) => void;

  // Column ids in the order shown; dragging a header, or Alt+arrow on it, moves a column.
  column_order?: string[];
  on_column_order_change?: (order: string[]) => void;
  // Widths in pixels by column id; called as an edge is dragged, then with done once it is let go. Widths given without
  // on_column_widths_change are where the table's own sizing starts.
  column_widths?: Record<string, number>;
  on_column_widths_change?: (widths: Record<string, number>, done: boolean) => void;
  // Column ids the user has hidden, chosen from a Columns button or by right-clicking the header; without on_hidden_columns_change it is where the table's own hiding starts.
  hidden_columns?: string[];
  on_hidden_columns_change?: (hidden: string[]) => void;
  // Set false to leave out the Columns button and header menu.
  column_hiding?: boolean;
  // Every table's columns resize by dragging their edges, form tables too; false keeps them at their widths, for a table
  // that cannot take it, with a comment saying why.
  column_resizing?: false;

  // Keeps only the rows that pass, and in a tree the rows above any that pass.
  row_passes?: (row: Row) => boolean;
  // Shows a Clear filters button while any column's filter is active.
  on_clear_filters?: () => void;

  // The column id whose values group the rows under headings, when the app passes no groups; the user changes it from the Group by button.
  group_by?: string | null;
  on_group_by_change?: (group_by: string | null) => void;

  // The rows nested under a row, which makes the table a tree sorted level by level.
  get_children?: (row: Row) => Row[] | undefined;
  // Keys of the open rows, from row_key, or true for all of them; every row is open when not given.
  expanded?: string[] | true;
  on_expanded_change?: (expanded: string[]) => void;

  on_row_click?: (row: Row, event: MouseEvent<HTMLTableRowElement>) => void;
  on_row_context_menu?: (row: Row, event: MouseEvent<HTMLTableRowElement>) => void;
  on_row_double_click?: (row: Row, event: MouseEvent<HTMLTableRowElement>) => void;
  // Makes the rows focusable, the active one in the Tab order, and hands on their keys with how many rows a page holds.
  on_row_key_down?: (row: Row, event: KeyboardEvent<HTMLTableRowElement>, page: { rows_per_page: number }) => void;
  // The row_key of the row Tab reaches, such as the keyboard cursor.
  active_row?: string | number;
  // Marks a row picked for assistive technology.
  row_selected?: (row: Row) => boolean;
  // A class for a row, such as one that marks it picked.
  row_class?: (row: Row) => string | undefined;
  // A row's hover text.
  row_title?: (row: Row) => string | undefined;
  // Inline style for a row, such as a custom property its cells read for a tint.
  row_style?: (row: Row) => CSSProperties | undefined;
  // A full-width row after a row, such as an inline form for a new child; a virtual table counts it in its row's height.
  render_after_row?: (row: Row) => ReactNode;

  // Makes rows draggable; the app decides what moves, such as every picked row.
  on_row_drag_start?: (row: Row, event: DragEvent<HTMLTableRowElement>) => void;
  on_row_drag_end?: () => void;
  // Where a dragged row may land on this row; without it only a drag started in this table lands, anywhere.
  can_drop_on_row?: (row: Row, placement: DropPlacement) => boolean;
  // Whether a row's middle drops inside it, splitting rows into quarters, or only beside it, splitting them into halves.
  allow_inside_drop?: boolean;
  on_row_drop?: (row: Row, placement: DropPlacement, event: DragEvent<HTMLTableRowElement>) => void;

  // Collapsible group headings (keys of groups currently collapsed) and dropping rows onto a group heading.
  collapsed_groups?: readonly string[];
  on_collapsed_groups_change?: (collapsed: string[]) => void;
  can_drop_on_group?: (group: RowGroup<Row>) => boolean;
  on_group_drop?: (group: RowGroup<Row>, event: DragEvent<HTMLTableRowElement>) => void;

  // Built-in multi-selection: adds a leading checkbox column with Select all, Ctrl/Cmd+click toggle, and Shift+click range selection.
  selected_keys?: ReadonlySet<string>;
  on_selected_keys_change?: (next: Set<string>) => void;
  row_label?: (row: Row) => string;
}

// A column's heading: its header with the label kept for screen readers and hover, or the label alone.
function heading<Row>(column: TableColumn<Row>): ReactNode {
  if (column.header === undefined) return column.label;
  return (
    <span className="column-header" title={column.label}>
      <span aria-hidden="true">{column.header}</span>
      <span className="visually-hidden">{column.label}</span>
    </span>
  );
}

const is_empty = (value: SortValue): boolean => value === null || value === undefined || value === "";

// The cell when it is text or a number, which sorts, filters and groups a column the app gave no values.
function plain_cell<Row>(column: TableColumn<Row>, row: Row): string | number | null {
  const shown = column.cell(row);
  return typeof shown === "string" || typeof shown === "number" ? shown : null;
}

// The words a row shows in a column: its text, its cell when that is text or a number, or a sort value that is text; null when none is.
function text_in<Row>(column: TableColumn<Row>, row: Row): string | null {
  if (column.text) return column.text(row);
  const cell = plain_cell(column, row);
  if (cell !== null) return String(cell);
  const value = column.sort?.(row);
  return typeof value === "string" ? value : null;
}

// A cell that reads as a quantity: a number, maybe signed, with its unit or a time such as 1:30, but not a date.
const QUANTITY = /^[−+-]?\d[\d.,:]*(?:\s?(?:%|[^\d\s-][^]{0,30}))?$/;
const DATE = /^\d{4}-\d{2}/;

// The columns whose cells all read as quantities sit on the right, unless the column sets its own side.
function right_aligned<Row>(columns: TableColumn<Row>[], sample: Row[]): Set<string> {
  const right = new Set<string>();
  for (const column of columns) {
    if (column.align === "left" || column.class?.split(" ").includes("number")) continue;
    if (column.align === "right") {
      right.add(column_id(column));
      continue;
    }
    const texts = sample.map((row) => (column.text ? column.text(row) : plain_cell(column, row))).filter((text) => text !== null && text !== "");
    if (texts.length > 0 && texts.every((text) => typeof text === "number" || (QUANTITY.test(text!.trim()) && !DATE.test(text!.trim())))) right.add(column_id(column));
  }
  return right;
}

// Whether the text holds every word typed, ignoring case.
function holds_words(text: string, typed: string): boolean {
  const lower = text.toLocaleLowerCase();
  return typed.toLocaleLowerCase().split(/\s+/).filter(Boolean).every((word) => lower.includes(word));
}

// The rows that pass and, in a tree, those above a row that passes, with each row's passing children.
function filtered_tree<Row>(rows: Row[], passes: (row: Row) => boolean, get_children: ((row: Row) => Row[] | undefined) | undefined, kept_children: Map<Row, Row[]>): Row[] {
  return rows.filter((row) => {
    const children = get_children ? filtered_tree(get_children(row) ?? [], passes, get_children, kept_children) : [];
    kept_children.set(row, children);
    return passes(row) || children.length > 0;
  });
}

// ── Rows ─────────────────────────────────────────────────────────────────────

// What a row hands back to the table, read from the table's latest draw.
interface RowEvents<Row> {
  click: (row: Row, key: string, event: MouseEvent<HTMLTableRowElement>) => void;
  double_click: (row: Row, event: MouseEvent<HTMLTableRowElement>) => void;
  context_menu: (row: Row, event: MouseEvent<HTMLTableRowElement>) => void;
  key_down: (row: Row, event: KeyboardEvent<HTMLTableRowElement>) => void;
  toggle: (id: string, open: boolean) => void;
  toggle_select: (key: string, shift: boolean) => void;
  drag_start: (row: Row, id: string, event: DragEvent<HTMLTableRowElement>) => void;
  drag_end: () => void;
  drag_over: (row: Row, id: string, event: DragEvent<HTMLTableRowElement>) => void;
  drag_leave: (id: string) => void;
  drop: (row: Row, id: string, event: DragEvent<HTMLTableRowElement>) => void;
  grip_key: (row: Row, event: KeyboardEvent<HTMLButtonElement>) => void;
}

// The table's one Actions column: the app's buttons, then a × that removes the row; on_remove and row_label are read when clicked.
function actions_column<Row>(props: RefObject<DataTableProps<Row>>, buttons: ((row: Row) => ReactNode) | undefined, removes: boolean, width: number | undefined): TableColumn<Row> {
  return {
    label: "Actions",
    id: "actions",
    header: "",
    class: buttons ? "actions-cell" : "action-cell",
    ...(buttons && width !== undefined ? { width } : {}),
    sortable: false,
    filterable: false,
    groupable: false,
    hideable: false,
    movable: false,
    cell: (row) => (
      <div className="row-actions">
        {buttons?.(row)}
        {/* A record table deletes the record, with the red bin used for Delete everywhere; a form table's × only takes the
            row out of the list being edited, such as an ingredient from a recipe. */}
        {removes && (props.current.form
          ? (
            <button type="button" className="icon remove" aria-label={`Remove ${props.current.row_label?.(row) ?? "row"}`} title="Remove" onClick={(event) => { event.stopPropagation(); props.current.on_remove?.(row); }}>
              <Icon icon={CloseIcon} />
            </button>
          )
          : (
            <button type="button" className="icon danger" aria-label={`Delete ${props.current.row_label?.(row) ?? "row"}`} title="Delete" onClick={(event) => { event.stopPropagation(); props.current.on_remove?.(row); }}>
              <Icon icon={DeleteIcon} />
            </button>
          ))}
      </div>
    ),
  };
}

// A row starts to drag only once its grip is pressed, and stops being draggable when the press ends.
function arm_row(row: HTMLTableRowElement | null): void {
  if (!row) return;
  row.draggable = true;
  window.addEventListener("pointerup", () => { row.draggable = false; }, { once: true });
}

interface TableRowProps<Row> {
  original: Row;
  id: string;
  row_key: string;
  depth: number;
  open: boolean;
  child_count: number;
  columns: TableColumn<Row>[];
  tree: boolean;
  selectable: boolean;
  select_label: string | undefined;
  class_name: string | undefined;
  title: string | undefined;
  style: CSSProperties | undefined;
  selected: boolean | undefined;
  tab_index: number | undefined;
  keyed: boolean;
  // The row's place in the table's own keyboard walk, when the table walks its tree itself.
  nav?: string;
  draggable: boolean;
  // The grip's label, such as "Move tortilla", for a row moved only by its grip.
  grip: string | undefined;
  after: ReactNode;
  events: RefObject<RowEvents<Row>>;
}

function TableRowView<Row>(props: TableRowProps<Row>) {
  const { original, id, columns, events } = props;
  const after = props.after;
  const total_cols = columns.length + (props.selectable ? 1 : 0);
  const grip = props.grip;
  const drags = props.draggable || grip !== undefined;
  const grip_button = grip !== undefined && (
    <button
      type="button"
      className="row-grip"
      aria-label={grip}
      aria-keyshortcuts="ArrowUp ArrowDown"
      title="Drag to move, or use the arrow keys"
      onPointerDown={(event) => arm_row(event.currentTarget.closest("tr"))}
      onKeyDown={(event) => events.current.grip_key(original, event)}
      onClick={(event) => event.stopPropagation()}
    >
      <Icon icon={DragIcon} />
    </button>
  );
  return (
    <>
      <tr
        className={props.class_name}
        title={props.title}
        style={props.style}
        data-row-key={props.keyed || grip !== undefined ? props.row_key : undefined}
        tabIndex={props.tab_index}
        data-nav={props.nav}
        aria-selected={props.selected}
        draggable={props.draggable || undefined}
        onDragStart={drags ? (event) => events.current.drag_start(original, id, event) : undefined}
        onDragEnd={drags ? (event) => { if (grip !== undefined) event.currentTarget.draggable = false; events.current.drag_end(); } : undefined}
        onDragOver={(event) => events.current.drag_over(original, id, event)}
        onDragLeave={() => events.current.drag_leave(id)}
        onDrop={(event) => events.current.drop(original, id, event)}
        onClick={(event) => events.current.click(original, props.row_key, event)}
        onDoubleClick={(event) => events.current.double_click(original, event)}
        onKeyDown={(event) => events.current.key_down(original, event)}
        onContextMenu={(event) => events.current.context_menu(original, event)}
      >
        {props.selectable && (
          <td className="select-col" onClick={(event) => event.stopPropagation()}>
            <input
              type="checkbox"
              checked={Boolean(props.selected)}
              onChange={() => events.current.toggle_select(props.row_key, false)}
              aria-label={props.select_label}
            />
          </td>
        )}
        {columns.map((column, index) => {
          // A phone card names each cell by its column unless the column says what it is without one.
          const label = column.card_label === false ? "" : column.label;
          if (!props.tree || index > 0) return <td key={column_id(column)} className={column.class} data-label={label}>{index === 0 && grip_button}{column.cell(original)}</td>;
          const count = props.child_count;
          return (
            <td key={column_id(column)} className={[column.class, "tree-cell"].filter(Boolean).join(" ")} data-label={label} style={{ "--tree-depth": props.depth } as CSSProperties}>
              {grip_button}
              {count > 0 ? (
                <button type="button" className="icon tree-toggle" aria-expanded={props.open} aria-label={props.open ? "Collapse" : "Expand"} onClick={(event) => { event.stopPropagation(); events.current.toggle(id, props.open); }}>
                  <FoldIcon open={props.open} />
                </button>
              ) : <span className="tree-spacer" />}
              {column.cell(original)}
              {count > 0 && !props.open && <span className="tree-count" title={`${count} inside`}>{count}</span>}
            </td>
          );
        })}
      </tr>
      {after !== undefined && after !== null && typeof after !== "boolean" && <tr className="row-extra"><td colSpan={total_cols}>{after}</td></tr>}
    </>
  );
}

function same_style(first: CSSProperties | undefined, second: CSSProperties | undefined): boolean {
  if (first === second) return true;
  if (!first || !second) return false;
  const keys = Object.keys(first) as (keyof CSSProperties)[];
  return keys.length === Object.keys(second).length && keys.every((key) => first[key] === second[key]);
}

function same_row<Row>(before: TableRowProps<Row>, after: TableRowProps<Row>): boolean {
  return (Object.keys(after) as (keyof TableRowProps<Row>)[]).every((key) => key === "style" ? same_style(before.style, after.style) : before[key] === after[key]);
}

// A row draws again only when something it shows changes, so picking one row leaves the others alone.
const TableRow = memo(TableRowView, same_row) as <Row>(props: TableRowProps<Row> & { key?: string }) => ReactElement;

// A group's heading or one of the rows, in the order drawn.
type Line<Row extends RowData> = { kind: "group"; group: RowGroup<Row> } | { kind: "row"; row: TanstackRow<Features, Row>; key: string };

// What the table asks of TanStack: sorting, moving and hiding columns, and opening nested rows.
const features = tableFeatures({
  rowSortingFeature,
  columnOrderingFeature,
  columnVisibilityFeature,
  rowExpandingFeature,
  sortedRowModel: createSortedRowModel(),
  expandedRowModel: createExpandedRowModel(),
});
type Features = typeof features;


// ── Table ────────────────────────────────────────────────────────────────────

// A virtual row's height until a drawn one is measured.
const FIRST_ROW_HEIGHT = 32;
const EMPTY_SELECTION: ReadonlySet<string> = new Set();

export function DataTable<Row extends RowData>(props: DataTableProps<Row>) {
  const { columns: given_columns, row_key, caption, get_children, row_passes, groups, allow_inside_drop = true, fill_last_column: fill_last = false } = props;
  const form = props.form === true;
  const latest_props = useRef(props);
  latest_props.current = props;
  const adds = Boolean(props.on_add);
  const removes = Boolean(props.on_remove);
  const add_label = props.add_label ?? "Add row";
  const row_actions = props.row_actions;
  const with_actions = useMemo(() => {
    // A column with an empty label and no id would have the empty id, which the table refuses; its place names it.
    const named = given_columns.some((column) => column.id === undefined && column.label === "")
      ? given_columns.map((column, index) => (column.id === undefined && column.label === "" ? { ...column, id: `column-${index + 1}` } : column))
      : given_columns;
    return removes || row_actions ? [...named, actions_column<Row>(latest_props, row_actions, removes, props.actions_width)] : named;
  }, [given_columns, removes, row_actions, props.actions_width]);
  const rows = useMemo(() => groups ? groups.flatMap((group) => group.rows) : props.rows, [groups, props.rows]);
  // Quantity columns take Halon's number look; worked out from the first rows, and kept while the answer stays the same.
  const right_ids = useMemo(() => [...right_aligned(with_actions, rows.slice(0, 100))].join("\n"), [with_actions, rows]);
  const columns = useMemo(() => {
    const right = new Set(right_ids.split("\n").filter(Boolean));
    return with_actions.map((column) => (right.has(column_id(column)) ? { ...column, class: [column.class, "number"].filter(Boolean).join(" ") } : column));
  }, [with_actions, right_ids]);
  const [own_expanded, set_own_expanded] = useState<string[] | true>(true);
  const [open_filter, set_open_filter] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const filter_closed = useRef({ id: "", at: 0 });
  const [columns_menu, set_columns_menu] = useState<{ x: number; y: number } | null>(null);
  const [sort_menu, set_sort_menu] = useState<{ x: number; y: number } | null>(null);
  const [dragged, set_dragged] = useState<string | null>(null);
  const [drop_target, set_drop_target] = useState<{ id: string; after: boolean } | null>(null);
  const resizing = useRef(false);
  const header_cells = useRef(new Map<string, HTMLTableCellElement>());
  const [measured, set_measured] = useState<Record<string, number>>({});
  const [row_dragging, set_row_dragging] = useState(false);
  const [row_drop, set_row_drop] = useState<{ id: string; placement: DropPlacement } | null>(null);
  const [tile_drop, set_tile_drop] = useState<{ key: string; placement: DropPlacement } | null>(null);
  const [group_drop, set_group_drop] = useState<string | null>(null);
  const last_selected = useRef<string | null>(null);
  const manual = props.manual_sorting === true;

  // The sorting, filters, grouping and hidden columns the table keeps itself while the app leaves them to it.
  const sorts_itself = !manual && !props.on_sort && !props.on_sorting_change;
  const remember_name = props.remember === false || form ? null : props.remember ?? caption ?? null;
  const remembered = use_remembered_layout(remember_name);
  const [own_sorting, set_own_sorting] = useState<Sorting[]>(() => remembered.saved.sorting ?? sorting_list(props.sorting));
  const [own_filters, set_own_filters] = useState<Record<string, string>>({});
  const [own_ranges, set_own_ranges] = useState<Record<string, TableRange>>({});
  const [saved_ranges, set_saved_ranges] = useState<Record<string, SavedRange[]>>(() => remembered.saved.saved_ranges ?? {});
  const [own_search, set_own_search] = useState("");
  const [own_group_by, set_own_group_by] = useState<string | null>(() => remembered.saved.group_by !== undefined ? remembered.saved.group_by : props.group_by ?? null);
  // How many levels of a tree column's grouping show, all of them when null; and the headings the user folded.
  const [group_levels, set_group_levels] = useState<number | null>(() => remembered.saved.group_levels ?? null);
  const [own_folded, set_own_folded] = useState<string[]>([]);
  const [own_nav, set_own_nav] = useState<string | null>(null);
  const [group_menu, set_group_menu] = useState<{ x: number; y: number } | null>(null);
  const group_by = groups ? null : props.on_group_by_change ? props.group_by ?? null : own_group_by;
  const [own_hidden, set_own_hidden] = useState<string[]>(() => remembered.saved.hidden_columns ?? props.hidden_columns ?? []);
  const [own_widths, set_own_widths] = useState<Record<string, number>>(() => remembered.saved.column_widths ?? props.column_widths ?? {});
  const [own_order, set_own_order] = useState<string[] | undefined>(() => remembered.saved.column_order);
  const [own_view, set_own_view] = useState<TableView>(() => remembered.saved.view ?? "table");
  const [own_labels, set_own_labels] = useState<boolean | undefined>(() => remembered.saved.labels);
  const labels = own_labels ?? props.grid?.labels ?? false;
  const wanted_view: TableView = props.grid && !form ? props.grid.view ?? own_view : "table";
  const shown_view: TableView = wanted_view === "cards" && !props.grid?.cards ? "grid" : wanted_view;
  const tiled = shown_view !== "table";
  // Widths and order the app leaves to the table, which then sizes and moves its columns itself.
  const sizes_itself = !props.on_column_widths_change;
  const orders_itself = !props.on_column_order_change && props.column_order === undefined;

  const by_id = useMemo(() => new Map(columns.map((column) => [column_id(column), column])), [columns]);
  const all_ids = columns.map(column_id);

  // Only the first rows are read to tell whether a column's cells are text, so a long table stays quick to draw.
  const sample = useMemo(() => rows.slice(0, 100), [rows]);

  // Each column's sort value: its own, its text, or its cell where any row shows text or a number there.
  const sort_values = useMemo(() => new Map(columns.map((column) => {
    const value = column.sortable === false ? undefined
      : column.sort ?? column.text ?? (sample.some((row) => plain_cell(column, row) !== null) ? (row: Row) => plain_cell(column, row) : undefined);
    return [column_id(column), value];
  })), [columns, sample]);

  // Each column's words where any row shows some, which its own filter searches and its groups are named by.
  const text_values = useMemo(() => new Map(columns.map((column) => {
    const has_text = column.text !== undefined || sample.some((row) => text_in(column, row) !== null);
    return [column_id(column), has_text ? (row: Row) => text_in(column, row) ?? "" : undefined];
  })), [columns, sample]);

  const is_sortable = (column: TableColumn<Row> | undefined): boolean => !form && Boolean(column) && (manual ? column!.sortable !== false : Boolean(sort_values.get(column_id(column!))));
  // Rows that come sorted keep every key, even one naming no column, so a click never drops it.
  const requested = sorts_itself ? own_sorting : sorting_list(props.sorting);
  const sorting = manual ? requested : requested.filter((key) => is_sortable(by_id.get(key.key)));
  const hidden = props.on_hidden_columns_change ? props.hidden_columns ?? [] : own_hidden;
  const can_hide = !form && props.column_hiding !== false && columns.length > 1;
  const widths = sizes_itself ? own_widths : props.column_widths ?? {};
  const expanded = props.expanded ?? own_expanded;
  const tree = get_children !== undefined;

  // ── Rows ──

  // The app's filter and the words typed into the columns' own filters, all of which a row passes.
  const passes = useMemo(() => {
    const typed = Object.entries(own_filters).flatMap(([id, words]) => {
      const text = text_values.get(id);
      return words.trim() && text ? [{ text, words }] : [];
    });
    // The search box's words may each sit in a different column, so a row is searched as all its columns' text.
    const searched = new Set(columns.filter((column) => column.searchable !== false).map(column_id));
    const texts = [...text_values.entries()].flatMap(([id, text]) => (text && searched.has(id) ? [text] : []));
    if (own_search.trim()) typed.push({ text: (row: Row) => texts.map((text) => text(row)).join("\n"), words: own_search });
    const ranged = Object.entries(own_ranges).flatMap(([id, range]) => {
      const value = sort_values.get(id);
      if (!value) return [];
      const bound = (edge: TableRange["from"]) => (typeof edge === "function" ? edge() : edge);
      const from = bound(range.from);
      const to = bound(range.to);
      return [(row: Row) => {
        const of = value(row);
        return typeof of === "number" && (from === undefined || of >= from) && (to === undefined || of <= to);
      }];
    });
    if (typed.length === 0 && ranged.length === 0) return row_passes;
    return (row: Row) => (!row_passes || row_passes(row)) && typed.every(({ text, words }) => holds_words(text(row), words)) && ranged.every((test) => test(row));
  }, [own_filters, own_ranges, own_search, text_values, sort_values, row_passes, columns]);

  const { data, children_of } = useMemo(() => {
    if (!passes) return { data: rows, children_of: get_children };
    const kept_children = new Map<Row, Row[]>();
    const kept = filtered_tree(rows, passes, get_children, kept_children);
    return { data: kept, children_of: get_children && ((row: Row) => kept_children.get(row) ?? []) };
  }, [rows, passes, get_children]);

  // TanStack flips a descending column's order, so an empty value is flipped first to stay last.
  const descending = useRef(new Set<string>());
  descending.current = new Set(sorting.filter((key) => key.descending).map((key) => key.key));

  const definitions = useMemo(() => columns.map((column): ColumnDef<Features, Row> => ({
    id: column_id(column),
    accessorFn: sort_values.get(column_id(column)),
    enableSorting: Boolean(sort_values.get(column_id(column))),
    sortFn: (left, right, id) => {
      const [first, second] = [left.getValue<SortValue>(id), right.getValue<SortValue>(id)];
      const order = compare_values(first, second);
      return (is_empty(first) || is_empty(second)) && descending.current.has(id) ? -order : order;
    },
  })), [columns, sort_values]);

  const table = useTable({
    features,
    data,
    columns: definitions,
    getRowId: row_key ? (row) => String(row_key(row)) : undefined,
    getSubRows: children_of ? (row) => children_of(row) ?? [] : undefined,
    state: {
      sorting: sorting.filter((key) => by_id.has(key.key)).map((key) => ({ id: key.key, desc: key.descending })),
      columnOrder: ordered_columns(props.column_order ?? own_order ?? all_ids, all_ids),
      columnVisibility: Object.fromEntries(hidden.map((id) => [id, false])),
      expanded: expanded === true ? true : Object.fromEntries(expanded.map((id) => [id, true])) as ExpandedState,
    },
    getRowCanExpand: (row) => row.subRows.length > 0,
    manualSorting: manual,
  });

  const shown_ids = table.getVisibleLeafColumns().map((column) => column.id).join("\n");
  const shown = useMemo(() => shown_ids.split("\n").filter(Boolean).map((id) => by_id.get(id)!), [shown_ids, by_id]);

  function toggle_row(id: string, is_open: boolean): void {
    const open = expanded === true
      ? table.getCoreRowModel().flatRows.filter((each) => each.subRows.length > 0).map((each) => each.id)
      : expanded;
    const next = is_open ? open.filter((each) => each !== id) : [...open, id];
    if (props.expanded === undefined) set_own_expanded(next);
    props.on_expanded_change?.(next);
  }

  // ── Sorting ──

  function sort_by(id: string, adding: boolean): void {
    if (sorts_itself) {
      const next = sort_after_click(sorting, id, adding);
      set_own_sorting(next);
      return remembered.keep({ sorting: next });
    }
    if (props.on_sorting_change) return props.on_sorting_change(sort_after_click(sorting, id, adding));
    const current = sorting.find((key) => key.key === id);
    props.on_sort?.({ key: id, descending: current ? !current.descending : false });
  }

  // ── Widths ──

  const width_of = (column: TableColumn<Row>): number | undefined => widths[column_id(column)] ?? column.width;

  // A column never sized is measured, so the first drag of its edge starts from where it is.
  const can_resize = props.column_resizing !== false;
  useLayoutEffect(() => {
    if (!can_resize) return;
    const sizes = Object.fromEntries([...header_cells.current].map(([id, cell]) => [id, cell.offsetWidth]));
    set_measured((before) => JSON.stringify(before) === JSON.stringify(sizes) ? before : sizes);
  }, [shown_ids, can_resize]);

  function resize(column: TableColumn<Row>, width: number, done: boolean): void {
    const next = { ...widths, [column_id(column)]: width };
    if (!sizes_itself) return props.on_column_widths_change?.(next, done);
    set_own_widths(next);
    if (done) remembered.keep({ column_widths: next });
  }

  // ── Moving ──

  const can_move = (column: TableColumn<Row>): boolean => !form && (Boolean(props.on_column_order_change) || orders_itself) && column.movable !== false;
  const order = (): string[] => table.store.state.columnOrder;

  function move(id: string, target: string, after: boolean): void {
    if (id === target) return;
    const next = move_column(order(), id, target, after);
    if (!orders_itself) return props.on_column_order_change?.(next);
    set_own_order(next);
    remembered.keep({ column_order: next });
  }

  // A column dropped on the left half of another goes before it, and on the right half after it.
  function drag_over(column: TableColumn<Row>, event: DragEvent<HTMLTableCellElement>): void {
    if (!dragged || !can_move(column)) return;
    event.preventDefault();
    const cell = event.currentTarget.getBoundingClientRect();
    set_drop_target({ id: column_id(column), after: event.clientX > cell.left + cell.width / 2 });
  }

  function drop(event: DragEvent<HTMLTableCellElement>): void {
    event.preventDefault();
    if (dragged && drop_target) move(dragged, drop_target.id, drop_target.after);
    set_dragged(null);
    set_drop_target(null);
  }

  // Alt with an arrow moves the column one place along, past any hidden ones.
  function move_by_key(column: TableColumn<Row>, event: KeyboardEvent<HTMLElement>): void {
    if (!event.altKey || !can_move(column) || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    const ids = shown.map(column_id);
    const index = ids.indexOf(column_id(column));
    const target = ids[index + (event.key === "ArrowLeft" ? -1 : 1)];
    if (target && by_id.get(target)?.movable !== false) move(column_id(column), target, event.key === "ArrowRight");
  }

  // ── Filters ──

  function toggle_filter(id: string, anchor: HTMLElement): void {
    // The click that closed the popover by landing outside it is the same one that reaches its button.
    const just_closed = filter_closed.current.id === id && Date.now() - filter_closed.current.at < 300;
    set_open_filter(open_filter?.id === id || just_closed ? null : { id, anchor });
  }

  function close_filter(): void {
    if (open_filter) filter_closed.current = { id: open_filter.id, at: Date.now() };
    set_open_filter(null);
  }

  // A column's own text filter, unless the app gives it one or it shows no words; a column with ranges picks one of them.
  function own_filter(column: TableColumn<Row>): ((close: () => void) => ReactNode) | undefined {
    const id = column_id(column);
    if (column.filter !== undefined || column.filterable === false) return undefined;
    if (column.ranges) {
      const keep_saved = (next: SavedRange[]) => {
        const all = { ...saved_ranges, [id]: next };
        set_saved_ranges(all);
        remembered.keep({ saved_ranges: all });
      };
      return (close) => (
        <RangeFilter
          label={column.label}
          ranges={column.ranges!}
          saved={saved_ranges[id] ?? []}
          input={column.range_input ?? "number"}
          picked={own_ranges[id]?.label ?? null}
          on_pick={(range) => set_own_ranges((before) => {
            const next = { ...before };
            if (range) next[id] = range;
            else delete next[id];
            return next;
          })}
          on_save={(range) => keep_saved([...(saved_ranges[id] ?? []).filter((each) => each.label !== range.label), range])}
          on_forget={(label) => keep_saved((saved_ranges[id] ?? []).filter((each) => each.label !== label))}
          close={close}
        />
      );
    }
    if (!text_values.get(id)) return undefined;
    return (close) => (
      <SearchBox label={`Filter by ${column.label}`} value={own_filters[id] ?? ""} on_input={(words) => set_own_filters((before) => ({ ...before, [id]: words }))} on_submit={close} auto_focus />
    );
  }

  const filter_of = (column: TableColumn<Row>) => form ? undefined : column.filter ?? own_filter(column);
  const is_filtered = (column: TableColumn<Row>): boolean => column.filter !== undefined ? Boolean(column.filter_active) : Boolean(own_ranges[column_id(column)]) || Boolean(own_filter(column) && own_filters[column_id(column)]?.trim());
  const app_filtered = columns.some((column) => column.filter !== undefined && column.filter_active);
  const own_filtered = columns.some((column) => column.filter === undefined && is_filtered(column));
  const can_clear = (Boolean(props.on_clear_filters) && app_filtered) || own_filtered;

  function clear_filters(): void {
    set_own_filters({});
    set_own_ranges({});
    set_own_search("");
    if (app_filtered) props.on_clear_filters?.();
  }

  // ── Views ──

  function choose_view(next: TableView): void {
    if (props.grid?.view === undefined) {
      set_own_view(next);
      remembered.keep({ view: next });
    }
    props.grid?.on_view_change?.(next);
  }

  // The grid has no headings to click, so Sort picks the column and the direction.
  function set_sorting(next: Sorting[]): void {
    if (sorts_itself) {
      set_own_sorting(next);
      return remembered.keep({ sorting: next });
    }
    if (props.on_sorting_change) return props.on_sorting_change(next);
    if (next[0]) props.on_sort?.(next[0]);
  }

  const sort_choices = columns.filter((column) => is_sortable(column));
  const sort_first = sorting[0];
  const sort_items = [
    ...sort_choices.map((column) => ({ label: column.label, checked: sort_first?.key === column_id(column), radio: true, run: () => set_sorting([{ key: column_id(column), descending: sort_first?.descending ?? false }]) })),
    ...(sort_first ? [false, true].map((descending, index) => ({ label: descending ? "Descending" : "Ascending", checked: sort_first.descending === descending, radio: true, separator_before: index === 0, run: () => set_sorting([{ ...sort_first, descending }, ...sorting.slice(1)]) })) : []),
  ];

  function open_sort_menu(event: MouseEvent<HTMLElement>): void {
    const button = event.currentTarget.getBoundingClientRect();
    set_sort_menu({ x: button.left, y: button.bottom + 4 });
  }

  // ── Grouping ──

  const group_choices = groups || form ? [] : columns.filter((column) => column.groupable !== false && text_values.get(column_id(column)));

  function choose_group(id: string | null, levels: number | null = null): void {
    set_own_group_by(id);
    set_group_levels(levels);
    set_own_folded([]);
    if (!props.on_group_by_change) remembered.keep({ group_by: id, group_levels: levels });
    props.on_group_by_change?.(id);
  }

  // The deepest place a tree column holds, so Group offers each level above it.
  const tree_depths = useMemo(() => new Map(columns.filter((column) => column.tree_paths).map((column) => [column_id(column), Math.max(0, ...data.flatMap((row) => column.tree_paths!(row).map((path) => path.length)))])), [columns, data]);

  function open_group_menu(event: MouseEvent<HTMLElement>): void {
    const button = event.currentTarget.getBoundingClientRect();
    set_group_menu({ x: button.left, y: button.bottom + 4 });
  }

  const group_items = [
    { label: "None", checked: group_by === null, radio: true, run: () => choose_group(null) },
    ...group_choices.flatMap((column) => {
      const id = column_id(column);
      const depth = tree_depths.get(id) ?? 0;
      return [
        { label: column.label, checked: group_by === id && group_levels === null, radio: true, run: () => choose_group(id) },
        ...Array.from({ length: Math.max(0, depth - 1) }, (_, index) => index + 1).map((levels) => ({
          label: `${column.label}: ${levels === 1 ? "top level" : `${levels} levels`}`,
          checked: group_by === id && group_levels === levels,
          radio: true,
          run: () => choose_group(id, levels),
        })),
      ];
    }),
  ];

  // The rows under a heading for each of the grouping column's words, the headings in the column's order and empty words last.
  const own_groups = useMemo((): RowGroup<Row>[] | undefined => {
    const text = group_by === null ? undefined : text_values.get(group_by);
    const tree = group_by === null ? undefined : by_id.get(group_by)?.tree_paths;
    if (!groups && tree) return tree_groups(data, tree, group_levels, sorting.find((key) => key.key === group_by)?.descending ?? false);
    if (groups || group_by === null || !text) return undefined;
    const by_words = new Map<string, Row[]>();
    for (const row of data) {
      const words = text(row);
      const members = by_words.get(words);
      if (members) members.push(row);
      else by_words.set(words, [row]);
    }
    const value = sort_values.get(group_by);
    const down = sorting.find((key) => key.key === group_by)?.descending ?? false;
    return [...by_words]
      .map(([words, members]) => ({ words, members, order: words === "" ? null : value ? value(members[0]!) : words }))
      .sort((first, second) => compare_values(first.order, second.order, down))
      .map(({ words, members }) => ({ key: words, label: <>{words === "" ? "None" : words}<span className="group-count">{members.length}</span></>, rows: members }));
  }, [groups, group_by, group_levels, by_id, text_values, sort_values, data, sorting.map((key) => `${key.key} ${key.descending}`).join("\n")]);

  // ── Hiding ──

  function open_columns_menu(event: MouseEvent<HTMLElement>): void {
    if (!can_hide) return;
    event.preventDefault();
    if (event.type === "contextmenu") return set_columns_menu({ x: event.clientX, y: event.clientY });
    const button = event.currentTarget.getBoundingClientRect();
    set_columns_menu({ x: button.left, y: button.bottom + 4 });
  }

  function change_hidden(next: string[]): void {
    if (!props.on_hidden_columns_change) {
      set_own_hidden(next);
      remembered.keep({ hidden_columns: next });
    }
    props.on_hidden_columns_change?.(next);
  }

  const column_choices = columns.map((column) => {
    const id = column_id(column);
    const visible = !hidden.includes(id);
    // The last column on show stays, so the table never empties.
    const fixed = column.hideable === false || (visible && shown.length === 1);
    return { label: column.label, checked: visible, disabled: fixed, keep_open: true, run: () => change_hidden(visible ? [...hidden, id] : hidden.filter((each) => each !== id)) };
  });
  // In the grid the same menu also names the tiles' values or leaves them bare.
  if (tiled) {
    column_choices.push({ label: "Show labels", checked: labels, disabled: false, keep_open: true, separator_before: true, run: () => {
      set_own_labels(!labels);
      remembered.keep({ labels: !labels });
    } } as (typeof column_choices)[number]);
  }

  // ── Dragging rows ──

  // Rows the user moves among their siblings, while the table shows them in the app's own order.
  const reorders = Boolean(props.on_reorder) && !groups && group_by === null && sorting.length === 0;
  // A row moved by its grip only: one the table reorders, or any dragged row of a form table.
  const grips = reorders || (form && Boolean(props.on_row_drag_start));
  const drops = Boolean(props.on_row_drop) || reorders;
  const dragged_row = useRef<{ row: Row } | null>(null);
  const moved_row = useRef<{ row: Row } | null>(null);

  // Each row's parent, null at the top level, so a row moves only among its siblings.
  const parent_of = useMemo(() => {
    const parents = new Map<Row, Row | null>();
    if (!reorders) return parents;
    const walk = (list: Row[], parent: Row | null): void => {
      for (const row of list) {
        parents.set(row, parent);
        const children = get_children?.(row);
        if (children) walk(children, row);
      }
    };
    walk(rows, null);
    return parents;
  }, [reorders, rows, get_children]);
  const siblings_of = (parent: Row | null): Row[] => parent === null ? rows : get_children?.(parent) ?? [];
  const same_parent = (row: Row, other: Row): boolean => parent_of.has(row) && parent_of.get(row) === parent_of.get(other);

  // A drag started in this table lands anywhere, and any drag lands where the app's rule allows it.
  function row_placement(row: Row, event: DragEvent<HTMLTableRowElement>): DropPlacement | null {
    if (!drops) return null;
    const box = event.currentTarget.getBoundingClientRect();
    const own = reorders && !props.on_row_drop;
    const placement = placement_at(box.height > 0 ? (event.clientY - box.top) / box.height : 0.5, allow_inside_drop && !own);
    const dragging = dragged_row.current;
    const allowed = props.can_drop_on_row ? props.can_drop_on_row(row, placement) : own ? row_dragging && dragging !== null && same_parent(row, dragging.row) : row_dragging;
    return allowed ? placement : null;
  }

  function row_drag_start(row: Row, id: string, event: DragEvent<HTMLTableRowElement>): void {
    // A grip row's drag is its own only once the grip arms it; text dragged out of one of its fields stays the field's.
    if (grips && !event.currentTarget.draggable) return;
    set_row_dragging(true);
    dragged_row.current = { row };
    props.on_row_drag_start?.(row, event);
    // Some browsers start a drag only once it carries data.
    if (event.dataTransfer && event.dataTransfer.types.length === 0) event.dataTransfer.setData("text/plain", id);
  }

  // A row's siblings with the row taken out and put back at the index given, handed to the app.
  function place(moving: Row, index: number): void {
    const parent = parent_of.get(moving) ?? null;
    const rest = siblings_of(parent).filter((row) => row !== moving);
    rest.splice(Math.max(0, Math.min(index, rest.length)), 0, moving);
    props.on_reorder?.(rest, parent);
  }

  // The dragged row put back before or after the sibling it was dropped on.
  function reorder(target: Row, placement: DropPlacement): void {
    const moving = dragged_row.current?.row;
    if (moving === undefined || moving === target || !same_parent(moving, target)) return;
    const others = siblings_of(parent_of.get(moving) ?? null).filter((row) => row !== moving);
    const at = others.indexOf(target);
    place(moving, placement === "after" ? at + 1 : at);
  }

  // Up and Down on a grip move its row one place among its siblings, the grip keeping the focus.
  function grip_key(row: Row, event: KeyboardEvent<HTMLButtonElement>): void {
    if (!reorders || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const siblings = siblings_of(parent_of.get(row) ?? null);
    const index = siblings.indexOf(row) + (event.key === "ArrowUp" ? -1 : 1);
    if (index < 0 || index >= siblings.length) return;
    moved_row.current = { row };
    place(row, index);
  }

  function row_drag_over(row: Row, id: string, event: DragEvent<HTMLTableRowElement>): void {
    const placement = row_placement(row, event);
    if (!placement) {
      if (row_drop?.id === id) set_row_drop(null);
      return;
    }
    event.preventDefault();
    if (row_drop?.id !== id || row_drop.placement !== placement) set_row_drop({ id, placement });
  }

  function row_drag_drop(row: Row, event: DragEvent<HTMLTableRowElement>): void {
    const placement = row_placement(row, event);
    set_row_drop(null);
    if (!placement) return;
    event.preventDefault();
    if (props.on_row_drop) return props.on_row_drop(row, placement, event);
    reorder(row, placement);
  }

  function row_drag_end(): void {
    set_row_dragging(false);
    dragged_row.current = null;
    set_row_drop(null);
    set_group_drop(null);
    props.on_row_drag_end?.();
  }

  // The rows read these through a ref, so a new handler from the app never draws every row again.
  const events = useRef<RowEvents<Row>>(null!);

  // ── Drawing ──

  function header(column: TableColumn<Row>) {
    const id = column_id(column);
    const index = sorting.findIndex((key) => key.key === id);
    const key = sorting[index];
    const sortable = is_sortable(column) && (sorts_itself || Boolean(props.on_sort || props.on_sorting_change));
    const filter = filter_of(column);
    const filtered = is_filtered(column);
    const filling = fill_last && column === shown[shown.length - 1];
    const width = filling ? undefined : width_of(column);
    const movable = can_move(column);
    const class_name = [
      column.class, filtered && "filtered", dragged === id && "dragged", drop_target?.id === id && (drop_target.after ? "drop-after" : "drop-before"),
    ].filter(Boolean).join(" ") || undefined;
    const marker = key && (
      <span className="sort-marker" aria-hidden="true">
        {key.descending ? " ▼" : " ▲"}{sorting.length > 1 && <sup className="sort-rank">{index + 1}</sup>}
      </span>
    );

    return (
      <th
        key={id}
        ref={(cell) => { if (cell) header_cells.current.set(id, cell); else header_cells.current.delete(id); }}
        className={class_name}
        scope="col"
        style={width !== undefined ? { width, minWidth: width, maxWidth: width } : filling && column.min_width !== undefined ? { minWidth: column.min_width } : undefined}
        aria-sort={sortable ? (key ? (key.descending ? "descending" : "ascending") : "none") : undefined}
        draggable={movable || undefined}
        title={movable ? "Drag to move this column" : undefined}
        onPointerDownCapture={(event) => { resizing.current = (event.target as HTMLElement).classList.contains("resize-handle"); }}
        onDragStart={(event) => {
          if (resizing.current) return event.preventDefault();
          event.dataTransfer.setData("text/plain", id);
          set_dragged(id);
        }}
        onDragEnd={() => { set_dragged(null); set_drop_target(null); }}
        onDragOver={(event) => drag_over(column, event)}
        onDragLeave={() => set_drop_target(null)}
        onDrop={drop}
      >
        {sortable ? (
          <button
            type="button"
            className="sort"
            title={props.on_sorting_change || sorts_itself ? "Click to sort by this column, Shift+click to add it to the sort" : undefined}
            onClick={(event) => sort_by(id, event.shiftKey)}
            onKeyDown={(event) => move_by_key(column, event)}
          >
            {heading(column)}{marker}
          </button>
        ) : movable ? (
          <span tabIndex={0} onKeyDown={(event) => move_by_key(column, event)}>{heading(column)}</span>
        ) : heading(column)}
        {filter !== undefined && (
          <button
            type="button"
            className={filtered ? "icon filter-button active" : "icon filter-button"}
            aria-label={`Filter by ${column.label}`}
            aria-expanded={open_filter?.id === id}
            title={filtered ? `Filtered by ${column.label}` : `Filter by ${column.label}`}
            onClick={(event) => toggle_filter(id, event.currentTarget)}
          >
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M2 3h12l-4.5 5.5V13l-3 1.5v-6z" fill="currentColor" /></svg>
          </button>
        )}
        {can_resize && !filling && (
          <ResizeHandle
            side="left"
            size={width ?? measured[id] ?? column.min_width ?? 48}
            min={column.min_width ?? 48}
            max={column.max_width ?? 960}
            default_size={clamp_width(column.width ?? measured[id] ?? 120, column.min_width, column.max_width)}
            on_resize={(size) => resize(column, size, false)}
            on_resize_end={(size) => resize(column, size, true)}
            label={`Resize the ${column.label} column`}
            class_name="column-resize"
          />
        )}
      </th>
    );
  }

  const has_selection = Boolean(props.on_selected_keys_change);
  const selected_set = props.selected_keys ?? EMPTY_SELECTION;
  const total_cols = shown.length + (has_selection ? 1 : 0);

  function body_row(row: TanstackRow<Features, Row>, key: string) {
    const original = row.original;
    const keyed = props.on_row_key_down !== undefined;
    const is_selected = props.row_selected ? props.row_selected(original) : has_selection ? selected_set.has(key) : undefined;
    return (
      <TableRow<Row>
        key={row.id}
        original={original}
        id={row.id}
        row_key={key}
        depth={row.depth}
        open={row.getIsExpanded()}
        child_count={row.subRows.length}
        columns={shown}
        tree={tree}
        selectable={has_selection}
        select_label={has_selection ? `Select ${props.row_label ? props.row_label(original) : key}` : undefined}
        class_name={[props.row_class?.(original), row_drop?.id === row.id && `drop-${row_drop.placement}`].filter(Boolean).join(" ") || undefined}
        title={props.row_title?.(original)}
        style={props.row_style?.(original)}
        selected={is_selected}
        tab_index={keyed ? (props.active_row !== undefined && String(props.active_row) === key ? 0 : -1) : walks ? nav_tab_index(`r:${row.id}`) : undefined}
        nav={walks ? `r:${row.id}` : undefined}
        keyed={keyed}
        draggable={Boolean(props.on_row_drag_start) && !grips}
        grip={grips ? `Move ${props.row_label ? props.row_label(original) : "row"}` : undefined}
        after={props.render_after_row?.(original)}
        events={events}
      />
    );
  }

  const row_line = (row: TanstackRow<Features, Row>): Line<Row> => ({ kind: "row", row, key: row_key ? String(row_key(row.original)) : row.id });
  const collapsed_group_set = useMemo(() => (props.collapsed_groups ? new Set(props.collapsed_groups) : null), [props.collapsed_groups]);

  // Each group's heading and then its rows, which keep the order of the sorted whole, so each group is sorted on its own;
  // a row in several groups shows under each. A folded heading hides its rows and the headings nested under it.
  function grouped_lines(groups: RowGroup<Row>[], folded: Set<string> | null): Line<Row>[] {
    const blocks = new Map<Row, TanstackRow<Features, Row>[]>();
    const order = new Map<Row, number>();
    let current: TanstackRow<Features, Row>[] = [];
    for (const row of table.getRowModel().rows) {
      if (row.depth === 0) {
        current = [];
        blocks.set(row.original, current);
        order.set(row.original, order.size);
      }
      current.push(row);
    }
    const parent_of = new Map(groups.map((group) => [group.key, group.parent]));
    const hidden_by_fold = (group: RowGroup<Row>): boolean => {
      for (let parent = group.parent; parent !== undefined; parent = parent_of.get(parent)) if (folded?.has(parent)) return true;
      return false;
    };
    return groups.flatMap((group) => {
      if (hidden_by_fold(group)) return [];
      const members = group.rows.filter((row) => blocks.has(row)).sort((first, second) => order.get(first)! - order.get(second)!);
      // A group the filter emptied loses its heading, while one that was empty all along keeps it.
      if (members.length === 0 && group.rows.length > 0) return [];
      if (folded?.has(group.key)) return [{ kind: "group" as const, group }];
      return [{ kind: "group" as const, group }, ...members.flatMap((row) => blocks.get(row)!.map(row_line))];
    });
  }

  const shown_groups = groups ?? own_groups;
  // The table folds its own tree headings itself; an app's groups fold as the app says.
  const folds_itself = !groups && Boolean(own_groups?.some((group) => group.depth !== undefined));
  const folded_set = folds_itself ? new Set(own_folded) : collapsed_group_set;
  const lines = shown_groups ? grouped_lines(shown_groups, folded_set) : table.getRowModel().rows.map(row_line);
  const lazy = Boolean(props.lazy) && !props.virtual && !form;
  const scroll_key = lazy && remember_name ? `x-app.table-scroll.${remember_name}` : null;
  const saved_scroll = useMemo(() => read_scroll(scroll_key), [scroll_key]);
  const reveal = use_reveal(lazy_page, saved_scroll ? { initial_count: saved_scroll.count } : {});
  const shown_lines = lazy ? lines.slice(0, reveal.shown_count) : lines;
  const lazy_box = useRef<HTMLSpanElement>(null);
  use_scroll_memory(scroll_key, lazy_box, saved_scroll, reveal.shown_count, lines.length > 0);
  const visible_row_keys = useMemo(() => lines.flatMap((line) => (line.kind === "row" ? [line.key] : [])), [lines]);
  const all_selected = has_selection && visible_row_keys.length > 0 && visible_row_keys.every((key) => selected_set.has(key));
  const some_selected = has_selection && !all_selected && visible_row_keys.some((key) => selected_set.has(key));

  function toggle_select_one(key: string, shift: boolean): void {
    const next = new Set(selected_set);
    if (shift && last_selected.current) {
      const from = visible_row_keys.indexOf(last_selected.current);
      const to = visible_row_keys.indexOf(key);
      if (from !== -1 && to !== -1) {
        const [lo, hi] = from < to ? [from, to] : [to, from];
        for (let index = lo; index <= hi; index++) next.add(visible_row_keys[index]!);
        last_selected.current = key;
        props.on_selected_keys_change!(next);
        return;
      }
    }
    if (next.has(key)) next.delete(key);
    else next.add(key);
    last_selected.current = key;
    props.on_selected_keys_change!(next);
  }

  function toggle_select_all(): void {
    const next = new Set(selected_set);
    if (all_selected) {
      for (const key of visible_row_keys) next.delete(key);
    } else {
      for (const key of visible_row_keys) next.add(key);
    }
    props.on_selected_keys_change!(next);
  }

  events.current = {
    click: (row, key, event) => {
      if (has_selection && (event.ctrlKey || event.metaKey || event.shiftKey || selected_set.size > 0)) {
        toggle_select_one(key, event.shiftKey);
        return;
      }
      props.on_row_click?.(row, event);
    },
    double_click: (row, event) => props.on_row_double_click?.(row, event),
    context_menu: (row, event) => props.on_row_context_menu?.(row, event),
    key_down: (row, event) => props.on_row_key_down?.(row, event, { rows_per_page: rows_per_page() }),
    toggle: toggle_row,
    toggle_select: toggle_select_one,
    drag_start: row_drag_start,
    drag_end: row_drag_end,
    drag_over: (row, id, event) => { if (drops) row_drag_over(row, id, event); },
    drag_leave: (id) => { if (drops && row_drop?.id === id) set_row_drop(null); },
    drop: (row, _id, event) => { if (drops) row_drag_drop(row, event); },
    grip_key,
  };

  // ── Virtual rows ──

  const phone = use_phone();
  const measures = props.virtual !== undefined && props.virtual.row_height === undefined;
  const [measured_height, set_measured_height] = useState(FIRST_ROW_HEIGHT);
  const given_height = props.virtual && (phone ? props.virtual.card_height : props.virtual.row_height);
  const line_height = props.virtual ? given_height ?? (measures ? measured_height : undefined) : undefined;
  const wrap = useRef<HTMLDivElement>(null);

  // How many rows Page Up and Page Down move: the rows that fit in what scrolls the table, less one kept in view.
  function rows_per_page(): number {
    const box = wrap.current;
    const drawn = box?.querySelector("tbody > tr:not(.virtual-spacer, .group-row, .row-extra)")?.getBoundingClientRect().height;
    const height = line_height ?? (drawn || FIRST_ROW_HEIGHT);
    const scroller = box && box.scrollHeight > box.clientHeight ? box : scroller_of(box);
    const view = scroller.clientHeight || window.innerHeight;
    return Math.max(1, Math.floor(view / height) - 1);
  }

  // A row moved by key gets its grip's focus back once it is drawn in its new place.
  useLayoutEffect(() => {
    const moved = moved_row.current;
    if (!moved) return;
    const line = lines.find((each) => each.kind === "row" && each.row.original === moved.row);
    if (!line || line.kind !== "row") return;
    moved_row.current = null;
    const row = [...wrap.current!.querySelectorAll<HTMLElement>("tr[data-row-key]")].find((each) => each.dataset.rowKey === line.key);
    row?.querySelector<HTMLElement>(".row-grip")?.focus();
  });

  // Rows the app gives no height are spaced by a drawn one's, which the density, font and width decide.
  useLayoutEffect(() => {
    if (!measures || given_height !== undefined) return;
    const drawn_row = wrap.current?.querySelector("tbody > tr:not(.virtual-spacer, .group-row, .row-extra)");
    const height = drawn_row?.getBoundingClientRect().height ?? 0;
    if (height > 0 && Math.abs(height - measured_height) > 0.25) set_measured_height(height);
  });
  const head = useRef<HTMLTableSectionElement>(null);
  const [view, set_view] = useState({ top: 0, height: 0 });
  const rows_focused = useRef(false);
  const measure = () => {
    const element = wrap.current;
    if (element) set_view({ top: element.scrollTop, height: element.clientHeight });
  };

  useEffect(() => {
    if (line_height === undefined || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(wrap.current!);
    return () => observer.disconnect();
  }, [line_height === undefined]);

  const head_height = head.current?.offsetHeight ?? 0;
  const viewport = view.height || window.innerHeight;
  const windowed = line_height === undefined ? undefined : virtual_window(lines.length, line_height, view.top - head_height, Math.max(line_height, viewport - head_height), props.virtual!.overscan);
  const active_index = props.active_row === undefined ? -1 : lines.findIndex((line) => line.kind === "row" && line.key === String(props.active_row));

  // A row that moves the active row by key hands focus on to it once it is drawn.
  const focus_pending = useRef(false);
  useLayoutEffect(() => { focus_pending.current = line_height !== undefined && rows_focused.current; }, [props.active_row]);

  // The active row scrolls into view as the keys move it.
  useLayoutEffect(() => {
    if (line_height === undefined || active_index < 0) return;
    const element = wrap.current!;
    const row_top = head_height + active_index * line_height;
    const top = view.top;
    const next = row_top < top + head_height ? row_top - head_height : row_top + line_height > top + viewport ? row_top + line_height - viewport : top;
    if (next !== top) {
      element.scrollTop = next;
      set_view({ top: next, height: view.height });
    }
  }, [props.active_row, active_index, line_height]);

  useLayoutEffect(() => {
    if (!focus_pending.current || props.active_row === undefined) return;
    const active = String(props.active_row);
    const row = [...wrap.current!.querySelectorAll<HTMLElement>("tr[data-row-key]")].find((each) => each.dataset.rowKey === active);
    if (!row) return;
    focus_pending.current = false;
    const focused = document.activeElement;
    if (focused !== row && (focused === null || focused === document.body || wrap.current!.contains(focused))) row.focus({ preventScroll: true });
  });

  function spacer(height: number, key: string) {
    if (height <= 0) return null;
    return <tr key={key} className="virtual-spacer" aria-hidden="true" style={{ height }}><td colSpan={total_cols} style={{ padding: 0, border: "none" }} /></tr>;
  }

  function toggle_group(key: string): void {
    if (folds_itself) return set_own_folded((current) => (current.includes(key) ? current.filter((each) => each !== key) : [...current, key]));
    const current = props.collapsed_groups ?? [];
    const next = current.includes(key) ? current.filter((each) => each !== key) : [...current, key];
    props.on_collapsed_groups_change?.(next);
  }

  function draw_line(line: Line<Row>) {
    if (line.kind === "row") return body_row(line.row, line.key);
    const group = line.group;
    const is_collapsed = Boolean(folded_set?.has(group.key));
    const can_drop_here = Boolean(props.on_group_drop) && (props.can_drop_on_group ? props.can_drop_on_group(group) : row_dragging);
    const class_name = ["group-row", group.class_name, group_drop === group.key && "drop-inside"].filter(Boolean).join(" ");
    return (
      <tr
        key={`group ${group.key}`}
        className={class_name}
        data-nav={walks ? `g:${group.key}` : undefined}
        tabIndex={walks ? nav_tab_index(`g:${group.key}`) : undefined}
        onDragOver={
          props.on_group_drop
            ? (event) => {
                if (!can_drop_here) {
                  if (group_drop === group.key) set_group_drop(null);
                  return;
                }
                event.preventDefault();
                if (group_drop !== group.key) set_group_drop(group.key);
              }
            : undefined
        }
        onDragLeave={props.on_group_drop ? () => { if (group_drop === group.key) set_group_drop(null); } : undefined}
        onDrop={
          props.on_group_drop
            ? (event) => {
                set_group_drop(null);
                if (!can_drop_here) return;
                event.preventDefault();
                props.on_group_drop!(group, event);
              }
            : undefined
        }
      >
        <th scope="colgroup" colSpan={total_cols} style={group.depth ? { paddingInlineStart: `calc(var(--space-4) + ${group.depth} * 1.5em)` } : undefined}>
          {(props.on_collapsed_groups_change || folds_itself) && (
            <button
              type="button"
              className="icon tree-toggle"
              aria-expanded={!is_collapsed}
              aria-label={is_collapsed ? "Expand" : "Collapse"}
              onClick={() => toggle_group(group.key)}
            >
              <FoldIcon open={!is_collapsed} />
            </button>
          )}
          {group.label}
        </th>
      </tr>
    );
  }

  const drawn = windowed ? lines.slice(windowed.start, windowed.end) : shown_lines;

  // ── The table's own keyboard walk ──
  // A tree or folding groups the app does not drive by keyboard: Up and Down move between rows and headings, Home and
  // End to the ends, Right opens a row or heading (or steps into it when open), Left folds it (or steps out to its
  // parent), and Enter folds or opens a heading.
  const walks = !form && props.on_row_key_down === undefined && (Boolean(props.get_children) || Boolean(props.on_collapsed_groups_change) || folds_itself);
  const first_line = drawn[0];
  const first_nav_key = first_line ? (first_line.kind === "row" ? `r:${first_line.row.id}` : `g:${first_line.group.key}`) : null;
  const nav_tab_index = (nav: string) => (nav === (own_nav ?? first_nav_key) ? 0 : -1);

  function walk_key(event: KeyboardEvent<HTMLTableSectionElement>): void {
    const here = event.target as HTMLElement;
    const nav = here.dataset?.nav;
    if (!nav || here.tagName !== "TR") return;
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>(":scope > tr[data-nav]")];
    const index = all.indexOf(here);
    const go = (target: HTMLElement | undefined) => {
      if (!target) return;
      set_own_nav(target.dataset.nav!);
      target.focus();
    };
    const by_nav = (key: string) => all.find((each) => each.dataset.nav === key);
    const is_row = nav.startsWith("r:");
    const id = nav.slice(2);
    const row = is_row ? table.getRowModel().rowsById[id] : undefined;
    const group = is_row ? undefined : shown_groups?.find((each) => each.key === id);
    const open = row ? row.getIsExpanded() : group ? !folded_set?.has(group.key) : false;
    const can_open = row ? row.getCanExpand() : Boolean(group);
    const handled = () => event.preventDefault();
    switch (event.key) {
      case "ArrowDown": handled(); return go(all[index + 1]);
      case "ArrowUp": handled(); return go(all[index - 1]);
      case "Home": handled(); return go(all[0]);
      case "End": handled(); return go(all.at(-1));
      case "ArrowRight":
        handled();
        if (!can_open) return;
        if (!open) return row ? toggle_row(row.id, false) : toggle_group(group!.key);
        return go(all[index + 1]);
      case "ArrowLeft": {
        handled();
        if (can_open && open) return row ? toggle_row(row.id, true) : toggle_group(group!.key);
        const parent = row?.getParentRow();
        if (parent) return go(by_nav(`r:${parent.id}`));
        if (group?.parent !== undefined) return go(by_nav(`g:${group.parent}`));
        if (row && shown_groups) for (let at = index - 1; at >= 0; at--) if (all[at]!.dataset.nav!.startsWith("g:")) return go(all[at]);
        return;
      }
      case "Enter":
        if (group) { handled(); toggle_group(group.key); }
        return;
    }
  }
  const fills_by_fixed = fill_last && shown.slice(0, -1).every((column) => width_of(column) !== undefined);

  const filtered_column = open_filter ? by_id.get(open_filter.id) : undefined;
  const filter_body = filtered_column && filter_of(filtered_column);
  const own_tools = props.toolbar !== false;
  const group_label = group_choices.find((column) => column_id(column) === group_by)?.label;
  const search_label = typeof props.search === "string" ? props.search : `Search ${(caption ?? "rows").toLocaleLowerCase()}`;
  const grid = form ? undefined : props.grid;
  const bar = own_tools && (props.search || props.tools || props.view_tools || grid || can_clear || group_choices.length > 0 || can_hide || adds);
  const sort_label = sort_first && by_id.get(sort_first.key)?.label;

  // The control row and its table make one block, so the row sits as far above the table as the page's title above it.
  const control_row = bar ? (
        <div className="table-bar" role="toolbar" aria-label={caption ? `${caption} tools` : "Table tools"}>
          {adds && <button type="button" className="accent solid" onClick={() => props.on_add?.()}>{add_label}</button>}
          {props.search && !form && <SearchBox label={search_label} value={own_search} on_input={set_own_search} />}
          {props.tools}
          {can_clear && <button type="button" onClick={clear_filters}>Clear filters</button>}
          <div className="table-bar-end">
            {grid && <Segmented label={`Show ${(caption ?? "rows").toLocaleLowerCase()} as`} choices={grid.cards ? view_choices : view_choices.filter((choice) => choice.value !== "cards")} value={shown_view} on_change={choose_view} />}
            {props.view_tools}
            {tiled && sort_choices.length > 0 && (
              <button type="button" aria-haspopup="menu" title="Put the tiles in order by a column" onClick={open_sort_menu}>
                {sort_label ? `Sort: ${sort_label}` : "Sort"}
              </button>
            )}
            {group_choices.length > 0 && (
              <button type="button" className={group_by === null ? undefined : "active"} aria-haspopup="menu" title="Show the rows under headings by a column" onClick={open_group_menu}>
                {group_label ? `Group: ${group_label}` : "Group"}
              </button>
            )}
            {can_hide && <button type="button" aria-haspopup="menu" title="Show or hide columns" onClick={open_columns_menu}>Columns</button>}
          </div>
        </div>
  ) : null;
  const table_wrap = (
      <div
        ref={wrap}
        className={cx("table-wrap", props.virtual && "virtual", props.single_line && "single-line", form && "form-table", props.wrap_class)}
        // Positioned, so its hidden caption scrolls with it: hung off the body it makes a window that keeps still scroll.
        style={{ position: "relative", ...(props.virtual ? { overflowY: "auto" } : {}) }}
        onScroll={line_height === undefined ? undefined : measure}
      >
        <table className={fill_last ? "responsive fill-last-column" : "responsive"} style={fills_by_fixed ? { tableLayout: "fixed" } : undefined}>
          {caption && <caption className="visually-hidden">{caption}</caption>}
          <thead ref={head} onContextMenu={can_hide ? open_columns_menu : undefined}>
            <tr>
              {has_selection && (
                <th className="select-col" scope="col" style={{ width: 32, minWidth: 32, maxWidth: 32 }}>
                  <input
                    type="checkbox"
                    checked={all_selected}
                    ref={(el) => { if (el) el.indeterminate = some_selected; }}
                    onChange={toggle_select_all}
                    aria-label="Select all"
                  />
                </th>
              )}
              {shown.map(header)}
            </tr>
          </thead>
          <tbody
            onKeyDown={walks ? walk_key : undefined}
            onFocus={() => { rows_focused.current = true; }}
            onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) rows_focused.current = false; }}
          >
            {windowed && spacer(windowed.offset_px, "spacer before")}
            {drawn.map(draw_line)}
            {windowed && spacer(windowed.total_px - windowed.end * line_height!, "spacer after")}
          </tbody>
        </table>
      </div>
  );

  // Each row as a tile: the first shown column's cell is its title and the others' its lines, under the group headings.
  function tile(row: Row, key: string, index: number): ReactNode {
    const picture_col = grid?.image ? undefined : shown.find((column) => column.picture);
    const [first, ...rest] = shown.filter((column) => column_id(column) !== "actions" && column !== picture_col);
    const actions_cell = shown.find((column) => column_id(column) === "actions");
    const filled = (column: TableColumn<Row>) => column.tile !== false && (column.text ? column.text(row) !== "" : true);
    const facts = rest.filter(filled).map((column, index) => (
      <span key={column_id(column)}>
        {index > 0 && <span className="media-dot" aria-hidden="true">{"\u00a0·  "}</span>}
        <span className="media-fact">
          {labels && <span className="media-fact-label">{column.label} </span>}
          {column.cell(row)}
        </span>
      </span>
    ));
    const media = (
      <MediaTile
        key={key}
        title={grid?.lead && shown_view === "grid" ? <><span className="media-title-lead">{grid.lead(row, index)}</span>{first ? first.cell(row) : key}</> : first ? first.cell(row) : key}
        href={grid?.href?.(row) ?? "#"}
        on_open={grid?.on_open ? () => grid.on_open!(row) : undefined}
        image={grid?.image ? grid.image(row) : picture_col?.picture!(row)}
        lines={[...(facts.length ? [<span className="media-facts">{facts}</span>] : []), grid?.below?.(row)]}
        corner={grid?.corner?.(row)}
        dimmed={grid?.dimmed?.(row) ?? false}
        {...(grid?.lead && shown_view === "cards" ? { lead: grid.lead(row, index) } : {})}
        actions={grid?.actions ? grid.actions(row) : actions_cell?.cell(row)}
      />
    );
    if (!reorders) return media;
    // A tile the table reorders: dragged onto another, or moved a place with Alt and an arrow key.
    const drop_here = tile_drop?.key === key ? tile_drop.placement : null;
    const placement_of = (event: DragEvent<HTMLDivElement>): DropPlacement => {
      const box = event.currentTarget.getBoundingClientRect();
      const along = shown_view === "cards" ? (box.height > 0 ? (event.clientY - box.top) / box.height : 0.5) : (box.width > 0 ? (event.clientX - box.left) / box.width : 0.5);
      return along < 0.5 ? "before" : "after";
    };
    const end = () => {
      set_row_dragging(false);
      dragged_row.current = null;
      set_tile_drop(null);
    };
    return (
      <div
        key={key}
        className={cx("tile-slot", drop_here && `drop-${drop_here}`)}
        data-row-key={key}
        draggable
        onDragStart={(event) => {
          set_row_dragging(true);
          dragged_row.current = { row };
          if (event.dataTransfer && event.dataTransfer.types.length === 0) event.dataTransfer.setData("text/plain", key);
        }}
        onDragEnd={end}
        onDragOver={(event) => {
          const moving = dragged_row.current?.row;
          if (moving === undefined || moving === row || !same_parent(moving, row)) return;
          event.preventDefault();
          const placement = placement_of(event);
          if (drop_here !== placement) set_tile_drop({ key, placement });
        }}
        onDragLeave={() => { if (tile_drop?.key === key) set_tile_drop(null); }}
        onDrop={(event) => {
          event.preventDefault();
          reorder(row, placement_of(event));
          end();
        }}
        onKeyDown={(event) => {
          if (!event.altKey) return;
          const step = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : 0;
          if (step === 0) return;
          event.preventDefault();
          const siblings = siblings_of(parent_of.get(row) ?? null);
          const at = siblings.indexOf(row) + step;
          if (at >= 0 && at < siblings.length) place(row, at);
        }}
      >
        {media}
      </div>
    );
  }

  // One card per top-level group; a tree's deeper levels are folding headings inside their top-level card, so tiles keep
  // their width at every depth.
  function grid_sections(): ReactNode {
    interface Part { group?: RowGroup<Row>; tiles: ReactNode[] }
    const cards: { group?: RowGroup<Row>; parts: Part[] }[] = [];
    let shown_tiles = 0;
    for (const line of shown_lines) {
      if (line.kind === "group") {
        if (line.group.depth && cards.length > 0) cards.at(-1)!.parts.push({ group: line.group, tiles: [] });
        else cards.push({ group: line.group, parts: [{ tiles: [] }] });
      } else if (line.row.depth === 0) {
        if (cards.length === 0) cards.push({ parts: [{ tiles: [] }] });
        cards.at(-1)!.parts.at(-1)!.tiles.push(tile(line.row.original, line.key, shown_tiles++));
      }
    }
    const folds = Boolean(props.on_collapsed_groups_change) || folds_itself;
    const fold_of = (group: RowGroup<Row>) => (folds ? { open: !folded_set?.has(group.key), on_toggle: () => toggle_group(group.key) } : undefined);
    const tiles_of = (part: Part, label: string | undefined) => (part.tiles.length > 0 ? <MediaGrid label={label} rows={shown_view === "cards"} size={grid?.size}>{part.tiles}</MediaGrid> : null);
    const sub_heading = (group: RowGroup<Row>) => {
      const fold = fold_of(group);
      return (
        <div className="panel-head" style={{ borderTop: "var(--border-width) solid var(--border-default)", paddingTop: "var(--space-4)", paddingInlineStart: `${(group.depth! - 1) * 1.5}em`, justifyContent: "flex-start" }}>
          {fold && <button type="button" className="tree-toggle" aria-expanded={fold.open} aria-label={fold.open ? "Fold" : "Open"} onClick={fold.on_toggle}><FoldIcon open={fold.open} /></button>}
          <h4>{group.label}</h4>
        </div>
      );
    };
    return cards.map((card, index) => card.group
      ? (
        <Section key={card.group.key} level={3} title={card.group.label} fold={fold_of(card.group)}>
          {card.parts.map((part, at) => (
            <Fragment key={part.group?.key ?? at}>
              {part.group && sub_heading(part.group)}
              {tiles_of(part, typeof card.group!.label === "string" ? card.group!.label : undefined)}
            </Fragment>
          ))}
        </Section>
      )
      : <MediaGrid key={index} label={caption} rows={shown_view === "cards"} size={grid?.size}>{card.parts[0]!.tiles}</MediaGrid>);
  }

  const more = shown_lines.length < lines.length ? <div ref={reveal.more_ref} className="table-more" aria-hidden="true" /> : null;
  const lazy_end = lazy ? <>{more}<span ref={lazy_box} hidden /></> : null;
  const body = tiled ? <div className={cx("stack", props.wrap_class)}>{grid_sections()}{lazy_end}</div> : lazy_end ? <>{table_wrap}{lazy_end}</> : table_wrap;

  return (
    <>
      {control_row ? <div className="table-block">{control_row}{body}</div> : body}
      {open_filter && filtered_column && filter_body !== undefined && (
        <Popover anchor={open_filter.anchor} label={`Filter by ${filtered_column.label}`} on_close={close_filter}>
          {typeof filter_body === "function" ? filter_body(close_filter) : filter_body}
        </Popover>
      )}
      {group_menu && <ContextMenu x={group_menu.x} y={group_menu.y} label="Group by" items={group_items} on_close={() => set_group_menu(null)} />}
      {columns_menu && <ContextMenu x={columns_menu.x} y={columns_menu.y} label="Columns" items={column_choices} on_close={() => set_columns_menu(null)} />}
      {sort_menu && <ContextMenu x={sort_menu.x} y={sort_menu.y} label="Sort by" items={sort_items} on_close={() => set_sort_menu(null)} />}
    </>
  );
}

// The headings of a tree column's grouping: one per place, nested under its parent and counting every row below it,
// down to levels when given; rows with no place go under None at the end.
function tree_groups<Row>(rows: Row[], paths_of: (row: Row) => string[][], levels: number | null, descending: boolean): RowGroup<Row>[] {
  interface Node { path: string[]; own: Row[]; all: Set<Row>; children: Map<string, Node> }
  const node = (path: string[]): Node => ({ path, own: [], all: new Set(), children: new Map() });
  const root = node([]);
  const none: Row[] = [];
  for (const row of rows) {
    const paths = paths_of(row).map((path) => (levels === null ? path : path.slice(0, levels))).filter((path) => path.length > 0);
    if (paths.length === 0) none.push(row);
    for (const path of paths) {
      let at = root;
      for (const name of path) {
        let next = at.children.get(name);
        if (!next) at.children.set(name, (next = node([...at.path, name])));
        next.all.add(row);
        at = next;
      }
      if (!at.own.includes(row)) at.own.push(row);
    }
  }
  const key_of = (path: string[]) => path.join("\u0000");
  const out: RowGroup<Row>[] = [];
  const walk = (at: Node, depth: number) => {
    const children = [...at.children.values()].sort((first, second) => compare_values(first.path.at(-1)!, second.path.at(-1)!, descending));
    for (const child of children) {
      out.push({
        key: key_of(child.path),
        label: <>{child.path.at(-1)}<span className="group-count">{child.all.size}</span></>,
        rows: child.own,
        depth,
        ...(depth > 0 ? { parent: key_of(at.path) } : {}),
      });
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  if (none.length > 0) out.push({ key: "\u0000none", label: <>None<span className="group-count">{none.length}</span></>, rows: none, depth: 0 });
  return out;
}

const view_choices: { value: TableView; label: string }[] = [
  { value: "table", label: "Table" },
  { value: "grid", label: "Grid" },
  { value: "cards", label: "Cards" },
];

// ── Persisted table layout ───────────────────────────────────────────────────

// The layout a table keeps itself between visits, under its remember name in the browser's storage.
export interface RememberedLayout {
  sorting?: Sorting[];
  column_order?: string[];
  column_widths?: Record<string, number>;
  hidden_columns?: string[];
  group_by?: string | null;
  view?: TableView;
  labels?: boolean;
  group_levels?: number | null;
  // Custom ranges the user named in a column's filter, by column.
  saved_ranges?: Record<string, SavedRange[]>;
}

const is_strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((each) => typeof each === "string");

export function is_remembered_layout(value: unknown): value is RememberedLayout {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const layout = value as Record<string, unknown>;
  const sorting_ok = layout.sorting === undefined || (Array.isArray(layout.sorting) && layout.sorting.every((key) => typeof key === "object" && key !== null && typeof (key as Sorting).key === "string" && typeof (key as Sorting).descending === "boolean"));
  const widths_ok = layout.column_widths === undefined || (typeof layout.column_widths === "object" && layout.column_widths !== null && Object.values(layout.column_widths).every((width) => typeof width === "number" && Number.isFinite(width)));
  return sorting_ok && widths_ok
    && (layout.column_order === undefined || is_strings(layout.column_order))
    && (layout.hidden_columns === undefined || is_strings(layout.hidden_columns))
    && (layout.group_by === undefined || layout.group_by === null || typeof layout.group_by === "string")
    && (layout.view === undefined || layout.view === "table" || layout.view === "grid" || layout.view === "cards")
    && (layout.labels === undefined || typeof layout.labels === "boolean")
    && (layout.group_levels === undefined || layout.group_levels === null || typeof layout.group_levels === "number")
    && (layout.saved_ranges === undefined || (typeof layout.saved_ranges === "object" && layout.saved_ranges !== null && Object.values(layout.saved_ranges).every((list) => Array.isArray(list) && list.every((range) => typeof range === "object" && range !== null && typeof (range as SavedRange).label === "string"))));
}

// What was kept under the name when the table first drew, and a keep that adds a change to it; nothing is kept without a name.
function use_remembered_layout(name: string | null): { saved: RememberedLayout; keep: (change: RememberedLayout) => void } {
  const key = name === null ? null : `x-app.table.${name}`;
  const [saved] = useState<RememberedLayout>(() => key === null ? {} : read_pref<RememberedLayout>(browser_storage(), key, {}, is_remembered_layout));
  const latest = useRef(saved);
  return {
    saved,
    keep: (change) => {
      if (key === null) return;
      latest.current = { ...latest.current, ...change };
      write_pref(browser_storage(), key, latest.current);
    },
  };
}

export interface TableLayoutValue {
  sorting?: Sorting[];
  column_order?: string[];
  column_widths?: Record<string, number>;
  hidden_columns?: string[];
  // The column the rows are grouped by, null for none, and the keys of the groups folded shut.
  group_by?: string | null;
  collapsed_groups?: string[];
}

export interface UseTableLayoutOptions {
  all_columns: readonly string[];
  default_visible?: readonly string[];
  pinned_start?: readonly string[];
  pinned_end?: readonly string[];
  value: TableLayoutValue;
  on_change: (next: TableLayoutValue) => void;
}

export interface TableLayoutProps {
  sorting: Sorting[];
  on_sorting_change: (next: Sorting[]) => void;
  column_order: string[];
  on_column_order_change: (next: string[]) => void;
  column_widths: Record<string, number>;
  on_column_widths_change: (next: Record<string, number>, done: boolean) => void;
  hidden_columns: string[];
  on_hidden_columns_change: (next: string[]) => void;
  group_by: string | null;
  on_group_by_change: (next: string | null) => void;
  collapsed_groups: string[];
  on_collapsed_groups_change: (next: string[]) => void;
}

// Keeps DataTable's sorting, column order around pinned columns, widths saved on release, hidden columns and grouping in one value.
export function use_table_layout({
  all_columns,
  default_visible,
  pinned_start = [],
  pinned_end = [],
  value,
  on_change,
}: UseTableLayoutOptions): TableLayoutProps {
  const [widths, set_widths] = useState<Record<string, number>>(value.column_widths ?? {});

  useEffect(() => {
    set_widths(value.column_widths ?? {});
  }, [value.column_widths]);

  const pinned = useMemo(() => new Set([...pinned_start, ...pinned_end]), [pinned_start, pinned_end]);
  const movable_ids = useMemo(() => all_columns.filter((id) => !pinned.has(id)), [all_columns, pinned]);
  const saved_order = (value.column_order ?? []).filter((id) => movable_ids.includes(id));
  const column_order = [...pinned_start, ...ordered_columns(saved_order, movable_ids), ...pinned_end];

  const hidden_columns = value.hidden_columns
    ? value.hidden_columns.filter((id) => !pinned.has(id) && all_columns.includes(id))
    : default_visible
      ? all_columns.filter((id) => !pinned.has(id) && !default_visible.includes(id))
      : [];

  return {
    sorting: value.sorting ?? [],
    on_sorting_change: (next) => on_change({ ...value, sorting: next }),
    column_order,
    on_column_order_change: (next) => on_change({ ...value, column_order: next.filter((id) => !pinned.has(id)) }),
    column_widths: widths,
    on_column_widths_change: (next, done) => {
      set_widths(next);
      if (done) on_change({ ...value, column_widths: next });
    },
    hidden_columns,
    on_hidden_columns_change: (next) => on_change({ ...value, hidden_columns: next.filter((id) => !pinned.has(id)) }),
    group_by: value.group_by ?? null,
    // A new grouping starts with every group open, since the folded keys belong to the old one.
    on_group_by_change: (next) => on_change({ ...value, group_by: next, collapsed_groups: [] }),
    collapsed_groups: value.collapsed_groups ?? [],
    on_collapsed_groups_change: (next) => on_change({ ...value, collapsed_groups: next }),
  };
}

// ── Pages ────────────────────────────────────────────────────────────────────

// Newer and older buttons around the page number, or nothing when everything fits on one page.
export function Pager({ page, has_more, go }: { page: number; has_more: boolean; go: (page: number) => void }) {
  if (page === 1 && !has_more) return null;
  return (
    <nav className="pager" aria-label="Pages">
      <button disabled={page <= 1} onClick={() => go(page - 1)}>← Newer</button>
      <span className="muted">Page {page}</span>
      <button disabled={!has_more} onClick={() => go(page + 1)}>Older →</button>
    </nav>
  );
}

// ── Lazy drawing and the scroll kept for the tab ─────────────────────────────

// How many lines a lazy table draws at a time, about two screenfuls of rows.
const lazy_page = 60;

interface SavedScroll { top: number; count: number }

function read_scroll(key: string | null): SavedScroll | null {
  if (!key || typeof sessionStorage === "undefined") return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as SavedScroll | null;
    return saved && typeof saved.top === "number" && typeof saved.count === "number" ? saved : null;
  } catch {
    return null;
  }
}

// The nearest box that scrolls the table, or the page.
function scroller_of(element: HTMLElement | null): HTMLElement {
  for (let at = element?.parentElement ?? null; at; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && at.scrollHeight > at.clientHeight) return at;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

// Keeps where the reader was in the tab's session, with how many lines were drawn, and goes back there once the rows
// have come.
function use_scroll_memory(key: string | null, box: RefObject<HTMLElement | null>, saved: SavedScroll | null, count: number, has_rows: boolean): void {
  const restored = useRef(false);
  const count_now = useRef(count);
  count_now.current = count;
  useLayoutEffect(() => {
    if (!key || restored.current || !has_rows) return;
    restored.current = true;
    if (saved) scroller_of(box.current).scrollTop = saved.top;
  }, [key, has_rows]);
  useEffect(() => {
    if (!key) return;
    const scroller = scroller_of(box.current);
    const target: HTMLElement | Window = scroller === document.scrollingElement ? window : scroller;
    let frame = 0;
    const save = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        try {
          sessionStorage.setItem(key, JSON.stringify({ top: scroller.scrollTop, count: count_now.current }));
        } catch {
          // A tab that cannot store keeps no place.
        }
      });
    };
    target.addEventListener("scroll", save, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener("scroll", save);
    };
  }, [key]);
}

// ── Picture columns ──────────────────────────────────────────────────────────

export interface PictureColumnOptions<Row> {
  label: string;
  id?: string;
  // The row's picture: null when it has none, undefined while it is still being found.
  src: (row: Row) => string | null | undefined;
  // A square avatar (the name's first letter when there is no picture), or a wide thumbnail. Pictures are never circles.
  shape?: "avatar" | "thumbnail";
  // The name an avatar takes its letter from.
  name?: (row: Row) => string;
}

// A small picture in each row: a square avatar such as a channel's, or a thumbnail such as a video's. The grid takes it
// as each tile's picture unless the grid names its own.
export function picture_column<Row>({ label, id, src, shape = "thumbnail", name }: PictureColumnOptions<Row>): TableColumn<Row> {
  return {
    label,
    id: id ?? "picture",
    header: <span className="visually-hidden">{label}</span>,
    class: "picture-col",
    width: shape === "avatar" ? 40 : 64,
    min_width: 32,
    card_label: false,
    picture: src,
    cell: (row) => (shape === "avatar" ? <Avatar src={src(row)} name={name?.(row) ?? ""} size="small" /> : <Cover src={src(row)} aspect="16 / 9" size="small" />),
  };
}

// ── Range filter ─────────────────────────────────────────────────────────────

interface RangeFilterProps {
  label: string;
  ranges: TableRange[];
  saved: SavedRange[];
  input: "number" | "date";
  picked: string | null;
  on_pick: (range: TableRange | null) => void;
  on_save: (range: SavedRange) => void;
  on_forget: (label: string) => void;
  close: () => void;
}

const seconds_of = (date: string) => (date ? Math.floor(Date.parse(`${date}T00:00:00`) / 1000) : undefined);

// A column's ranges as a list picked one at a time, Any first, the user's kept ranges after the column's own, and
// Custom… last, which asks for exact bounds and may keep them under a name.
function RangeFilter({ label, ranges, saved, input, picked, on_pick, on_save, on_forget, close }: RangeFilterProps) {
  const [custom, set_custom] = useState(false);
  const [from, set_from] = useState("");
  const [to, set_to] = useState("");
  const [name, set_name] = useState("");
  if (!custom) {
    const item = (range: TableRange | null, separator_before = false) => ({ label: range?.label ?? "Any", radio: true, checked: (range?.label ?? null) === picked, separator_before, run: () => on_pick(range) });
    return (
      <div role="menu" aria-label={`Filter by ${label}`}>
        <MenuList
          items={[item(null), ...ranges.map((range) => item(range)), ...saved.map((range, index) => item(range, index === 0)), { label: "Custom…", separator_before: true, keep_open: true, run: () => set_custom(true) }]}
          on_close={close}
        />
      </div>
    );
  }
  const read = (text: string) => (text === "" ? undefined : input === "date" ? seconds_of(text) : Number(text));
  function apply(event: { preventDefault(): void }): void {
    event.preventDefault();
    const range: SavedRange = { label: name.trim() || `${from || "…"} – ${to || "…"}`, from: read(from), to: read(to) };
    if (name.trim()) on_save(range);
    on_pick(range);
    close();
  }
  return (
    <form className="stack tight range-filter" style={{ width: "18rem" }} onSubmit={apply}>
      <div className="inline-row">
        <input aria-label="From" className="input-sm" type={input} value={from} onChange={(event) => set_from(event.target.value)} placeholder="From" autoFocus />
        <span>to</span>
        <input aria-label="To" className="input-sm" type={input} value={to} onChange={(event) => set_to(event.target.value)} placeholder="To" />
      </div>
      <input aria-label="Name to keep it under" value={name} onChange={(event) => set_name(event.target.value)} placeholder="Keep as… (optional)" />
      {saved.length > 0 && (
        <ul className="plain-list range-filter-saved">
          {saved.map((range) => (
            <li key={range.label} className="spread-row">
              <span>{range.label}</span>
              <button type="button" className="icon" aria-label={`Forget ${range.label}`} onClick={() => on_forget(range.label)}><Icon icon={CloseIcon} /></button>
            </li>
          ))}
        </ul>
      )}
      <div className="spread-row"><span /><button type="submit" className="primary">Apply</button></div>
    </form>
  );
}
