// A rich text field on Tiptap that reads and writes Markdown, with a formatting toolbar in Halon markup.
// Tiptap is headless, so the toolbar and look come from Halon, and its Markdown extension keeps the stored text plain for agents, search and sync.

import { CodeBlock } from "@tiptap/extension-code-block";
import { Markdown } from "@tiptap/markdown";
import type { Fragment } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { EditorContent, useEditor, useEditorState, type Editor, type JSONContent } from "@tiptap/react";
import { Placeholder } from "@tiptap/extensions";
import { useEffect, useRef, type ReactNode } from "react";
import { cx } from "../dom.ts";
import { as_code_block } from "../markdown_text.ts";
import { MARKDOWN_FORMATS, read_markdown, write_markdown } from "./rich_text_markdown.ts";
import { add_column, add_row, in_table, remove_column, remove_row, TABLE_FORMATS } from "./rich_text_tables.ts";
import { describe_keys, use_listed_shortcuts, type ListedShortcut } from "./shortcuts.ts";

// ── Toolbar ──────────────────────────────────────────────────────────────────

interface Format {
  label: string;
  glyph: ReactNode;
  // What Tiptap binds to the same action.
  keys: string;
  active: (editor: Editor) => boolean;
  run: (editor: Editor) => void;
}

const FORMATS: Format[] = [
  { label: "Bold", glyph: <b>B</b>, keys: "mod+b", active: (editor) => editor.isActive("bold"), run: (editor) => editor.chain().focus().toggleBold().run() },
  { label: "Italic", glyph: <i>I</i>, keys: "mod+i", active: (editor) => editor.isActive("italic"), run: (editor) => editor.chain().focus().toggleItalic().run() },
  { label: "Strikethrough", glyph: <s>S</s>, keys: "mod+shift+s", active: (editor) => editor.isActive("strike"), run: (editor) => editor.chain().focus().toggleStrike().run() },
  { label: "Inline code", glyph: "`", keys: "mod+e", active: (editor) => editor.isActive("code"), run: (editor) => editor.chain().focus().toggleCode().run() },
  { label: "Heading", glyph: "H", keys: "mod+alt+2", active: (editor) => editor.isActive("heading"), run: (editor) => editor.chain().focus().toggleHeading({ level: 2 }).run() },
  { label: "Bulleted list", glyph: "•", keys: "mod+shift+8", active: (editor) => editor.isActive("bulletList"), run: (editor) => editor.chain().focus().toggleBulletList().run() },
  { label: "Numbered list", glyph: "1.", keys: "mod+shift+7", active: (editor) => editor.isActive("orderedList"), run: (editor) => editor.chain().focus().toggleOrderedList().run() },
  { label: "Checklist", glyph: "☑", keys: "mod+shift+9", active: (editor) => editor.isActive("taskList"), run: (editor) => editor.chain().focus().toggleTaskList().run() },
  { label: "Quote", glyph: "❝", keys: "mod+shift+b", active: (editor) => editor.isActive("blockquote"), run: (editor) => editor.chain().focus().toggleBlockquote().run() },
  { label: "Code block", glyph: "{}", keys: "mod+alt+c", active: (editor) => editor.isActive("codeBlock"), run: (editor) => editor.chain().focus().toggleCodeBlock().run() },
];

// Shown only while the caret is in a table.
const TABLE_ACTIONS: { label: string; glyph: ReactNode; run: (editor: Editor) => void }[] = [
  { label: "Add row below", glyph: "+↓", run: add_row },
  { label: "Add column to the right", glyph: "+→", run: add_column },
  { label: "Remove row", glyph: "×↓", run: remove_row },
  { label: "Remove column", glyph: "×→", run: remove_column },
];

const EDITOR_SHORTCUTS: ListedShortcut[] = [
  ...FORMATS.map(({ keys, label }) => ({ keys, label })),
  { keys: "mod+z", label: "Undo" },
  { keys: "mod+shift+z", label: "Redo" },
].map((each) => ({ ...each, group: "Writing" }));

