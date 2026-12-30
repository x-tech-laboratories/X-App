// How the rich text editor reads and writes Markdown without losing any: a block or a list item nobody edited is written back as it was read,
// and what the editor cannot format, such as a picture or HTML, stands in the text as its source.

import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import { Extension, Mark, Node, type AnyExtension, type Editor, type JSONContent, type MarkdownToken } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";

// ── Kept source ──────────────────────────────────────────────────────────────

const KEPT_TEXT = "keptMarkdown";
const KEPT_BLOCK = "keptMarkdownBlock";
const PLAIN_TAGS: Record<string, string> = { b: "bold", strong: "bold", i: "italic", em: "italic", s: "strike", del: "strike", strike: "strike" };

const plain_element = `<(${Object.keys(PLAIN_TAGS).join("|")})>([\\s\\S]+?)</\\1>`;
// What is read by the tokenizer below, in this order: an entity, a comment, an element whose inside is not Markdown, a tag, a footnote's or an alert's mark, and a tick box.
const kept_inline = [
  "&(?!(?:amp|lt|gt|quot);)(?:#\\d+|#x[\\da-f]+|[a-z][a-z\\d]*);",
  "<!--[\\s\\S]*?-->",
  "<(a|code|kbd|pre|script|style)\\b[^>]*>[\\s\\S]*?</\\3>",
  "<(?!u>[\\s\\S]*</u>|br\\s*/?>)/?[a-z][\\w-]*(?:\\s[^<>]*)?/?>",
  "\\[[\\^!][^\\]\\s]+\\](?!\\()",
  "\\[[ x]\\](?=\\s)",
].join("|");
const kept_anywhere = new RegExp(`${plain_element}|${kept_inline}`, "i");
const kept_here = new RegExp(`^(?:${plain_element}|${kept_inline})`, "i");

const kept_text = (source: string): JSONContent => ({ type: "text", text: source, marks: [{ type: KEPT_TEXT }] });
const kept_block = (source: string): JSONContent => ({ type: KEPT_BLOCK, content: source ? [{ type: "text", text: source }] : [] });

// The character an entity such as &copy; stands for.
const entity_character = (entity: string): string => new DOMParser().parseFromString(entity, "text/html").body.textContent ?? entity;

// Markdown inside a text that the editor cannot format; it can be edited as the source it is.
const KeptText = Mark.create({
  name: KEPT_TEXT,
  code: true,
  inclusive: false,
  // An address inside the source is part of it, not a link that pasting may make of it.
  excludes: "link",
  // Read before Tiptap's own inline code, which would take the same element.
  parseHTML: () => [{ tag: "code[data-kept]", priority: 60 }],
  renderHTML: () => ["code", { "data-kept": "" }, 0],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content ?? []),
  markdownTokenName: KEPT_TEXT,
  markdownTokenizer: {
    name: KEPT_TEXT,
    level: "inline",
    start: (source) => source.search(kept_anywhere),
    tokenize(source, tokens, lexer) {
      const [raw, plain_tag, inside] = kept_here.exec(source) ?? [];
      // A line of nothing but a hard space is how Tiptap writes an empty line.
      if (raw === undefined || (raw === "&nbsp;" && source === raw && tokens.length === 0)) return undefined;
      if (plain_tag) return { type: KEPT_TEXT, raw, mark: PLAIN_TAGS[plain_tag.toLowerCase()], tokens: lexer.inlineTokens(inside!) };
      return { type: KEPT_TEXT, raw };
    },
  },
  parseMarkdown: (token, helpers) => {
    if (token["mark"]) return helpers.applyMark(token["mark"] as string, helpers.parseInline(token.tokens ?? []));
    const source = token.raw ?? "";
    return source.startsWith("&") ? helpers.createTextNode(entity_character(source)) : kept_text(source);
  },
});

// A whole block of Markdown that the editor cannot format, such as HTML; it can be edited as the source it is.
const KeptBlock = Node.create({
  name: KEPT_BLOCK,
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  parseHTML: () => [{ tag: "pre[data-kept]", preserveWhitespace: "full", priority: 60 }],
  renderHTML: () => ["pre", { "data-kept": "" }, ["code", 0]],
  renderMarkdown: (node, helpers) => helpers.renderChildren(node.content ?? []),
});

