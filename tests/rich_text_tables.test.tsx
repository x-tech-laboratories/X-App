// @vitest-environment jsdom
// Editing a Markdown table in the rich text editor.

import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { CellSelection } from "@tiptap/pm/tables";
import { afterEach, describe, expect, test, vi } from "vitest";

import { open_editor, shape, shape_reopened, type OpenEditor } from "./helpers/rich_text.tsx";

afterEach(cleanup);

const TABLE = "| Name | Amount |\n| :--- | ---: |\n| Milk | 2 |\n| Bread | 1 |";

// ── Helpers ──────────────────────────────────────────────────────────────────

// Picks the cells from one to another, counted from the first heading, as dragging across them does.
const pick_cells = ({ editor }: OpenEditor, first: number, last: number) => act(() => {
  const cells: number[] = [];
  editor.state.doc.descendants((node, position) => { if (["tableCell", "tableHeader"].includes(node.type.name)) cells.push(position); });
  editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, cells[first]!, cells[last]!)));
});

// What is saved, once it is certain that the editor shows the same when it is opened again.
function saved_and_reopened(opened: OpenEditor): string {
  const [markdown, shape_now] = [opened.saved()!, shape(opened.editor)];
  expect(shape_reopened(opened, markdown), markdown).toEqual(shape_now);
  return markdown;
}

const click = (name: string) => act(() => { fireEvent.click(screen.getByRole("button", { name })); });

// ── Tests ────────────────────────────────────────────────────────────────────

