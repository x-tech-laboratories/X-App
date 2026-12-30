// Tables in the rich text editor: Markdown's own tables, one line of formatted text to a cell, on ProseMirror's table editing.

import {
  addColumnAfter, addRowAfter, CellSelection, deleteColumn, deleteRow, deleteTable, goToNextCell, isInTable, nextCell, selectedRect, selectionCell, tableEditing, toggleHeaderRow,
} from "@tiptap/pm/tables";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { DOMParser as ContentParser, Fragment, Slice, type Node as ProseMirrorNode, type ResolvedPos, type Schema } from "@tiptap/pm/model";
import { Plugin, Selection, TextSelection, type Command } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Node, type AnyExtension, type Editor, type JSONContent, type MarkdownParseHelpers, type MarkdownRendererHelpers, type MarkdownToken } from "@tiptap/react";

// ── Markdown ─────────────────────────────────────────────────────────────────

type Alignment = "left" | "center" | "right" | null;
interface TableToken { raw: string; align: Alignment[]; header: { tokens: MarkdownToken[] }[]; rows: { tokens: MarkdownToken[] }[][] }

const ALIGNMENTS = ["left", "center", "right"] as const;
const RULES = { left: ":---", center: ":---:", right: "---:", none: "---" };

// How many cells a row's Markdown holds: a sign written as "\\|" is text.
const cell_count = (row: string): number => row.replace(/\\\|/g, "").trim().replace(/^\||\|$/g, "").split("|").length;

function read_table(token: MarkdownToken, helpers: MarkdownParseHelpers): JSONContent[] {
  const { raw, align, header, rows } = token as unknown as TableToken;
  // Markdown shows no cell beyond the last heading, so a table that has one is kept as its source.
  if (raw.trimEnd().split("\n").some((row) => cell_count(row) > header.length)) return [];
  const row = (type: string, cells: { tokens: MarkdownToken[] }[]): JSONContent =>
    helpers.createNode("tableRow", undefined, cells.map((cell, index) => helpers.createNode(type, { align: align[index] ?? null }, helpers.parseInline(cell.tokens))));
  return [helpers.createNode("table", undefined, [row("tableHeader", header), ...rows.map((cells) => row("tableCell", cells))])];
}