// Reads one kind of Markdown token as its source.
const keeps_token = (token_name: string, keep: (source: string) => JSONContent): AnyExtension =>
  Extension.create({ name: `kept_${token_name}`, markdownTokenName: token_name, parseMarkdown: (token) => keep((token.raw ?? "").trimEnd()) });

// ── Paragraphs, headings and breaks ──────────────────────────────────────────

const starts_like_a_block = /^( {0,3})(?:(\d{1,9})([.)])(?=\s|$)|(?=(?:[-+]|#{1,6})(?:\s|$)|(?:- *){2,}$|=+ *$))/gm;

// A plain line starting like a list, a heading or a rule, such as "1986. A good year", written so that it is read as text again.
const escape_line_starts = (text: string): string => text.replace(starts_like_a_block, (_all, spaces: string, digits?: string, sign?: string) => `${spaces}${digits ?? ""}\\${sign ?? ""}`);

// Tiptap writes an address with a space or a bracket, and a title with a quote, so that the link breaks.
const link_markdown = (text: string, { href = "", title }: { href?: string; title?: string | null }): string =>
  `[${text}](${/[\s()]/.test(href) ? `<${href}>` : href}${title ? ` "${title.replace(/["\\]/g, "\\$&")}"` : ""})`;

// Tiptap reads numbered and task lists in ways of its own, which differ from what the apps show, so read_list below reads them.
const read_below = { markdownTokenizer: null as never };

