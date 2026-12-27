// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { registered_shortcuts, use_listed_shortcuts, use_shortcuts } from "../src/web/react/shortcuts.ts";
import { ShortcutsRow, shortcut_groups, use_shortcuts_window } from "../src/web/react/shortcuts_window.tsx";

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