function Toolbar({ editor }: { editor: Editor }) {
  const pressed = useEditorState({ editor, selector: ({ editor }) => FORMATS.map((format) => format.active(editor)) });
  const has_table_actions = useEditorState({ editor, selector: ({ editor }) => in_table(editor) });

  return (
    <div className="rich-text-toolbar" role="toolbar" aria-label="Formatting">
      {FORMATS.map((format, index) => (
        <button
          key={format.label}
          type="button"
          className="icon"
          aria-label={format.label}
          aria-pressed={pressed[index]}
          title={`${format.label} (${describe_keys(format.keys)})`}
          // Keeps the selection in the text while the button is clicked.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => format.run(editor)}
        >
          {format.glyph}
        </button>
      ))}
      {has_table_actions && TABLE_ACTIONS.map(({ label, glyph, run }) => (
        <button
          key={label}
          type="button"
          className="icon"
          aria-label={label}
          title={label}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            run(editor);
            editor.commands.focus();
          }}
        >
          {glyph}
        </button>
      ))}
    </div>
  );
}

// ── Code blocks ──────────────────────────────────────────────────────────────

// Tiptap always fences code with three backticks, which backticks inside the code would close early.
const FencedCodeBlock = CodeBlock.extend({
  renderMarkdown: (node, helpers) => as_code_block(node.content ? helpers.renderChildren(node.content) : "", node.attrs?.language ?? ""),
});

// ── Field ────────────────────────────────────────────────────────────────────

interface RichTextProps {
  // The text as Markdown.
  value: string;
  on_change: (markdown: string) => void;
  // Runs when focus leaves the text, such as to save it.
  on_blur?: () => void;
  // Names the text for screen readers.
  label: string;
  placeholder?: string;
  // Puts the cursor at the end of the text and scrolls to it.
  autofocus?: boolean;
  // Runs once autofocus has scrolled, such as to show something above the text instead.
  on_autofocused?: () => void;
  class_name?: string;
}

// Shows another text with nothing to undo, since the steps before it belong to a text that is gone.
function replace_text(editor: Editor, content: Fragment): void {
  const { state, view } = editor;
  const { doc, selection } = state.tr.replaceWith(0, state.doc.content.size, content);
  view.updateState(EditorState.create({ doc, selection, plugins: state.plugins }));
  // Tells the toolbar that the text changed.
  view.dispatch(view.state.tr.setMeta("addToHistory", false));
}

// Only typing calls on_change, so showing a note never rewrites how its Markdown is spelled, and typing rewrites only the block it is in.
export function RichText({ value, on_change, on_blur, label, placeholder, autofocus = false, on_autofocused, class_name }: RichTextProps) {
  const callbacks = useRef({ on_change, on_blur, on_autofocused });
  callbacks.current = { on_change, on_blur, on_autofocused };
  const last_markdown = useRef(value);

  use_listed_shortcuts(EDITOR_SHORTCUTS);

  const editor = useEditor({
    extensions: [
      ...MARKDOWN_FORMATS,
      ...TABLE_FORMATS,
      FencedCodeBlock,
      Markdown,
      Placeholder.configure({ placeholder: placeholder ?? "" }),
    ],
    onBeforeCreate: ({ editor }) => { editor.options.content = editor.schema.topNodeType.create(null, read_markdown(editor, value)) as unknown as JSONContent; },
    autofocus: autofocus ? "end" : false,
    // Tiptap has asked for its own scroll in the next frame, so this comes right after it.
    onCreate: () => void (autofocus && requestAnimationFrame(() => callbacks.current.on_autofocused?.())),
    // The text never grows wider than its frame, so a wide table scrolls in its own box.
    editorProps: { attributes: { class: "markdown rich-text-body", style: "min-width: 0", role: "textbox", "aria-multiline": "true", "aria-label": label } },
    onUpdate: ({ editor, transaction }) => {
      // The text as it stands, with what the editor's own rules added to the change.
      const markdown = write_markdown(editor, editor.state.doc);
      // A tidy-up Tiptap makes by itself, such as a line after a final code block, leaves the Markdown alone and is not typing.
      if (markdown === write_markdown(editor, transaction.before)) return;
      last_markdown.current = markdown;
      callbacks.current.on_change(markdown);
    },
    onBlur: () => callbacks.current.on_blur?.(),
  });

  // A value from outside, such as another item picked, replaces the text without counting as typing.
  useEffect(() => {
    if (value === last_markdown.current) return;
    last_markdown.current = value;
    replace_text(editor, read_markdown(editor, value));
  }, [editor, value]);

  return (
    <div className={cx("rich-text", class_name)}>
      <Toolbar editor={editor} />
      <EditorContent editor={editor} className="rich-text-frame" />
    </div>
  );
}