const adjusted: Record<string, (extension: AnyExtension) => AnyExtension> = {
  paragraph: (extension) => extension.extend({
    parseMarkdown(token, helpers) {
      // Tiptap would put a picture that stands alone outside any paragraph.
      if (token.tokens?.length === 1 && token.tokens[0]!.type === "image") return helpers.createNode("paragraph", undefined, helpers.parseInline(token.tokens));
      return this.parent!(token, helpers);
    },
    renderMarkdown(node, helpers, context) {
      return escape_line_starts(this.parent!(node, helpers, context));
    },
  }),
  hardBreak: (extension) => extension.extend({
    // A heading or a cell has only one line in Markdown.
    renderMarkdown: (_node, _helpers, context) => context.parentType === "paragraph" ? "  \n" : "<br>",
  }),
  heading: (extension) => extension.extend({
    // Number signs at a heading's end would be read as part of its own sign.
    renderMarkdown(node, helpers, context) {
      return this.parent!(node, helpers, context).replace(/(\s)(#+)$/, "$1\\$2");
    },
  }),
  orderedList: (extension) => extension.extend(read_below),
  link: (extension) => extension.extend({
    parseMarkdown(token, helpers) {
      // A link around a picture is kept whole.
      const is_kept = helpers.parseInline(token.tokens ?? []).some(({ marks }) => marks?.some(({ type }) => type === KEPT_TEXT));
      return is_kept ? kept_text(token.raw ?? "") : this.parent!(token, helpers);
    },
    renderMarkdown: (node, helpers) => link_markdown(helpers.renderChildren(node.content ?? []), node.attrs ?? {}),
  }),
};

// Tiptap's basic formats, all six headings included.
const BasicFormats = StarterKit.extend({
  addExtensions() {
    return this.parent!().map((extension) => adjusted[extension.name]?.(extension) ?? extension);
  },
}).configure({
  heading: { levels: [1, 2, 3, 4, 5, 6] },
  codeBlock: false,
  link: { openOnClick: true, autolink: true, protocols: ["http", "https"], isAllowedUri: (url) => /^https?:\/\//.test(url), HTMLAttributes: { target: "_blank", rel: "noreferrer" } },
});

export const MARKDOWN_FORMATS: AnyExtension[] = [
  BasicFormats,
  TaskList.extend(read_below),
  TaskItem.configure({ nested: true }),
  KeptText,
  KeptBlock,
  keeps_token("image", kept_text),
  keeps_token("html", kept_block),
  keeps_token("def", kept_block),
];

// ── Origins ──────────────────────────────────────────────────────────────────

// Where an unchanged block or list item came from: its Markdown, the blank lines above it, what stood there, and its place among its neighbours.
interface Origin {
  source: string;
  gap: string;
  above: ProseMirrorNode | null;
  index: number;
  // Only of a list item: what stands between it and the next one.
  gap_below?: string;
}

// Editing replaces a node by a new one, so a node found here is unchanged.
const origins = new WeakMap<ProseMirrorNode, Origin>();

const is_list = (node: ProseMirrorNode | null): boolean => node?.type.name.endsWith("List") ?? false;
const is_empty_line = (node: ProseMirrorNode | null): boolean => node?.type.name === "paragraph" && node.childCount === 0;

// ── Reading ──────────────────────────────────────────────────────────────────

type Token = MarkdownToken & { type: string; raw: string };

interface Reader {
  schema: Schema;
  lex: (text: string) => Token[];
  // One block's content, links to addresses defined elsewhere in the text included.
  parse: (source: string) => JSONContent[];
  // Finds the definition of a link's address at a text's start, such as "[one]: https://example.com".
  definition: RegExp;
}

interface ReadBlock {
  node: ProseMirrorNode;
  source: string;
  gap: string;
}

// The blank lines above a block, the block, and what ends its last line.
const around = /^((?:[ \t]*\n)*)([\s\S]*?)(\n\s*|)$/;

// The text's blocks with their exact Markdown, and whether they add up to all of it.
function split_blocks({ lex, definition }: Reader, text: string): { tokens: Token[]; is_whole: boolean } {
  const read = lex(text);
  const tokens: Token[] = [];
  let at = 0;

  const add = (token: Token) => {
    tokens.push(token);
    at += token.raw.length;
  };
  // The parser leaves out a second definition of the same link without a word.
  const add_left_out = (token?: Token) => {
    while (token?.type !== "def" || !text.startsWith(token.raw, at)) {
      const left_out = definition.exec(text.slice(at))?.[0];
      if (!left_out) return;
      add({ type: "def", raw: left_out });
    }
  };
  // The parser spells some quotes anew, so such a block ends where the next one begins.
  const exact = (token: Token, next?: Token): Token | undefined => {
    const end_after = (from: number): number => (next ? text.indexOf(next.raw, from) : from <= at ? text.length : -1);
    for (let end = end_after(at); end > at; end = end_after(end + 1)) {
      const [only, ...others] = lex(text.slice(at, end));
      if (only?.type === token.type && only.text === token.text && others.length === 0) return { ...token, raw: text.slice(at, end) };
    }
    return undefined;
  };

  for (const [index, token] of read.entries()) {
    add_left_out(token);
    const found = text.startsWith(token.raw, at) ? token : exact(token, read[index + 1]);
    if (!found) return { tokens: [...tokens, ...read.slice(index)], is_whole: false };
    add(found);
  }
  add_left_out();
  return { tokens, is_whole: at === text.length };
}

// The blank lines between two blocks as one gap per line the editor shows empty, and the gap that is left.
function split_gap(gap: string, place: "start" | "between" | "end"): string[] {
  const line_ends = gap.split("\n").length - 1;
  const empty_lines = Math.max(0, Math.floor(line_ends / 2) - (place === "between" ? 1 : 0));
  const gaps: string[] = [];
  let rest = gap;
  for (let index = 0; index < empty_lines; index += 1) {
    const cut = place === "start" && index === 0 ? "" : /^[^\n]*\n[^\n]*\n/.exec(rest)![0];
    gaps.push(cut);
    rest = rest.slice(cut.length);
  }
  return [...gaps, rest];
}

// One list item: a task when it begins with a box, and always with a line of text first, as the editor needs.
function read_item(reader: Reader, token: Token, is_numbered: boolean): ProseMirrorNode {
  const { nodes } = reader.schema;
  const text = `${token["task"] ? `[${token["checked"] ? "x" : " "}] ` : ""}${token.text ?? ""}`;
  const box = is_numbered ? null : /^\[([ x])\](?:[ \t]+|(?=\n)|$)/i.exec(text);
  const blocks = read_blocks(reader, text.slice(box?.[0].length ?? 0).trimEnd(), true);
  if (blocks[0]!.type.name !== "paragraph") blocks.unshift(nodes["paragraph"]!.create());
  return box ? nodes["taskItem"]!.create({ checked: box[1] !== " " }, blocks) : nodes["listItem"]!.create(null, blocks);
}

// One list of Markdown as the editor's lists: tasks and other items that follow each other are lists of their own.
function read_list(reader: Reader, token: Token, source: string): ReadBlock[] {
  const { nodes } = reader.schema;
  const is_numbered = Boolean(token["ordered"]);
  const items = token["items"] as Token[];
  const is_whole = items.map((item) => item.raw).join("").trimEnd() === source.trimEnd();
  const lists: { items: ProseMirrorNode[]; source: string; gap: string; rest: string }[] = [];

  for (const item of items) {
    const [, , item_source, rest] = around.exec(item.raw)!;
    const node = read_item(reader, item, is_numbered);
    let list = lists.at(-1);
    if (list?.items[0]!.type !== node.type) {
      list = { items: [], source: "", gap: list?.rest ?? "", rest: "" };
      lists.push(list);
    }
    if (is_whole) origins.set(node, { source: item_source!, gap: list!.rest, above: list!.items.at(-1) ?? null, index: list!.items.length, gap_below: rest! });
    list!.items.push(node);
    list!.source += list!.rest + item_source!;
    list!.rest = rest!;
  }

  return lists.map((list) => {
    const type = is_numbered ? "orderedList" : list.items[0]!.type.name === "taskItem" ? "taskList" : "bulletList";
    const node = nodes[type]!.create(is_numbered ? { start: Number(token["start"]) } : null, list.items);
    return { node, source: list.source, gap: list.gap };
  });
}

// Markdown as the editor's blocks, each remembering its own source; at the ends of a list item or a quote, blank lines show nothing.
function read_blocks(reader: Reader, text: string, is_inside = false): ProseMirrorNode[] {
  const { schema, lex, parse } = reader;
  const { tokens, is_whole } = split_blocks(reader, text);
  const blocks: ProseMirrorNode[] = [];
  let gap = "";

  const add = ({ node, source, gap }: ReadBlock) => {
    origins.set(node, { source, gap, above: blocks.at(-1) ?? null, index: blocks.length });
    blocks.push(node);
  };
  const add_empty_lines = (place: "start" | "between" | "end"): string => {
    const gaps = is_inside && place !== "between" ? [gap] : split_gap(gap, place);
    for (const each of gaps.slice(0, -1)) add({ node: schema.nodes["paragraph"]!.create(), source: "", gap: each });
    return gaps.at(-1)!;
  };
  const read = (token: Token, source: string, gap: string): ReadBlock[] => {
    try {
      let found: ReadBlock[] = [];
      if (token.type === "list") found = read_list(reader, token, source).map((list, index) => (index === 0 ? { ...list, gap } : list));
      else if (token.type === "blockquote") found = [{ node: schema.nodes["blockquote"]!.create(null, read_blocks(reader, token.text ?? "", true)), source, gap }];
      else if (token.type !== "def") found = parse(source).map((each) => ({ node: schema.nodeFromJSON(each), source, gap }));
      schema.topNodeType.create(null, found.map(({ node }) => node)).check();
      if (token.type === "list" || found.length === 1) return found;
    } catch { /* what cannot be shown stands as its source, below */ }
    return [{ node: schema.nodeFromJSON(kept_block(source)), source, gap }];
  };

  for (const token of tokens) {
    const [, blank_lines, source, rest] = around.exec(token.raw)!;
    if (token.type === "space" || !source) {
      gap += token.raw;
      continue;
    }
    gap += blank_lines;
    const found = read(token, source, add_empty_lines(blocks.length === 0 ? "start" : "between"));
    // Code whose fence never closes would take in what is written below it, so it is written anew.
    const is_open = token.type === "code" && lex(`${source}\n\nend`).at(-1)!.type === "code";
    if (is_whole && !is_open) found.forEach(add);
    else blocks.push(...found.map(({ node }) => node));
    gap = rest!;
  }
  add_empty_lines("end");
  return blocks.length > 0 ? blocks : [schema.nodes["paragraph"]!.create()];
}

export function read_markdown(editor: Editor, markdown: string): Fragment {
  const manager = editor.markdown!;
  const { instance } = manager;
  const text = markdown.replace(/\r\n?/g, "\n");
  const lex = (source: string): Token[] => instance.lexer(source) as Token[];
  const definitions: string[] = [];
  void instance.walkTokens(instance.lexer(text), (token) => { if (token.type === "def") definitions.push(token.raw.trim()); });
  // The definitions are read below the block that may use one, and then left out.
  const parse = (source: string): JSONContent[] => {
    if (definitions.length === 0 || !source.includes("[")) return manager.parse(source).content ?? [];
    return (manager.parse([source, ...definitions].join("\n\n")).content ?? []).slice(0, -definitions.length);
  };
  return Fragment.from(read_blocks({ schema: editor.schema, lex, parse, definition: instance.Lexer.rules.block.gfm.def }, text));
}

// ── Writing ──────────────────────────────────────────────────────────────────

const item_marker = /^( {0,3})(?:([-+*])|(\d{1,9})([.)]))(?=\s|$)/;

// The sign of a list's items: a bullet, or what follows a number.
const sign_of = (source = ""): string | undefined => {
  const [, , bullet, , after_number] = item_marker.exec(source) ?? [];
  return bullet ?? after_number;
};
const other_sign = (sign: string): string => ({ "-": "*", ".": ")", ")": "." })[sign] ?? "-";

const indented = (text: string, width: number): string => text.replace(/\n(?=[^\n])/g, `\n${" ".repeat(width)}`);

// Code as it stands, or an address in plain text.
const code_or_address = /(`+)[\s\S]*?\1|(^|\s)https?:\/\/\S+/g;

// An address that is not a link yet, such as one just typed, without the signs that would become part of it.
const with_plain_addresses = (text: string): string =>
  text.replace(code_or_address, (found, ticks?: string) => (ticks ? found : found.replace(/\\([_~])/g, "$1").replaceAll("&amp;", "&")));

// A block that holds text and no other blocks.
function write_text_block(editor: Editor, node: ProseMirrorNode, parent: ProseMirrorNode, above: ProseMirrorNode | null): string {
  if (is_empty_line(node)) return parent.type.name !== "doc" || is_empty_line(above) ? "&nbsp;" : "";
  const content = node.toJSON() as JSONContent;
  const text = editor.markdown!.renderNodes([content], { type: parent.type.name, content: [content] });
  return node.type.spec.code ? text : with_plain_addresses(text);
}

function write_item(editor: Editor, node: ProseMirrorNode, marker: string): string {
  const box = node.type.name === "taskItem" ? `[${node.attrs["checked"] ? "x" : " "}] ` : "";
  const start = `${marker} ${box}`;
  const width = marker.length + 1;
  if (!is_empty_line(node.firstChild)) return start + indented(write_blocks(editor, node), width);
  // Behind a marker alone, a space would make it plain text.
  if (node.childCount === 1) return box ? start : marker;
  const blocks = write_blocks(editor, node, 1);
  if (node.child(1).type.name === "paragraph") return `${start}&nbsp;${indented(`\n\n${blocks}`, width)}`;
  // An item that begins with a block has it right behind its marker, or below its box; a rule of dashes there would be read as one with the marker.
  return box ? start.trimEnd() + indented(`\n${blocks}`, width) : start + indented(blocks.replace(/^---/, "***"), width);
}

// The list's items under one sign, which differs from that of a list right above it, or the two would be read as one.
function write_list(editor: Editor, node: ProseMirrorNode, sign_above?: string): { text: string; sign: string } {
  const is_numbered = node.type.name === "orderedList";
  const signs = is_numbered ? ".)" : "-+*";
  const origin_of = (item: ProseMirrorNode): Origin | undefined => {
    const origin = origins.get(item);
    return signs.includes(sign_of(origin?.source) ?? " ") ? origin : undefined;
  };
  const known = node.children.map(origin_of).filter((origin) => origin !== undefined);
  const own_sign = sign_of(known[0]?.source) ?? signs[0]!;
  const sign = own_sign === sign_above ? other_sign(own_sign) : own_sign;
  const indent = item_marker.exec(known[0]?.source ?? "")?.[1] ?? "";
  const usual_gap = known.find(({ above }) => above !== null)?.gap ?? known.find(({ gap_below }) => gap_below)?.gap_below ?? "\n";
  const { start: first_number } = node.attrs as { start?: number };
  const start = Number.isInteger(first_number) && first_number! >= 0 ? first_number! : 1;
  let text = "";

  node.forEach((item, _offset, index) => {
    const origin = origin_of(item);
    const [old_marker = "", old_indent = "", , old_number] = item_marker.exec(origin?.source ?? "") ?? [];
    const keeps_number = origin?.index === index && (index > 0 || Number(old_number) === start);
    const marker = is_numbered ? `${keeps_number ? old_number : start + index}${sign}` : sign;
    const above = index > 0 ? node.child(index - 1) : null;
    if (above) text += origin?.above === above ? origin.gap : origin_of(above)?.gap_below || usual_gap;
    // Under a marker of the same width, the lines below it stay where they belong.
    if (origin && old_marker.length === old_indent.length + marker.length) text += old_indent + marker + origin.source.slice(old_marker.length);
    else text += write_item(editor, item, indent + marker);
  });
  return { text, sign };
}

// The gap above a block that has none of its own: a single line end in a list item, where a blank line would spread the list out.
function usual_gap_above(node: ProseMirrorNode, parent: ProseMirrorNode, above: ProseMirrorNode): string {
  const is_unnumbered = (each: ProseMirrorNode): boolean => is_list(each) && each.type.name !== "orderedList";
  if (is_unnumbered(node) && is_unnumbered(above) && node.type !== above.type) return "\n";
  if (!parent.type.name.endsWith("Item") || above.type.name !== "paragraph" || is_empty_line(above)) return "\n\n";
  // Text goes on over a list that begins with an empty item or with another number than 1.
  if (is_list(node)) return (node.attrs["start"] ?? 1) === 1 && !is_empty_line(node.firstChild!.firstChild) ? "\n" : "\n\n";
  return ["codeBlock", "table", "blockquote"].includes(node.type.name) ? "\n" : "\n\n";
}

// What stands in a document, a quote or a list item, from this child on.
function write_blocks(editor: Editor, parent: ProseMirrorNode, from = 0): string {
  let markdown = "";
  let above: ProseMirrorNode | null = null;
  // The last list and its sign, until something other than an empty line follows it.
  let list_above: { node: ProseMirrorNode; sign: string } | null = null;

  for (let index = from; index < parent.childCount; index += 1) {
    const node = parent.child(index);
    const origin = origins.get(node);
    const is_unmoved = origin?.above === above;
    const sign_above: string | undefined = list_above?.node.type === node.type ? list_above.sign : undefined;
    // A list of the same sign, or indented code, would become part of the list above it.
    const joins_list = list_above !== null && (is_list(node) ? sign_above === sign_of(origin?.source) : /^\s/.test(origin?.source ?? ""));

    let text = origin?.source ?? "";
    let sign = sign_of(text);
    if (!origin || joins_list) {
      if (is_list(node)) ({ text, sign } = write_list(editor, node, sign_above));
      else if (node.type.name === "blockquote") text = write_blocks(editor, node).replace(/^(?=.)/gm, "> ").replace(/^$/gm, ">");
      else text = write_text_block(editor, node, parent, above);
    }

    // The gap stays as it was above a block that was only edited, and wherever it holds a blank line.
    const is_same_place = above !== null && origin?.above?.type === above.type && !is_empty_line(above) && above.type.name !== KEPT_BLOCK;
    if (above) markdown += origin && (is_unmoved || is_same_place || /\n.*\n/.test(origin.gap)) ? origin.gap : usual_gap_above(node, parent, above);
    else if (origin && is_unmoved && from === 0) markdown += origin.gap;
    markdown += text;
    if (is_list(node)) list_above = { node, sign: sign! };
    else if (!is_empty_line(node)) list_above = null;
    above = node;
  }
  return markdown;
}

// The editor's text as Markdown, an emptied one as an empty string.
export function write_markdown(editor: Editor, document: ProseMirrorNode): string {
  const markdown = write_blocks(editor, document);
  return /^(?:&nbsp;|\s)*$/.test(markdown) ? "" : markdown.trimEnd();
}