function write_table(node: JSONContent, helpers: MarkdownRendererHelpers): string {
  const cell_text = (cell: JSONContent): string =>
    helpers.renderChild!(cell, 0).replace(/ *\n */g, "<br>").replace(/\\.|\|/g, (sign) => (sign === "|" ? "\\|" : sign)).trim();
  const rows = (node.content ?? []).map((row) => row.content ?? []);
  const width = Math.max(...rows.map((cells) => cells.length));
  const line = (cells: string[]): string => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? "").join(" | ")} |`;
  // The first row is always the headings, since a Markdown table cannot go without.
  const [headings = [], ...others] = rows.map((cells) => line(cells.map(cell_text)));
  const rules = Array.from({ length: width }, (_, index) => RULES[(rows[0]![index]?.attrs?.["align"] as Alignment) ?? "none"]);
  return [headings, line(rules), ...others].join("\n");
}

// ── Actions ──────────────────────────────────────────────────────────────────

export const in_table = (editor: Editor): boolean => isInTable(editor.state);

const run = (editor: Editor, command: Command): boolean => command(editor.state, editor.view.dispatch, editor.view);

export const add_row = (editor: Editor): boolean => run(editor, addRowAfter);
export const add_column = (editor: Editor): boolean => run(editor, addColumnAfter);

// Removes the row, and the table with its last one; the row that comes first then holds the headings.
export function remove_row(editor: Editor): void {
  if (!run(editor, deleteRow)) run(editor, deleteTable);
  else if (selectedRect(editor.state).table.firstChild!.firstChild!.type.name !== "tableHeader") run(editor, toggleHeaderRow);
}

// Removes the column, and the table with its last one.
export function remove_column(editor: Editor): void {
  if (!run(editor, deleteColumn)) run(editor, deleteTable);
}

// Goes to the cell below, in a new row under the last one, since a cell holds a single line.
function go_down(editor: Editor): boolean {
  if (!in_table(editor)) return false;
  const below = () => nextCell(selectionCell(editor.state), "vert", 1);
  if (!below()) add_row(editor);
  const { state, view } = editor;
  view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(below()!.pos + 1))).scrollIntoView());
  return true;
}

function go_to_next(editor: Editor): boolean {
  if (!in_table(editor)) return false;
  return run(editor, goToNextCell(1)) || (add_row(editor) && run(editor, goToNextCell(1)));
}

function remove_whole_table(editor: Editor): boolean {
  const { selection } = editor.state;
  return selection instanceof CellSelection && selection.isRowSelection() && selection.isColSelection() && run(editor, deleteTable);
}

// Goes up or down within a column, and leaves the table from its edge: to the text beyond it, or to where a letter begins a new line when there is none.
function go_by_arrow(editor: Editor, direction: "up" | "down" | "left" | "right"): boolean {
  const { state, view } = editor;
  const { selection } = state;
  if (!in_table(editor) || !selection.empty || !view.endOfTextblock(direction)) return false;
  const is_back = direction === "up" || direction === "left";
  const { map, table, tableStart, left, right, top, bottom } = selectedRect(state);
  const is_edge = { up: top === 0, down: bottom === map.height, left: top === 0 && left === 0, right: bottom === map.height && right === map.width }[direction];

  let target: Selection;
  if (is_edge) {
    const edge = state.doc.resolve(is_back ? tableStart - 1 : tableStart - 1 + table.nodeSize);
    target = Selection.findFrom(edge, is_back ? -1 : 1) ?? new GapCursor(edge);
  } else if (direction === "up" || direction === "down") {
    // The browser would go to the next cell of the same row.
    const next = nextCell(selectionCell(state), "vert", is_back ? -1 : 1)!;
    target = TextSelection.create(state.doc, next.pos + 1 + Math.min(selection.$from.parentOffset, next.nodeAfter!.content.size));
  } else return false;
  view.dispatch(state.tr.setSelection(target).scrollIntoView());
  return true;
}

// ── Pasting ──────────────────────────────────────────────────────────────────

const BLOCK_TAGS = "address,article,blockquote,br,caption,dd,div,dl,dt,figure,h1,h2,h3,h4,h5,h6,hr,li,ol,p,pre,section,table,tbody,td,tfoot,th,thead,tr,ul";

// A page's cell as one line of formatted text, whatever blocks stand in it.
function cell_content(element: globalThis.Node, schema: Schema): Fragment {
  const line = element.cloneNode(true) as HTMLElement;
  for (const block of line.querySelectorAll(BLOCK_TAGS)) block.replaceWith(" ", ...block.childNodes, " ");
  return ContentParser.fromSchema(schema).parse(line, { topNode: schema.nodes["paragraph"]!.create() }).content;
}

const is_in_cell = (position: ResolvedPos): boolean => position.parent.type.spec["tableRole"]?.includes("cell") ?? false;
const holds_cells = (slice: Slice): boolean => slice.content.childCount === 1 && Boolean(slice.content.firstChild!.type.spec["tableRole"]);

// Everything that is pasted as one line of formatted text.
function on_one_line(slice: Slice, schema: Schema): Slice {
  const line: ProseMirrorNode[] = [];
  const add_space = () => { if (line.length > 0 && !line.at(-1)!.text!.endsWith(" ")) line.push(schema.text(" ")); };
  slice.content.descendants((node) => {
    if (node.isText) line.push(schema.text(node.text!.replace(/\s*\n\s*/g, " "), node.marks));
    else add_space();
  });
  return new Slice(Fragment.from(line), 0, 0);
}

// A cell holds one line, so what is pasted or dropped into it becomes one; cells go over cells instead.
const pastes_on_one_line = new Plugin({
  props: {
    transformPasted: (slice, view) => (is_in_cell(view.state.selection.$from) && !holds_cells(slice) ? on_one_line(slice, view.state.schema) : slice),
    handleDrop(view, event, slice, is_moved) {
      const { state } = view;
      const found = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (!found || !is_in_cell(state.doc.resolve(found.pos)) || holds_cells(slice)) return false;
      const change = state.tr;
      if (is_moved) change.deleteSelection();
      const at = change.mapping.map(found.pos);
      view.dispatch(change.replace(at, at, on_one_line(slice, state.schema)));
      return true;
    },
  },
});

// ── Nodes ────────────────────────────────────────────────────────────────────

const alignment = {
  default: null,
  // A page may write anything here; only what Markdown knows is taken.
  parseHTML: (element: HTMLElement): Alignment => ALIGNMENTS.find((each) => each === (element.style.textAlign || element.getAttribute("align"))?.toLowerCase()) ?? null,
  renderHTML: ({ align }: { align?: Alignment }) => (align ? { style: `text-align: ${align}` } : {}),
};

const cell = (name: string, tag: string, role: string): AnyExtension => Node.create({
  name,
  content: "inline*",
  isolating: true,
  // ProseMirror's table editing reads both spans; Markdown has neither.
  addAttributes: () => ({ align: alignment, colspan: { default: 1, rendered: false, parseHTML: () => 1 }, rowspan: { default: 1, rendered: false, parseHTML: () => 1 } }),
  extendNodeSchema: (extension) => (extension.name === name ? { tableRole: role } : {}),
  parseHTML: () => [{ tag, getContent: cell_content }],
  renderHTML: ({ HTMLAttributes }) => [tag, HTMLAttributes, 0],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content ?? []),
});

const TableRow = Node.create({
  name: "tableRow",
  content: "(tableCell | tableHeader)*",
  allowGapCursor: false,
  extendNodeSchema: (extension) => (extension.name === "tableRow" ? { tableRole: "row" } : {}),
  parseHTML: () => [{ tag: "tr" }],
  renderHTML: () => ["tr", 0],
});

const Table = Node.create({
  name: "table",
  group: "block",
  content: "tableRow+",
  isolating: true,
  allowGapCursor: false,
  extendNodeSchema: (extension) => (extension.name === "table" ? { tableRole: "table" } : {}),
  parseHTML: () => [{ tag: "table" }],
  // A table wider than the text scrolls in its own box.
  renderHTML: () => ["div", { style: "overflow-x: auto" }, ["table", ["tbody", 0]]],
  parseMarkdown: read_table,
  renderMarkdown: write_table,
  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) => go_to_next(editor),
      "Shift-Tab": ({ editor }) => run(editor, goToNextCell(-1)),
      Enter: ({ editor }) => go_down(editor),
      "Shift-Enter": ({ editor }) => go_down(editor),
      "Mod-Enter": ({ editor }) => go_down(editor),
      ArrowUp: ({ editor }) => go_by_arrow(editor, "up"),
      ArrowDown: ({ editor }) => go_by_arrow(editor, "down"),
      ArrowLeft: ({ editor }) => go_by_arrow(editor, "left"),
      ArrowRight: ({ editor }) => go_by_arrow(editor, "right"),
      Backspace: ({ editor }) => remove_whole_table(editor),
      Delete: ({ editor }) => remove_whole_table(editor),
    };
  },
  addProseMirrorPlugins: () => [
    pastes_on_one_line,
    tableEditing(),
    new Plugin({
      props: {
        // Cells picked by dragging across them are marked, since the browser marks only text.
        decorations({ doc, selection }) {
          if (!(selection instanceof CellSelection)) return null;
          const marks: Decoration[] = [];
          selection.forEachCell((node, position) => marks.push(Decoration.node(position, position + node.nodeSize, { style: "background-color: var(--row-selected)" })));
          return DecorationSet.create(doc, marks);
        },
      },
    }),
  ],
});

export const TABLE_FORMATS: AnyExtension[] = [Table, TableRow, cell("tableHeader", "th", "header_cell"), cell("tableCell", "td", "cell")];
