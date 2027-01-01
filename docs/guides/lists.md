---
title: Lists, tables, trees and boards
description: Tables, trees, boards and card grids, with selection, long lists, dragging, groups, filters and search.
sidebar:
  order: 11
---

# Lists, tables, trees and boards

Most of an X-app's pages show many items. X-App draws them four ways: a table (`DataTable`), a tree (`Tree`), a board
of columns (`Board`) and a grid of cards the reader arranges (`CardGrid`). The app gives the rows and says what each
column shows; sorting, search, grouping, keyboard walking, dragging and phone layouts come with the widget. Filters are
one JSON tree that runs the same way in SQL and in memory. How tables look and behave is set in
[UI design](../ui-design.md#tables).

## A table

```ts
import { DataTable, type TableColumn } from "@x-tech-laboratories/x-app/web/react/table";
import { attempt } from "@x-tech-laboratories/x-app/web/react/toasts";

// Made once, so the columns stay the same array between draws.
const note_columns: TableColumn<Note>[] = [{ label: "Title", cell: (note) => note.title }];

<DataTable
  caption="Notes"
  columns={note_columns}
  rows={notes}
  row_key={(note) => note.id}
  row_label={(note) => note.title}
  search
  on_add={start_new_note}
  add_label="Add note"
  on_remove={(note) => attempt(calls().remove_note(note.id))}
/>;
```

With that, the table:

- sorts by a click on a heading, and by several columns with Shift+click;
- searches every column's text from the search box (`search`);
- groups rows by a column's values from its Group button, and hides, moves and resizes columns;
- remembers the user's sorting, column order, widths, hidden columns and grouping under its `caption` (or `remember`);
- puts columns whose cells read as quantities on the right;
- draws one Actions column with the red bin from `on_remove`, after the app's own `row_actions`;
- shows each row as a card on a phone.

For records that open a form, the forms guide's `SpecRecords` and `SpecTable` build this table from a form spec; see
[forms](./forms.md).

## A table's choices

- Columns: `sort`, `text` and `searchable` say what a column sorts, groups and searches by; `ranges` offers a filter of
  ranges such as "This week"; `tree_paths` nests group headings by level; `picture_column` adds a small picture.
- Rows: `groups` for rows under the app's own headings; `get_children` for nested rows; `row_passes` for the app's
  own filter; `selected_keys` for a checkbox column with Select all, Ctrl+click and Shift+click.
- Long lists: `virtual` draws only the rows in view (give the table a height); `lazy` draws a page at a time as the end
  nears, while search and sorting still cover every row; `Pager` pages through rows that come from the server.
- Moving: `on_reorder` lets the user move rows by their grip, dragged or with the arrow keys; `on_row_drag_start` and
  `on_row_drop` for drags the app decides.
- Views: `grid` shows the rows as tiles, and with `grid.cards` as wide cards, beside the table.
- The control row: `tools` and `view_tools` for the app's own buttons; `toolbar={false}` only for a small table set in a
  page.
- `form` makes a table inside a form, with no sorting, filters or remembered layout.
- The app takes over sorting, hiding, column order or widths by giving the value and its `on_..._change`.

`web/tables` holds the sorting and column-order logic the table uses, for code that sorts the same way elsewhere.

## A tree

`Tree` draws items that name their parent and their place among siblings (`TreeItem`: `id`, `parent_id`,
`position`). Rows fold and unfold, are walked with the arrow keys, and move by dragging or with Alt and the arrow keys.

```ts
import { Tree } from "@x-tech-laboratories/x-app/web/react/tree";

<Tree
  label="Tags"
  items={tags}
  render_item={(tag) => tag.name}
  collapsed={collapsed}
  on_collapsed_change={set_collapsed}
  // move_tag is the app's own call that saves a tag's new parent and place.
  on_move={(tag, move) => attempt(calls().move_tag(tag.id, move.parent_id, move.position))}
/>;
```

The tree reorders only once `items` change. `can_drop` narrows where a row may land (never on itself or below itself),
`has_children` gives a row a fold button before its children are loaded, and `new_item` shows an inline form for a new
row. `web/tree` holds the pure functions behind it: `nest`, `children_of`, `subtree_ids`, `path_names`,
`move_for_drop` and `move_for_key`. A move (`PlacedMove`) holds the new parent, a sort key `position` between the neighbours for rows
that keep any number, and `place`, the whole place from 0 among the new siblings (by position, then id), which an
entity's [`move_`](./schema.md#entities-kept-in-an-order) takes. `moves_for_drop` gives one move for each row dragged together:
make them one row at a time, in the order given, since each `place` counts the dragged rows that have not moved yet.

## A board

`Board` draws a column per step, such as To do, Doing and Done, and optionally a lane per thing moving through them,
lanes grouped under headings that fold. Each cell holds the app's `render_cell` content or its `cards`. Cards move
between columns by dragging or with Alt and the arrow keys; `on_move` gets the card and its `{ lane, from, to }`, and
`can_move` refuses a move. The board is walked by keyboard as a grid. A phone gets the lanes as a list, or the columns
one under another.

## A grid of cards

`CardGrid` lays out cards the reader arranges: each is dragged by its handle or moved with the arrow keys, resized from
its corner or with Shift and the arrows, and the others float up to fill gaps. The places are plain data
(`CardPlace`) the app saves from `on_places_change`; `use_card_layout(storage_key)` keeps them on the device with a
reset. `GridCard` is a card with a title row and a scrolling body. `breakpoints` (`default_card_breakpoints`) change the
column count by width; a phone shows the cards in one column. Page dashboards are drawn on it.

## Selection, long lists and drag

- `web/selection`: `Selection` applies plain, Ctrl and Shift clicks from a fixed anchor (`intent_for` reads the
  modifiers); `toggled`, `with_range` and `still_shown` do the same on lists of ids; `row_after_key` gives the row an
  arrow or page key moves to.
- `web/virtual`: `virtual_window` gives the rows of a long list a scrolled viewport needs.
- `web/drag`: `set_drag_badge` shows a badge such as "3 tasks" under the pointer while dragging.

## Groups

`group_items(items, keys_of, { order, descending })` sorts items into groups by a key each has, such as a status or a
year. An item with several keys is in each of their groups; the keys in `order` come first, the rest by name, and items
with no key last. `GroupSections` in `web/react/layout` draws a panel per group, and `Board` groups its lanes the same
way.

## Filters

A filter is one JSON tree of conditions joined by `and`, `or` and `not`, over the fields the app lists in a catalogue.
The same tree runs as one parameterised SQLite query (`filter_sql`) and as a check of a record in memory (`evaluate`),
and both give the same answer; a property test in X-App holds them to it.

```ts
import { and, define_catalogue, leaf } from "@x-tech-laboratories/x-app/filter";
import { compile_filter, query_rows } from "@x-tech-laboratories/x-app/filter_sql";

const notes_catalogue = define_catalogue({ table: "notes", fields: { title: { kind: "column", column: "title" } } });

const query = compile_filter(notes_catalogue, and(leaf("title", "contains", "plan")), {
  sort: [{ field: "title" }],
  limit: 50,
  select: (row) => `${row}.id, ${row}.title`,
});
const rows = query_rows<Note>(database, query);
```

A field is a `column`, an SQL `expression` over the row, a `related` table matched when any of its rows matches, a
`set` of values in a link table, or a `custom` field whose SQL the app writes. Operators cover text (`is`, `contains`,
`starts`, `regex` and more), numbers (`>`, `between`, `top`, `bottom`), sets (`any`, `all`, `none`, `count`), dates
(`before`, `after`, `in_last`) and `in_filter`, another saved filter. A catalogue may add its own `operators`, such as
full-text search. Sorted results break ties by id, so pages never shift. `compile_group_by` counts the rows per value
of a field, for a pane of values.

`parse_filter_query` reads search text such as `title:plan -draft` into the same tree, each term with a
label for a chip; text that is not a known field's condition is searched as words through the app's own `text` filter.
`FilterStack` keeps the filters a view shows as removable chips.

## Panes of values and search

- `FacetPane`: the values of one field with how many items hold each, picked one or several at a time to narrow a
  list, worked by mouse or keyboard as a listbox. `compile_group_by` gives such counts.
- `SearchDialog`: a search over pages in a dialog, results as the reader types, each page with its matching sections.
  `SearchButton` opens it, also from Ctrl+K or "/". X-App's static site uses it for its Pagefind search.

The Application Standard's rule on long dropdowns is on its
[features page](https://x-tech-laboratories.github.io/standards/application/features/).

## Modules

- `web/react/table`: `DataTable`, `TableColumn`, `Pager`, `picture_column`, `use_table_layout`
- `web/tables`: sorting and column order
- `web/react/tree`, `web/tree`: `Tree`, `TreeItem`, `TreeMove` and the tree functions
- `web/react/board`: `Board`
- `web/react/card_grid`: `CardGrid`, `GridCard`, `use_card_layout`
- `web/selection`, `web/virtual`, `web/drag`
- `grouping`: `group_items`
- `filter`, `filter_sql`, `filter_query`: the filter tree, its SQL and its search text
- `web/react/facet_pane`: `FacetPane`
- `web/react/search_dialog`: `SearchDialog`, `SearchButton`
