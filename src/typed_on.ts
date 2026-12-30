// A save that nobody is typing for, such as another try: the page names the texts its words were typed on by their hash,
// and the store saves them only over one of those, so they never replace a text they were not typed on. Each text typed
// has an id of its own, by which the store knows a save it has made already.

import { text_hash } from "./text_index.ts";

// ── Refusals ─────────────────────────────────────────────────────────────────

const refusal_words = "has changed since these words were typed";

// Thrown by the store; 409 is what a server answers with. It names the present text by its hash, in its words, since they are all that reaches every page.
export function changed_since_typed(label: string, present_text: string): Error {
  return Object.assign(new Error(`${label} ${refusal_words} (now ${text_hash(present_text)}).`), { statusCode: 409 });
}

export function is_changed_since_typed(error: unknown): boolean {
  return error instanceof Error && error.message.includes(refusal_words);
}

// The hash of the text the words were refused over, or null when the error is another.
export function refused_over(error: unknown): string | null {
  return is_changed_since_typed(error) ? (/\(now ([\da-f]+)\)/.exec((error as Error).message)?.[1] ?? null) : null;
}

// Whether a server older than typed_on refused it by name, so it cannot tell what the words would replace.
export function is_typed_on_unknown(error: unknown): boolean {
  return error instanceof Error && /unknown argument\b.*\btyped_on\b/.test(error.message);
}
