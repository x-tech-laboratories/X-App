// A made-up language for tests: it is made from the English messages Lingui's extractor finds in the sources, so text
// that is not in the catalogue, or that the extractor cannot see, stays plain English and is found on the page.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extractFromFileWithBabel } from "@lingui/cli/api";

import { compile_message, i18n } from "../../src/message_catalogue.ts";

// ── The messages in the sources ──────────────────────────────────────────────

type ExtractorContext = Parameters<typeof extractFromFileWithBabel>[3];

// All the extractor reads of a Lingui config: where a <Trans> component would come from.
const extractor_context = { linguiConfig: { runtimeConfigModule: { Trans: ["@lingui/react", "Trans"] } } } as unknown as ExtractorContext;

// Every message the files ask the catalogue for, as its English text by its key.
export async function messages_in(files: readonly string[]): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const file of files) {
    const plugins: ("typescript" | "jsx")[] = file.endsWith(".tsx") ? ["typescript", "jsx"] : ["typescript"];
    await extractFromFileWithBabel(file, readFileSync(file, "utf8"), ({ id, message }) => void (found[id] = message ?? id), extractor_context, { plugins }, true);
  }
  return found;
}

// The source files under a folder that may ask for a message; every form the extractor finds has `i18n` or Lingui in it.
export function files_with_messages(folder: string): string[] {
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file)).map((file) => join(folder, file));
  return files.filter((file) => /i18n|@lingui\//.test(readFileSync(file, "utf8")));
}

// ── The made-up language ─────────────────────────────────────────────────────

const accents: Record<string, string> = { a: "á", e: "é", i: "í", o: "ó", u: "ú", c: "ç", n: "ñ", A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú", C: "Ç", N: "Ñ" };

// Text as the made-up language writes it, such as "⟦Çlósé⟧" for "Close".
export function made_up(text: string): string {
  return `⟦${text.replace(/[a-z]/gi, (letter) => accents[letter] ?? letter)}⟧`;
}

// Turns the catalogue to the made-up language, holding the given messages; one that is not valid ICU throws.
export function speak_made_up_language(messages: Record<string, string>): void {
  const translations = Object.entries(messages).map(([key, english]) => [key, compile_message(english, made_up)]);
  i18n.loadAndActivate({ locale: "en-XA", messages: Object.fromEntries(translations) });
}

export function speak_english(): void {
  i18n.activate("en");
}

// ── Text left untouched ──────────────────────────────────────────────────────

const spoken_attributes = ["aria-label", "aria-description", "aria-placeholder", "aria-roledescription", "aria-valuetext", "title", "placeholder", "alt"];

// The words an element shows or has read out through its attributes.
function words_in_attributes(element: Element): string[] {
  const names = [...spoken_attributes];
  if (element.matches("optgroup, option")) names.push("label");
  if (element.matches("input[type=button], input[type=submit], input[type=reset]")) names.push("value");
  return names.map((name) => element.getAttribute(name) ?? "");
}

// The words under an element with letters outside the made-up language, names of keys left out; give it the whole body.
export function untouched_text(root: Element): string[] {
  const shown: string[] = [];
  for (const element of [root, ...root.querySelectorAll("*")]) {
    if (element.closest("kbd")) continue;
    shown.push(...words_in_attributes(element));
    for (const child of element.childNodes) if (child.nodeType === Node.TEXT_NODE) shown.push(child.textContent ?? "");
  }
  return shown.filter((text) => /\p{L}/u.test(text.replace(/⟦[^⟧]*⟧/g, "")));
}
