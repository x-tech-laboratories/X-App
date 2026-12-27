// The catalogue a page's words come from: `i18n`, whose keys are the English text in the code, with ICU placeholders and
// plurals. It stands apart from `i18n.ts`, so that only a page that shows its words loads Lingui and the ICU parser.

// ── Imports ──────────────────────────────────────────────────────────────────

import { I18n, type MessageDescriptor, type MessageOptions, type Messages, type Values } from "@lingui/core";
import { compileMessageOrThrow, type CompiledMessage } from "@lingui/message-utils/compileMessage";

// ── Reading a message ────────────────────────────────────────────────────────

const choice_types = new Set(["plural", "selectordinal", "select"]);

// Refuses a plural or select without `other`, which has no text for the values its cases do not name.
function require_other_cases(message: CompiledMessage): void {
  for (const token of message) {
    if (typeof token === "string" || !choice_types.has(token[1] ?? "")) continue;
    const cases = token[2] as Record<string, CompiledMessage | number | undefined>;
    if (!Object.hasOwn(cases, "other")) throw new Error(`the ${token[1]} of {${token[0]}} has no "other" case`);
    for (const inner of Object.values(cases)) if (Array.isArray(inner)) require_other_cases(inner);
  }
}

// A message ready to be filled in, its plain text passed through `map_text`; throws on one that is not valid.
export function compile_message(message: string, map_text?: (text: string) => string): CompiledMessage {
  const compiled = compileMessageOrThrow(message, map_text);
  require_other_cases(compiled);
  return compiled;
}

const compiled_messages = new Map<string, CompiledMessage>();

// Each message is read once and kept, since a page asks for the same ones on every draw.
function compile_once(message: string): CompiledMessage {
  const kept = compiled_messages.get(message);
  if (kept !== undefined) return kept;
  const compiled = compile_message(message);
  compiled_messages.set(message, compiled);
  return compiled;
}

// ── The catalogue ────────────────────────────────────────────────────────────

// Every host has a console, though the shared sources are typed without one.
declare const console: { error: (...words: unknown[]) => void };

const complained_about = new Set<string>();

function complain_once(language: string, key: string, error: unknown): void {
  const subject = `${language}: ${key}`;
  if (complained_about.has(subject)) return;
  complained_about.add(subject);
  console.error(`The message "${key}" cannot be shown in "${language}":`, error);
}

// Lingui's catalogue, where a message that cannot be read or filled in never throws into a page that is drawing.
class MessageCatalogue extends I18n {
  readonly #english: I18n | null;

  constructor(messages: Record<string, Messages>, english: I18n | null) {
    super({ locale: "en", messages });
    this.#english = english;
    this.setMessagesCompiler(compile_once);
  }

  // A translation that fails gives way to the English, and English that fails is shown as it is written.
  override _(asked: MessageDescriptor | string | null | undefined, given_values?: Values, options?: MessageOptions): string {
    // A lookup such as `names[kind]` can come up empty, and shows no text.
    if (asked === undefined || asked === null) {
      complain_once(this.locale, String(asked), new Error("no message was given"));
      return "";
    }
    const { id, message, values }: MessageDescriptor = typeof asked === "string" ? { id: asked, ...options, values: given_values } : { ...asked, values: asked.values ?? given_values };
    try {
      return super._(id, values, { ...options, message });
    } catch (error) {
      complain_once(this.locale, id, error);
      return this.#english ? this.#english._(id, values, { ...options, message }) : (message ?? id);
    }
  }
}

// The one catalogue a program reads; a message the active language lacks reads as its English.
export const i18n: I18n = new MessageCatalogue({ en: {} }, new MessageCatalogue({ en: {} }, null));
