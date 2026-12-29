// Markdown written as text, with no page needed, so a server or a database upgrade can use it too.

// Three backticks, or one more than the longest run of them in the text, so the text can never close its own fence.
export function code_fence(text: string): string {
  const longest_run = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest_run + 1));
}

// Text as a fenced code block, shown exactly as written, Markdown signs and all.
export function as_code_block(text: string, language = ""): string {
  const fence = code_fence(text);
  return `${fence}${language}\n${text}\n${fence}`;
}

// ── Tasks ────────────────────────────────────────────────────────────────────

const task_line = /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+\[)[ xX]\][ \t](.*)/;

// The text's task lines, such as "- [ ] Milk", in order, leaving out those inside fenced code: where each box's mark is and what follows it.
export function task_marks(text: string): { at: number; label: string }[] {
  const marks: { at: number; label: string }[] = [];
  let fence: string | null = null;
  let start = 0;
  for (const line of text.split("\n")) {
    const run = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      if (run && run[0] === fence[0] && run.length >= fence.length && line.trim() === run) fence = null;
    } else if (run) fence = run;
    else {
      const task = task_line.exec(line);
      if (task) marks.push({ at: start + task[1]!.length, label: task[2]!.trim() });
    }
    start += line.length + 1;
  }
  return marks;
}

// The text with one task ticked or not: the one at its place, or, once the text changed, the only one of its label; null when it is gone.
export function set_task(text: string, place: number, label: string, done: boolean): string | null {
  const marks = task_marks(text);
  const alike = marks.filter((mark) => mark.label === label);
  const mark = marks[place]?.label === label ? marks[place] : alike.length === 1 ? alike[0] : undefined;
  return mark ? `${text.slice(0, mark.at)}${done ? "x" : " "}${text.slice(mark.at + 1)}` : null;
}

// ── Joining ──────────────────────────────────────────────────────────────────

const list_line = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;

// The text with more at its end: a blank line between, or none where a list goes on.
export function append_markdown(text: string, added: string): string {
  const before = text.trimEnd();
  const after = added.trim();
  if (before === "" || after === "") return before || after;
  const last_line = before.slice(before.lastIndexOf("\n") + 1);
  return `${before}${list_line.test(last_line) && list_line.test(after) ? "\n" : "\n\n"}${after}`;
}

// ── Plain text ───────────────────────────────────────────────────────────────

// Strips Markdown syntax so a snippet reads as plain single-line text.
export function plain_text(markdown: string): string {
  return markdown
    .replace(/^ {0,3}(```|~~~).*$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^ {0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
