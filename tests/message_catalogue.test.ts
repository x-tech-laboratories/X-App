// @vitest-environment jsdom
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { compile_message, i18n } from "../src/message_catalogue.ts";
import { files_with_messages, made_up, messages_in, untouched_text } from "./helpers/messages.ts";

const rows_by_name = "{count, plural, one {# row} other {# rows}} by {name}";

function speak(locale: string, messages: Record<string, string>): void {
  i18n.loadAndActivate({ locale, messages });
}

afterEach(() => {
  i18n.activate("en");
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

// ============================================================================
// Showing a message
// ============================================================================

describe("the message catalogue", () => {
  it("reads the English in the code with its placeholders and plurals, with no catalogue loaded", () => {
    expect(i18n._("Close")).toBe("Close");
    expect(i18n._(rows_by_name, { count: 1, name: "Sam" })).toBe("1 row by Sam");
    expect(i18n._(rows_by_name, { count: 2000, name: "Sam" })).toBe("2,000 rows by Sam");
  });

  it("follows the active language's own plural forms, and falls back to English for what it lacks", () => {
    speak("pl", { [rows_by_name]: "{name}: {count, plural, one {# wiersz} few {# wiersze} many {# wierszy} other {# wiersza}}", Open: "" });

    expect([1, 3, 5].map((count) => i18n._(rows_by_name, { count, name: "Sam" }))).toEqual(["Sam: 1 wiersz", "Sam: 3 wiersze", "Sam: 5 wierszy"]);
    expect(i18n._("Close")).toBe("Close");
    expect(i18n._("Open")).toBe("Open");
  });

  it("tells two meanings of one word apart by their ids", () => {
    const state = { id: "open.state", message: "Open" };
    expect(i18n._(state)).toBe("Open");

    speak("es", { Open: "Abrir", "open.state": "Abierto" });
    expect([i18n._("Open"), i18n._(state)]).toEqual(["Abrir", "Abierto"]);
  });

  it("takes a brace inside apostrophes as text, and a doubled apostrophe as one beside a placeholder", () => {
    expect(i18n._("The '{name}' folder", { name: "Notes" })).toBe("The {name} folder");
    expect(i18n._("l'{name} d'or", { name: "Notes" })).toBe("l{name} dor");
    expect(i18n._("The ''{name}'' folder", { name: "Notes" })).toBe("The 'Notes' folder");
    expect(i18n._("Don't open {name}", { name: "Notes" })).toBe("Don't open Notes");
  });
});

// ============================================================================
// Messages that cannot be shown
// ============================================================================

describe("a message that cannot be shown", () => {
  let complained = vi.spyOn(console, "error");

  beforeEach(() => {
    complained = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("is refused when a plural or select, nested ones included, has no other case", () => {
    for (const message of ["{n, plural, one {# row}}", "{n, selectordinal, one {#st}}", "{kind, select, note {a note}}", "{n, plural, other {{kind, select, note {a note}}}}"]) {
      expect(() => compile_message(message), message).toThrow('no "other" case');
    }
    expect(() => compile_message(rows_by_name)).not.toThrow();
  });

  it.each([
    ["a plural without other", "{count, plural, one {# fila}} de {name}"],
    ["a brace left open", "{count filas de {name}"],
    ["a number style that does not exist", "{count, number, filas} de {name}"],
  ])("gives way to the English when a translation has %s, and is reported once", (kind, translation) => {
    speak(`es-x-${kind.length}`, { [rows_by_name]: translation });

    expect([1, 3].map((count) => i18n._(rows_by_name, { count, name: "Sam" }))).toEqual(["1 row by Sam", "3 rows by Sam"]);
    expect(complained).toHaveBeenCalledTimes(1);
  });

  it("gives way to the English text of a message with an id of its own", () => {
    speak("es", { "rows.picked": "{count, plural, one {# fila}}" });

    expect(i18n._({ id: "rows.picked", message: "{count, plural, one {# row} other {# rows}}", values: { count: 3 } })).toBe("3 rows");
    expect(i18n.t("rows.picked", { count: 3 }, { message: "{count, plural, one {# row} other {# rows}}" })).toBe("3 rows");
  });

  it("is shown as written when it is the English that fails", () => {
    const without_other = "{n, plural, one {# line}}";

    expect([i18n._("Press { to open"), i18n._("Press { to open")]).toEqual(["Press { to open", "Press { to open"]);
    expect(i18n._(without_other, { n: 3 })).toBe(without_other);
    expect(complained).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, null])("shows no text when the message is %s, and is reported once", (nothing) => {
    const message = nothing as unknown as string;

    expect([i18n._(message), i18n._(message, { count: 1 }), i18n.t(message)]).toEqual(["", "", ""]);
    expect(complained).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// The messages in the sources
// ============================================================================

describe("the messages in the sources", () => {
  it("are all valid", async () => {
    const messages = await messages_in(files_with_messages(join(import.meta.dirname, "..", "src")));

    expect(messages).toHaveProperty(["Keyboard shortcuts"], "Keyboard shortcuts");
    for (const message of Object.values(messages)) expect(() => compile_message(message), message).not.toThrow();
  });

  it("are found in every form the extractor knows, each in a file with no other", async () => {
    const folder = mkdtempSync(join(tmpdir(), "messages-"));
    const forms = {
      "call.ts": 'export const words = () => i18n._("call");',
      "short_call.ts": 'export const words = () => i18n.t("short call");',
      "member.ts": 'export const words = (page) => page.i18n._("member");',
      "marked.ts": 'export const label = /*i18n*/ "marked";',
      "marked_object.ts": 'export const label = /* i18n */ { id: "marked.object", message: "marked object" };',
      "component.tsx": 'import { Trans } from "@lingui/react";\nexport const words = <Trans id="component" />;',
      "none.ts": 'export const label = "none";',
    };
    for (const [file, source] of Object.entries(forms)) writeFileSync(join(folder, file), source);

    const messages = await messages_in(files_with_messages(folder));

    expect(Object.values(messages).toSorted()).toEqual(["call", "component", "marked", "marked object", "member", "short call"]);
  });
});

// ============================================================================
// Text left untouched
// ============================================================================

describe("untouched text", () => {
  it.each([
    ["text", "<p>Plain</p>"],
    ["a button's value", '<input type="submit" value="Plain">'],
    ["what a slider reads out", '<div role="slider" aria-valuetext="Plain"></div>'],
    ["a role's own name", '<div aria-roledescription="Plain"></div>'],
    ["a group of options", '<select><optgroup label="Plain"></optgroup></select>'],
    ["an accessible name", '<button aria-label="Plain"></button>'],
  ])("is found in %s", (_where, html) => {
    document.body.innerHTML = html;
    expect(untouched_text(document.body)).toEqual(["Plain"]);

    document.body.innerHTML = html.replace("Plain", made_up("Plain"));
    expect(untouched_text(document.body)).toEqual([]);
  });

  it("leaves out what a person typed and the names of keys", () => {
    document.body.innerHTML = '<input value="Typed"><kbd>Ctrl</kbd>';
    expect(untouched_text(document.body)).toEqual([]);
  });
});
