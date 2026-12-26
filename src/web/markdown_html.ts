// Markdown as HTML with no page needed, so a daemon can draw it too: raw HTML shows as text and only web links are links.
// It runs on marked, which reads headings, lists, tables, code, quotes, rules, emphasis and links.

// ── Imports ──────────────────────────────────────────────────────────────────

import { Marked, type Tokens } from "marked";

// ── Drawing ──────────────────────────────────────────────────────────────────

const LINK_SCHEMES = ["http://", "https://"];

export const escape_html = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const renderer = {
  // Raw HTML in the text shows as written.
  html({ text }: Tokens.HTML | Tokens.Tag): string {
    return escape_html(text);
  },
  // Only web links become links; another scheme shows as its text and address.
  link(this: { parser: { parseInline(tokens: Tokens.Generic[]): string } }, { href, title, tokens }: Tokens.Link): string {
    const text = this.parser.parseInline(tokens);
    if (!LINK_SCHEMES.some((scheme) => href.startsWith(scheme))) return `${text} (${escape_html(href)})`;
    const title_part = title ? ` title="${escape_html(title)}"` : "";
    return `<a href="${escape_html(href)}"${title_part} target="_blank" rel="noreferrer">${text}</a>`;
  },
};

const marked = new Marked({ gfm: true, breaks: true, renderer });

// The whole text as HTML, not sanitized: render_markdown does that before a page shows it.
export function markdown_html(text: string): string {
  return marked.parse(text, { async: false });
}

// ── Parts ────────────────────────────────────────────────────────────────────

// Where no picture can be shown, its words stand for it.
const wordy = new Marked({ gfm: true, breaks: true, renderer: { ...renderer, image: ({ text }: Tokens.Image) => escape_html(text) } });

// The text's blocks, for a place that lays them out itself, such as a phone's home screen.
export const markdown_blocks = (text: string): Tokens.Generic[] => wordy.lexer(text);

// The words inside a block as HTML, pictures as their words.
export const inline_html = (tokens: Tokens.Generic[]): string => wordy.Parser.parseInline(tokens, wordy.defaults);

