// RichText opened in a test page, with what a person does to it as single calls.

import type { Editor, JSONContent } from "@tiptap/react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { RichText } from "../../src/web/react/rich_text.tsx";
import "../../src/web/react/test_stubs.ts";

export function open_editor(value: string) {
  const on_change = vi.fn<(markdown: string) => void>();
  const { rerender } = render(<RichText label="Notes" value={value} on_change={on_change} />);
  const box = screen.getByRole("textbox", { name: "Notes" });
  const { editor } = box as unknown as { editor: Editor };
  const show = (next: string) => { rerender(<RichText label="Notes" value={next} on_change={on_change} />); };
  // Where these words end in the text.
  const end_of = (words: string): number => {
    let end = -1;
    editor.state.doc.descendants((node, position) => { if (end < 0 && node.isText && node.text!.includes(words)) end = position + node.text!.indexOf(words) + words.length; });
    if (end < 0) throw new Error(`"${words}" is not in the text`);
    return end;
  };
  return {
    box,
    editor,
    on_change,
    end_of,
    show,
    // Another text in between makes the editor read a text it holds already.
    reopen: (next: string) => { show(""); show(next); },
    saved: () => on_change.mock.lastCall?.[0],
    caret_after: (words: string) => act(() => { editor.commands.setTextSelection(end_of(words)); }),
    type: (words: string) => act(() => { editor.view.dispatch(editor.state.tr.insertText(words)); }),
    press: (key: string, held = {}) => act(() => { fireEvent.keyDown(box, { key, ...held }); }),
    paste_html: (html: string) => act(() => { editor.view.pasteHTML(html, new Event("paste") as ClipboardEvent); }),
    paste_text: (text: string) => act(() => { editor.view.pasteText(text, new Event("paste") as ClipboardEvent); }),
  };
}

export type OpenEditor = ReturnType<typeof open_editor>;

const shape_of = ({ type, text, attrs = {}, marks = [], content = [] }: JSONContent): string => {
  // A table's first row is its headings once it is read again.
  const name = type === "tableHeader" ? "tableCell" : type;
  const facts = [attrs["level"], attrs["checked"], attrs["language"], type === "orderedList" ? attrs["start"] : null].filter((fact) => fact !== null && fact !== undefined && fact !== "");
  const formats = marks.map((mark) => `${mark.type}${mark.attrs?.["href"] ?? ""}`).sort();
  return text === undefined ? `${name}(${facts.join()})[${content.map(shape_of).join(" ")}]` : `${formats.join()}${JSON.stringify(text)}`;
};

// What the editor holds, block by block, leaving out empty lines at the end, spaces at a line's end and how columns are aligned.
export function shape(editor: Editor): string[] {
  const blocks = (editor.getJSON().content ?? []).map(shape_of).map((block) => block.replace(/ +(?="(?: hardBreak|\]))/g, ""));
  while (blocks.at(-1) === "paragraph()[]") blocks.pop();
  return blocks;
}

// What the editor holds for this Markdown when it reads it anew.
export function shape_reopened({ editor, reopen }: OpenEditor, markdown: string): string[] {
  reopen(markdown);
  return shape(editor);
}
