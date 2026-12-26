// Markdown drawn as safe HTML on marked and DOMPurify: raw HTML shows as text, only web links are clickable, and they open in a new tab.
// markdown_html writes the HTML with marked; DOMPurify drops anything a model might slip in.

import DOMPurify from "dompurify";
import { useLayoutEffect, useMemo, useRef } from "react";
import { cx } from "../dom.ts";
import { escape_html, markdown_html } from "../markdown_html.ts";
import { at_bottom } from "./following.tsx";

export { escape_html };

// Markdown as sanitized HTML, ready for innerHTML.
export function render_markdown(text: string): string {
  return DOMPurify.sanitize(markdown_html(text), { USE_PROFILES: { html: true }, ADD_ATTR: ["target"] });
}

interface MarkdownProps {
  text: string;
  class_name?: string;
  // Keeps the newest text in view as it streams in, unless the reader has scrolled up.
  follow?: boolean;
}

export function Markdown({ text, class_name, follow = false }: MarkdownProps) {
  const box = useRef<HTMLDivElement>(null);
  const html = useMemo(() => render_markdown(text), [text]);
  const following = follow && (box.current === null || at_bottom(box.current));

  useLayoutEffect(() => {
    if (following && box.current !== null) box.current.scrollTop = box.current.scrollHeight;
  }, [html]);

  // oxlint-disable-next-line react/no-danger -- render_markdown sanitizes with DOMPurify
  return <div ref={box} className={cx("markdown", class_name)} dangerouslySetInnerHTML={{ __html: html }} />;
}
