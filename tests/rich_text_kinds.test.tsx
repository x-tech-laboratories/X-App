// @vitest-environment jsdom
// Every kind of Markdown an app can store, put through an edit in the rich text editor.
// A new kind is one line in KINDS, and every test then holds it to the same rules.

import type { Editor } from "@tiptap/react";
import { act, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { markdown_html } from "../src/web/markdown_html.ts";
import { open_editor, shape, shape_reopened, type OpenEditor } from "./helpers/rich_text.tsx";

afterEach(cleanup);

const KINDS: Record<string, string> = {
  "table": "| Name | Amount |\n| --- | --- |\n| Milk | 2 |\n| Bread | 1 |",
  "table alignment": "| Left | Centre | Right | None |\n| :--- | :---: | ---: | --- |\n| a | b | c | d |",
  "table with formatting": "| **Bold** | *Italic* |\n| --- | --- |\n| `code` | [link](https://example.com) |\n| ~~gone~~ | a\\*b |",
  "table with escaped pipes": "| Sign | Code |\n| --- | --- |\n| a \\| b | `c \\| d` |",
  "table with empty cells": "| Name |  |\n| --- | --- |\n|  | 2 |\n|  |  |",
  "table without outer pipes": "Name | Amount\n--- | ---\nMilk | 2",
  "table with <br>": "| Name | Note |\n| --- | --- |\n| Milk | one<br>two |",
  "table in a quote": "> | Name | Amount |\n> | --- | --- |\n> | Milk | 2 |",
  "table in a list": "- Shopping\n\n  | Name | Amount |\n  | --- | --- |\n  | Milk | 2 |",
  "table with an image": "| Picture |\n| --- |\n| ![Cat](https://example.com/cat.png) |",
  "headings 1-3": "# One\n\n## Two\n\n### Three",
  "headings 4-6": "#### Four\n\n##### Five\n\n###### Six",
  "underlined headings": "One\n===\n\nTwo\n---",
  "bold and italic": "**bold** __bold__ *italic* _italic_ ***both***",
  "strikethrough": "~~gone~~ and ~single~",
  "inline code": "`code` and ``a ` b``",
  "escapes": "\\*not italic\\* 1\\. \\# \\[x\\] \\\\ \\| \\<b\\>",
  "entities": "&copy; &amp; &lt;b&gt; &nbsp;x",
  "signs in plain text": "a < b & c > d, 5 * 3, snake_case_name, C++ and D++, $x$ #tag",
  "line that looks like a list": "1986\\. A great year\n\n\\- no list\n\n\\# no heading\n\n\\> no quote",
  "bulleted list": "- one\n- two\n- three",
  "bulleted list with stars": "* one\n* two",
  "loose list": "- one\n\n- two\n\n- three",
  "numbered list": "1. one\n2. two",
  "numbered list from 5": "5. five\n6. six",
  "numbered list with brackets": "1) one\n2) two",
  "nested lists": "- one\n  - two\n    - three\n      1. four\n      2. five\n- six",
  "list item with paragraphs": "- one\n\n  more\n\n- two",
  "list item with code": "- one\n\n  ```js\n  a();\n  ```\n\n- two",
  "two lists": "- a\n- b\n\n* c\n* d",
  "task list": "- [ ] milk\n- [x] bread",
  "nested task list": "- [ ] milk\n  - [x] whole\n  - [ ] skimmed\n- [x] bread",
  "mixed list": "- [ ] milk\n- bread\n- [x] eggs",
  "numbered task list": "1. [ ] one\n2. [x] two",
  "code block with language": "```ts title=\"a.ts\"\nconst a = 1;\n\nconst b = `x`;\n```",
  "code block with tildes": "~~~\ncode\n~~~",
  "indented code": "    code\n      more",
  "image": "![A cat](https://example.com/cat.png \"Title\")",
  "image within text": "See ![A cat](https://example.com/cat.png) here",
  "linked image": "[![A cat](https://example.com/cat.png)](https://example.com)",
  "link": "[text](https://example.com \"Title\")",
  "bare link": "https://example.com/a_b_c?x=1&y=2 and <https://example.com>",
  "mail and other links": "[mail](mailto:user@example.com) and [file](notes/other.md) and [here](#part)",
  "reference link": "[text][one] and [one]\n\n[one]: https://example.com \"Title\"",
  "footnote": "A claim[^1] and more.\n\n[^1]: The source.",
  "HTML block": "<details class=\"x\">\n<summary>More</summary>\n\nHidden *text*\n\n</details>",
  "HTML table": "<table><tr><td>Cell</td></tr></table>",
  "HTML comment": "<!-- a note -->",
  "inline HTML": "H<sub>2</sub>O <kbd>Ctrl</kbd> <span style=\"color:red\">red</span> <u>under</u> <b>b</b>",
  "HTML line break": "one<br>two",
  "hard break with spaces": "one  \ntwo",
  "hard break with backslash": "one\\\ntwo",
  "soft break": "one\ntwo",
  "blank lines": "one\n\n\n\ntwo\n\n\nthree",
  "quote": "> one\n> two\n>\n> three",
  "nested quote": "> one\n>\n> > two",
  "quote with a list": "> - a\n> - b",
  "alert": "> [!NOTE]\n> Mind this",
  "rule": "---",
  "rules of other kinds": "***\n\n___",
  "maths": "$$\na_1 * b\n$$\n\nand $a_1$",
  "heading right above text": "# Title\ntext\n- item\n- item",
  "front matter": "---\ntitle: Note\n---",

  "table with more cells than headings": "| A | B |\n| --- | --- |\n| `a | b` | c |",
  "table of headings alone": "| A | B |\n| --- | --- |",
  "table with short rows": "| A | B |\n| --- | --- |\n| a |",
  "table right below text": "Prices\n| A |\n| --- |\n| a |",
  "table with HTML and a footnote": "| A |\n| --- |\n| <kbd>x</kbd> and [^1] |",
  "table in a task": "- [ ] Buy\n\n  | A | B |\n  | --- | --- |\n  | a | b |",
  "heading in a list": "- # Title\n- text",
  "code first in a list": "- ```js\n  a();\n  ```\n- text",
  "quote in a list": "- > quote\n- text",
  "empty list items": "- one\n-\n- two",
  "empty task": "- [ ] one\n- [ ]",
  "list right below text": "Buy:\n- one\n- two",
  "tasks with other signs": "* [ ] one\n+ [x] two",
  "task with a paragraph": "- [ ] one\n\n  more\n- [x] two",
  "list with a hard break": "- one  \n  two",
  "code that never closes": "```\ncode",
  "code with fences in it": "````md\n```js\na\n```\n````",
  "indented code below a list": "- one\n\ntext\n\n    code",
  "image in bold": "**bold ![Cat](https://example.com/cat.png) more**",
  "image in a list": "- ![Cat](https://example.com/cat.png)\n- two",
  "image by reference": "![Cat][cat]\n\n[cat]: https://example.com/cat.png",
  "HTML with attributes": "<b class=\"x\">z</b> <a href=\"https://example.com\">https://example.com</a>",
  "HTML tags left open": "one <b> two </i> three <span> four <u> five",
  "HTML in a list": "- one\n\n  <div>x</div>\n\n- two",
  "HTML comment that never closes": "<!-- a note",
  "one word footnote": "A claim[^1].\n\n[^1]: Source",
  "formatting in a heading": "## **Bold** and `code` and [link](https://example.com)",
  "line break in a heading": "# one<br>two",
  "formats within formats": "**bold *both* ~~all~~** and *it **both***",
  "code in bold": "**bold `code` more**",
  "formats next to signs": "**a**b, (*c*), \"**d**\"",
  "links with signs": "[a](https://example.com/a_(b)) [c](<https://example.com/a b>) [d](https://example.com \"Say \\\"x\\\"\")",
  "quote going on without a sign": "> one\ntwo",
  "quote with code": "> ```\n> a\n>\n> b\n> ```",
  "text underlined with signs": "a\\\n\\===",
  "hard spaces": "one\n\n&nbsp;\n\n&nbsp;\n\ntwo",
  "backslashes": "C:\\Users\\name and \\\\server\\share",
  "table in a numbered list": "1. Shopping\n\n   | Item | N |\n   | --- | --- |\n   | Milk | 2 |\n2. next",
  "numbered list with links by reference": "1. see [t][a] and ![i][a]\n2. two\n\n[a]: https://example.com",
  "tasks with links by reference": "- [ ] see [t][a]\n- [x] two\n\n[a]: https://example.com",
  "numbered list three levels deep, by four spaces": "1. one\n    - two\n        - three\n            - four\n2. five",
  "tasks three levels deep, by four spaces": "- [ ] one\n    - [ ] two\n        - [x] three\n- [x] four",
  "tasks in a numbered list": "1. one\n   - [ ] two\n   - [x] three\n2. four",
  "numbered list with code first": "1. one\n2. ```js\n   a();\n   ```\n3. three",
  "numbered list with HTML": "1. one\n\n   <div>\n   <b>x</b>\n   </div>\n2. two",
  "numbered list with an empty item": "1. one\n2.\n3. three",
  "numbered list from 0": "0. zero\n1. one",
  "lists with other signs one after another": "1. a\n2. b\n\n1) c\n2) d\n\n+ e\n+ f\n\n- g",
  "list with far-apart items": "- one\n\n\n- two",
  "definition given twice": "[a] and [b]\n\n[a]: https://example.com/1\n[a]: https://example.com/2\n\n[b]: https://example.com/3\n\n[A]: https://example.com/4",
  "definitions in a quote and a list": "[a] and [b]\n\n> [a]: https://example.com/1\n\n- one\n\n  [b]: https://example.com/2",
  "quote going on without a sign, with a list": "> a\n> - b\nlazy\n>\n> c",
  "heading that ends in signs": "## C \\#\n\n## F \\##",
  "address at a line's end": "go https://example.com/a_b_c?x=1&y=2",
  "emoji and other scripts": "🧪 日本語 naïve :smile:",
};

// Kinds whose block is written in another way when it is edited itself, as the apps then show it.
const SHOWN_AS: Record<string, string> = {
  "inline HTML": KINDS["inline HTML"]!.replace("<b>b</b>", "**b**"),
  "HTML line break": "one  \ntwo",
};

// ── Helpers ──────────────────────────────────────────────────────────────────

// Where the text of each of the editor's blocks ends.
function text_ends(editor: Editor): number[] {
  const ends: number[] = [];
  editor.state.doc.descendants((node, position) => { if (node.isTextblock) ends.push(position + node.nodeSize - 1); });
  return ends;
}

// Types one letter at the end of the block at this place and takes it away again, which writes that block anew.
function type_in_block({ editor }: OpenEditor, block: number): void {
  act(() => {
    const end = text_ends(editor)[block]!;
    editor.view.dispatch(editor.state.tr.insertText("x", end));
    editor.view.dispatch(editor.state.tr.delete(end, end + 1));
  });
}

// What the apps show for this Markdown: its words, formats and addresses, leaving out how far apart they stand.
function shown(markdown: string): string {
  const page = document.createElement("div");
  page.innerHTML = markdown_html(markdown);
  return page.innerHTML.replace(/<\/?p>|&nbsp;/g, " ").replace(/\s+/g, " ").replace(/ ?(<[^>]+>|&[lg]t;) ?/g, "$1").trim();
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe.each(Object.entries(KINDS))("%s", (name, markdown) => {
  test("is kept to the letter through an edit elsewhere", () => {
    const value = `Above\n\n${markdown}`;

    const opened = open_editor(value);

    type_in_block(opened, 0);

    expect(opened.saved()).toBe(name === "code that never closes" ? `${value}\n\`\`\`` : value);
  });

  test("keeps its content when it is edited itself, and is the same when it is opened again", () => {
    const value = `Above\n\n${markdown}\n\nBelow`;
    const allowed = [markdown, SHOWN_AS[name] ?? markdown].map((each) => shown(`Above\n\n${each}\n\nBelow`));
    const opened = open_editor(value);

    for (const block of text_ends(opened.editor).keys()) {
      opened.reopen(value);
      type_in_block(opened, block);
      const [markdown_now, shape_now] = [opened.saved()!, shape(opened.editor)];

      expect(allowed, markdown_now).toContain(shown(markdown_now));
      expect(shape_reopened(opened, markdown_now), markdown_now).toEqual(shape_now);
    }
  });
});
