// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { memo, useState } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { i18n } from "../src/message_catalogue.ts";
import { use_language } from "../src/web/react/language.ts";
import { registered_shortcuts, use_listed_shortcuts, use_shortcuts } from "../src/web/react/shortcuts.ts";
import { ShortcutsRow, shortcut_groups, use_shortcuts_window } from "../src/web/react/shortcuts_window.tsx";
import { made_up, messages_in, speak_english, speak_made_up_language, untouched_text } from "./helpers/messages.ts";

afterEach(cleanup);

// ============================================================================
// What it lists
// ============================================================================

describe("shortcut groups", () => {
  it("puts keys that do the same on one row, under the group each names", () => {
    const groups = shortcut_groups([
      { keys: "mod+k", label: "Search" },
      { keys: "mod+b", label: "Bold", group: "Writing" },
      { keys: "/", label: "Search" },
      { keys: "/", label: "Search" },
    ], false);
    expect(groups).toEqual([
      { name: "General", rows: [{ label: "Search", keys: ["Ctrl+K", "/"] }] },
      { name: "Writing", rows: [{ label: "Bold", keys: ["Ctrl+B"] }] },
    ]);
  });

  it("still lists a shortcut nobody described, each on its own row", () => {
    const [general] = shortcut_groups([{ keys: "n" }, { keys: "x" }], false);
    expect(general!.rows.map(({ label }) => label)).toEqual(["No description (N)", "No description (X)"]);
  });
});

// ============================================================================
// The window
// ============================================================================

function Editor() {
  use_listed_shortcuts([{ keys: "mod+b", label: "Bold", group: "Writing" }]);
  return <textarea aria-label="Note" />;
}

function Page() {
  const [editing, set_editing] = useState(true);
  const shortcuts = use_shortcuts_window();
  use_shortcuts([{ keys: "n", label: "New note", run: () => set_editing(false) }]);
  return <><ShortcutsRow on_open={shortcuts.open} />{editing && <Editor />}{shortcuts.window}</>;
}

describe("the shortcuts window", () => {
  it("opens from its row with every shortcut on the page, and closes", () => {
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    const window_shown = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    for (const text of ["New note", "Bold", "Writing", "Show keyboard shortcuts", "Ctrl+/"]) expect(within(window_shown).getByText(text)).toBeTruthy();

    fireEvent.click(within(window_shown).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens with ? outside text, and with Ctrl+/ while typing too", () => {
    render(<Page />);
    const note = screen.getByRole("textbox", { name: "Note" });
    fireEvent.keyDown(note, { key: "?", shiftKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(note, { key: "/", ctrlKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(document.body, { key: "?", shiftKey: true });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("forgets the shortcuts of what left the page", () => {
    render(<Page />);
    fireEvent.keyDown(document.body, { key: "n" });
    expect(registered_shortcuts().map(({ label }) => label)).not.toContain("Bold");
    cleanup();
    expect(registered_shortcuts()).toEqual([]);
  });
});

// ============================================================================
// In another language
// ============================================================================

const source = join(import.meta.dirname, "../src/web/react/shortcuts_window.tsx");

const RowDrawnOnce = memo(function RowDrawnOnce() {
  return <ShortcutsRow on_open={() => {}} />;
});

// Stands after the window on the page, so it registers its label after the window has drawn.
function ToolbarAfterWindow() {
  use_language();
  use_listed_shortcuts([{ keys: ",", label: i18n._("Close") }]);
  return null;
}

function TranslatedPage({ labels }: { labels?: { close: string } }) {
  const shortcuts = use_shortcuts_window(labels);
  use_listed_shortcuts([{ keys: "mod+k", label: made_up("Search") }, { keys: "/", label: made_up("Search") }, { keys: "." }]);
  return <><ShortcutsRow on_open={shortcuts.open} />{shortcuts.window}<ToolbarAfterWindow /></>;
}

describe("the shortcuts window in another language", () => {
  let messages: Record<string, string> = {};

  beforeAll(async () => {
    messages = await messages_in([source]);
  });

  afterEach(speak_english);

  it("leaves no text untouched", () => {
    speak_made_up_language(messages);
    render(<TranslatedPage />);
    fireEvent.click(screen.getByRole("button", { name: made_up("Keyboard shortcuts") }));

    expect(screen.getByText(`${made_up("No description")} (.)`)).toBeTruthy();
    expect(untouched_text(document.body)).toEqual([]);
  });

  it("is caught when a message is missing from the catalogue", () => {
    const { General: _left_out, ...others } = messages;
    speak_made_up_language(others);
    render(<TranslatedPage />);
    fireEvent.click(screen.getByRole("button", { name: made_up("Keyboard shortcuts") }));

    expect(untouched_text(document.body)).toEqual(["General"]);
  });

  it("changes language while it is open, with the labels the page registered", () => {
    render(<TranslatedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
    expect(screen.getByText("Show keyboard shortcuts")).toBeTruthy();

    act(() => speak_made_up_language(messages));
    expect(untouched_text(document.body)).toEqual([]);
    expect(screen.getAllByText(made_up("Close"))).toHaveLength(2);

    act(speak_english);
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    expect(screen.getByText("Show keyboard shortcuts")).toBeTruthy();
  });

  it("takes in messages that arrive later for the language it is already in", () => {
    act(() => i18n.loadAndActivate({ locale: "es", messages: {} }));
    render(<TranslatedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));

    act(() => i18n.load("es", { "Keyboard shortcuts": "Atajos de teclado", Close: "Cerrar" }));

    expect(within(screen.getByRole("dialog", { name: "Atajos de teclado" })).getAllByText("Cerrar")).toHaveLength(2);
  });

  it("changes language under a parent that does not draw again", () => {
    render(<RowDrawnOnce />);

    act(() => speak_made_up_language(messages));

    expect(screen.getByRole("button", { name: made_up("Keyboard shortcuts") })).toBeTruthy();
  });

  it("keeps an app's own label over the catalogue's", () => {
    speak_made_up_language(messages);
    render(<TranslatedPage labels={{ close: "Done" }} />);
    fireEvent.click(screen.getByRole("button", { name: made_up("Keyboard shortcuts") }));

    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  });

  it("is drawn in the language on a server", () => {
    speak_made_up_language(messages);

    expect(renderToString(<ShortcutsRow on_open={() => {}} />)).toContain(made_up("Keyboard shortcuts"));
  });
});