describe("a table in RichText", () => {
  test("shows as a table with its headings and alignment, in a box that scrolls by itself", () => {
    const { box } = open_editor(TABLE);

    expect([...box.querySelectorAll("[style*=overflow-x] > table th")].map((cell) => cell.textContent)).toEqual(["Name", "Amount"]);
    expect([...box.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["Milk", "2", "Bread", "1"]);
    expect(box.querySelectorAll<HTMLElement>("td")[1]!.style.textAlign).toBe("right");
  });

  test("saves what is typed into a cell, signs that divide cells included", () => {
    const { caret_after, type, saved } = open_editor(TABLE);

    caret_after("Milk");
    type(" | oat");

    expect(saved()).toBe("| Name | Amount |\n| :--- | ---: |\n| Milk \\| oat | 2 |\n| Bread | 1 |");
  });

  test("Tab goes to the next cell, and from the last one to a new row", () => {
    const { caret_after, press, type, saved } = open_editor(TABLE);

    caret_after("Bread");
    press("Tab");
    press("Tab");
    type("Eggs");

    expect(saved()).toBe(`${TABLE}\n| Eggs |  |`);
  });

  test("Enter goes to the cell below, and from the last one to a new row", () => {
    const { caret_after, press, type, saved } = open_editor(TABLE);

    caret_after("Milk");
    press("Enter");
    press("Enter");
    type("Eggs");

    expect(saved()).toBe(`${TABLE}\n| Eggs |  |`);
  });

  test("offers rows and columns only while the caret is in it", () => {
    const { caret_after } = open_editor(`Above\n\n${TABLE}`);
    caret_after("Above");
    expect(screen.queryByRole("button", { name: "Add row below" })).toBeNull();

    caret_after("Milk");

    expect(screen.queryByRole("button", { name: "Add row below" })).not.toBeNull();
  });

  test("adds and removes a row", () => {
    const { caret_after, saved } = open_editor(TABLE);
    caret_after("Milk");

    click("Add row below");
    expect(saved()).toBe("| Name | Amount |\n| :--- | ---: |\n| Milk | 2 |\n|  |  |\n| Bread | 1 |");

    click("Remove row");
    expect(saved()).toBe("| Name | Amount |\n| :--- | ---: |\n|  |  |\n| Bread | 1 |");
  });

  test("adds and removes a column", () => {
    const { caret_after, saved } = open_editor(TABLE);
    caret_after("Milk");

    click("Add column to the right");
    expect(saved()).toBe("| Name |  | Amount |\n| :--- | --- | ---: |\n| Milk |  | 2 |\n| Bread |  | 1 |");

    click("Remove column");
    expect(saved()).toBe("|  | Amount |\n| --- | ---: |\n|  | 2 |\n|  | 1 |");
  });

  test("takes its headings from the next row once the first is removed", () => {
    const { box, caret_after, saved } = open_editor(TABLE);
    caret_after("Name");

    click("Remove row");

    expect(saved()).toBe("| Milk | 2 |\n| :--- | ---: |\n| Bread | 1 |");
    expect([...box.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["Milk", "2"]);
  });

  test("goes with its last row, and with its last column", () => {
    const row = open_editor("Top\n\n| A | B |\n| --- | --- |");
    row.caret_after("A");
    click("Remove row");
    expect(row.saved()).toBe("Top");
    cleanup();

    const column = open_editor("Top\n\n| A |\n| --- |\n| a |");
    column.caret_after("a");
    click("Remove column");
    expect(column.saved()).toBe("Top");
  });

  test("goes when all its cells are picked and Backspace is pressed, and loses only their text when some are", () => {
    const opened = open_editor(`${TABLE}\n\nBelow`);
    const { box, press, saved } = opened;

    pick_cells(opened, 2, 3);
    expect(box.querySelectorAll('td[style*="--row-selected"]')).toHaveLength(2);
    press("Backspace");
    expect(saved()).toBe("| Name | Amount |\n| :--- | ---: |\n|  |  |\n| Bread | 1 |\n\nBelow");

    pick_cells(opened, 0, 5);
    press("Backspace");
    expect(saved()).toBe("Below");
  });

  test("formats a cell's text, and a format that needs lines of its own does nothing there", () => {
    const { editor, end_of, saved } = open_editor(TABLE);
    act(() => { editor.commands.setTextSelection({ from: end_of("Milk") - "Milk".length, to: end_of("Milk") }); });

    for (const name of ["Heading", "Bulleted list", "Quote", "Code block", "Bold"]) click(name);

    expect(saved()).toBe(TABLE.replace("Milk", "**Milk**"));
  });
});

describe("the caret around a table", () => {
  test("stands nowhere between two cells or two rows", () => {
    const { editor } = open_editor(TABLE);
    let places = 0;
    editor.state.doc.descendants((node, position) => {
      if (["table", "tableRow"].includes(node.type.name)) node.forEach((_child, offset) => {
        places += 1;
        expect((GapCursor as unknown as { valid: (at: unknown) => boolean }).valid(editor.state.doc.resolve(position + 1 + offset))).toBe(false);
      });
    });
    expect(places).toBe(9);
  });

  test.each([["first", TABLE, "Name", "ArrowLeft"], ["last", `> ${TABLE.replaceAll("\n", "\n> ")}`, "1", "ArrowRight"]])("leaves a table that is the %s block with one key", (_name, value, words, key) => {
    const { editor, end_of, press, type, saved } = open_editor(value);
    act(() => { editor.commands.setTextSelection(key === "ArrowLeft" ? end_of(words) - words.length : end_of(words)); });

    press(key);
    type("Outside");

    const table = saved()!.split("\n").filter((line) => line.includes("|"));
    expect(table).toHaveLength(4);
    expect(saved()).toContain("Outside");
    expect(table.join()).not.toContain("Outside");
  });

  test("goes up and down within its column, and out of the table from its last row", () => {
    const { editor, end_of, press, type, saved } = open_editor("| A | B |\n| --- | --- |\n| a1 | b1 |\n| a2 | b2 |\n\nend");
    // The test browser lays nothing out, so it cannot tell that a cell has a single line.
    vi.spyOn(editor.view, "endOfTextblock").mockReturnValue(true);
    act(() => { editor.commands.setTextSelection(end_of("a1")); });

    press("ArrowDown");
    type("X");
    press("ArrowUp");
    press("ArrowUp");
    type("Y");
    for (let index = 0; index < 3; index += 1) press("ArrowDown");
    type("Z");

    expect(saved()).toBe("| AY | B |\n| --- | --- |\n| a1 | b1 |\n| a2X | b2 |\n\nZend");
  });
});

describe("a table pasted into RichText", () => {
  const PAGES: Record<string, string> = {
    "with paragraphs in its cells": "<table><tbody><tr><td><p>Name</p></td><td><p>N</p></td></tr><tr><td><p>Milk</p><p>oat</p></td><td><p>2</p></td></tr></tbody></table>",
    "with lists, breaks and a table in its cells": "<table><tr><td><ul><li>Na</li><li>me</li></ul></td><td>N<br>o</td></tr><tr><td><table><tr><td>in</td><td>ner</td></tr></table></td><td>2</td></tr></table>",
    "aligned as pages do": "<table><tr><th style='text-align:start'>Name</th><th style='text-align:justify'>N</th></tr><tr><td align='char'>Milk</td><td>2</td></tr></table>",
    "with cells over two columns and rows": "<table><tr><th colspan='2'>Name</th></tr><tr><td rowspan='2'>Milk</td><td>2</td></tr><tr><td>3</td></tr></table>",
  };

  test.each(Object.entries(PAGES))("%s stays one table with all its words", (_name, html) => {
    const opened = open_editor("Above");
    opened.caret_after("Above");
    const words = new DOMParser().parseFromString(html, "text/html").body.textContent;

    opened.paste_html(html);

    expect(opened.box.querySelectorAll("table")).toHaveLength(1);
    expect(opened.box.querySelector("table")!.textContent.replace(/\s/g, "")).toBe(words);
    expect(saved_and_reopened(opened)).toMatch(/^Above\n\n\|.*\|\n\|(?: --- \|)+\n/);
  });

  test("keeps the three alignments Markdown has, and nothing else a page writes there", () => {
    const opened = open_editor("Above");
    opened.caret_after("Above");

    opened.paste_html(`<table><tr><th align="right">a</th><th style="text-align:center">b</th><th align="left;background:url(https://example.com/x.png)">c</th></tr></table>`);

    expect(opened.box.innerHTML).not.toContain("example.com");
    expect(saved_and_reopened(opened)).toBe("Above\n\n| a | b | c |\n| ---: | :---: | --- |");
  });

  test.each([
    ["lines of text", (opened: OpenEditor) => opened.paste_text("one\ntwo\n\nthree"), "one two three"],
    ["paragraphs", (opened: OpenEditor) => opened.paste_html("<p>one</p><p><b>two</b></p>"), "one **two**"],
    ["a list", (opened: OpenEditor) => opened.paste_html("<ul><li>one</li><li>two</li></ul>"), "one two"],
    ["a line break and code", (opened: OpenEditor) => opened.paste_html("one<br>two<pre>a\nb</pre>"), "one two a b"],
  ])("puts %s pasted into a cell on one line of it", (_name, paste, expected) => {
    const opened = open_editor(`${TABLE}\n\nBelow`);
    opened.caret_after("Milk");
    opened.type(" ");

    paste(opened);

    expect(saved_and_reopened(opened)).toBe(`${TABLE.replace("Milk", `Milk ${expected}`)}\n\nBelow`);
  });

  test("goes over the cells it is pasted on, and what is saved then is what the editor shows", () => {
    const opened = open_editor(TABLE);
    opened.caret_after("Bread");

    opened.paste_html("<table><tr><td>1</td><td>2</td><td>3</td></tr><tr><td>4</td></tr></table>");

    expect(opened.box.querySelectorAll("table")).toHaveLength(1);
    expect(saved_and_reopened(opened)).toBe("| Name | Amount |  |\n| :--- | ---: | --- |\n| Milk | 2 |  |\n| 1 | 2 | 3 |\n| 4 |  |  |");
  });
});

describe("what RichText cannot format", () => {
  test("shows as its source, which can be edited", () => {
    const { box, caret_after, type, saved } = open_editor("See ![A cat](https://example.com/cat.png)");
    expect(box.querySelector("code[data-kept]")?.textContent).toBe("![A cat](https://example.com/cat.png)");
    expect(box.querySelector("img")).toBeNull();

    caret_after(".png)");
    type(" and *more*");

    expect(saved()).toBe("See ![A cat](https://example.com/cat.png) and \\*more\\*");
  });

  test("keeps a picture's source whole when it is cut and pasted", () => {
    const { editor, caret_after, paste_html, saved } = open_editor("![A cat](https://example.com/cat.png)\n\nend");
    const { dom } = editor.view.serializeForClipboard(editor.state.doc.slice(0, editor.state.doc.child(0).nodeSize));
    caret_after("end");

    paste_html(dom.innerHTML);

    expect(saved()).toMatch(/end\s*!\[A cat\]\(https:\/\/example\.com\/cat\.png\)$/);
  });

  test("HTML is never drawn as a page would draw it", () => {
    const { box } = open_editor('<div onclick="x()"><b>Bold</b></div>\n\n<img src="x">');

    expect(box.querySelector("div[onclick], img, b, strong")).toBeNull();
    expect(box.querySelector("pre[data-kept]")?.textContent).toBe('<div onclick="x()"><b>Bold</b></div>');
  });
});

describe("an item next to an edited one", () => {
  const LISTS: Record<string, string[]> = {
    "bullets": ["* __a__", "* b\n    - c\n        - d", "* e"],
    "numbers": ["1. see [t][a]", "1. ```js\n   x\n   ```", "1. __c__\n\n   | A |\n   |---|\n   | b |", "1. d"],
    "tasks": ["- [X] see [t][a]", "- [ ] b\n    - [ ] c\n        - [x] d", "- [ ] <b>e</b>"],
  };

  test.each(Object.entries(LISTS))("in a list of %s is kept to the letter", (_name, items) => {
    const rest = "\n\n[a]: https://example.com";
    for (const place of items.keys()) {
      const { editor, saved } = open_editor(items.join("\n") + rest);
      let end = 1;
      for (let index = 0; index < place; index += 1) end += editor.state.doc.firstChild!.child(index).nodeSize;
      act(() => { editor.view.dispatch(editor.state.tr.insertText("Edited ", end + 2)); });

      for (const [index, item] of items.entries()) if (index !== place) expect(saved()!.replace(/^\d+(?=\.)/gm, "1")).toContain(item);
      expect(saved()!.endsWith(rest)).toBe(true);
      cleanup();
    }
  });

  test("keeps the lines between them, blank or not", () => {
    const { editor, end_of, saved } = open_editor("1. a\n\n2. b\n3. c");

    act(() => { editor.view.dispatch(editor.state.tr.insertText("!", end_of("c"))); });

    expect(saved()).toBe("1. a\n\n2. b\n3. c!");
  });

  test("gets another number when it moves", () => {
    const { editor, saved } = open_editor("1. a\n2. __b__\n3. c");
    const first = editor.state.doc.firstChild!.firstChild!;

    act(() => { editor.view.dispatch(editor.state.tr.delete(1, 1 + first.nodeSize)); });

    expect(saved()).toBe("1. __b__\n2. c");
  });

  test("stays in its own list when the text between two lists goes", () => {
    const opened = open_editor("- a\n\nbetween\n\n- b");
    const { editor } = opened;
    const { nodeSize } = editor.state.doc.child(0);

    act(() => { editor.view.dispatch(editor.state.tr.delete(nodeSize, nodeSize + editor.state.doc.child(1).nodeSize)); });

    expect(saved_and_reopened(opened)).toBe("- a\n\n* b");
  });
});

describe("undo", () => {
  const undo = ({ press }: OpenEditor) => { press("z", { ctrlKey: true }); };

  test("leaves a text that was just loaded alone, whatever was shown before it", () => {
    const opened = open_editor("The earlier visit's text");
    opened.show("The loaded text");

    undo(opened);

    expect(shape(opened.editor)).toEqual(['paragraph()["The loaded text"]']);
    expect(opened.on_change).not.toHaveBeenCalled();
  });

  test("never brings back text that a text from outside replaced", () => {
    const opened = open_editor("Mine");
    opened.caret_after("Mine");
    opened.type(" typed");
    act(() => { opened.editor.commands.setTextSelection({ from: 1, to: 5 }); opened.editor.commands.deleteSelection(); });
    opened.show("Theirs");
    const calls = opened.on_change.mock.calls.length;

    undo(opened);
    undo(opened);

    expect(shape(opened.editor)).toEqual(['paragraph()["Theirs"]']);
    expect(opened.on_change).toHaveBeenCalledTimes(calls);
  });

  test("takes back what was typed since, and redo brings it again", () => {
    const opened = open_editor("Mine");
    opened.show("Theirs");
    opened.caret_after("Theirs");
    opened.type(" and mine");

    undo(opened);
    undo(opened);
    expect(opened.saved()).toBe("Theirs");

    opened.press("y", { ctrlKey: true });
    expect(opened.saved()).toBe("Theirs and mine");
  });
});

describe("what RichText writes", () => {
  test("an address just typed is saved without signs of its own", () => {
    const opened = open_editor("go");
    opened.caret_after("go");

    opened.type(" https://example.com/a_b_c?x=1&y=2");

    expect(opened.saved()).toBe("go https://example.com/a_b_c?x=1&y=2");
  });

  test("a block moved away from its neighbours still stands by itself", () => {
    const { editor, saved } = open_editor("- one\n\ntext\n\n    code");

    act(() => { editor.view.dispatch(editor.state.tr.delete(editor.state.doc.child(0).nodeSize, editor.state.doc.child(0).nodeSize + editor.state.doc.child(1).nodeSize)); });

    expect(saved()).toBe("- one\n\n```\ncode\n```");
  });

  test("keeps the text of another value as it was, and an emptied one is empty", () => {
    const { editor, show, saved } = open_editor("first");
    show("Above\n\n* one\n* two\r\n\r\n\r\n__three__\n");

    act(() => { editor.view.dispatch(editor.state.tr.insertText("!", 6)); });
    expect(saved()).toBe("Above!\n\n* one\n* two\n\n\n__three__");

    act(() => { editor.commands.clearContent(true); });
    expect(saved()).toBe("");
  });
});
