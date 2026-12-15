// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ItemChange } from "../src/app/item_history.ts";
import type { PageApi } from "../src/app/protocol.ts";
import { HistoryButton, HistoryView } from "../src/app/web/item_history.tsx";
import { set_page_api } from "../src/app/web/page.ts";
import { Dialogs } from "../src/web/react/dialog.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";

afterEach(() => cleanup());

// ============================================================================
// Helpers
// ============================================================================

function change(id: string, kind: ItemChange["change"], item_name: string, changed_at: string): ItemChange {
  return { id, kind: "recipe", kind_label: "Recipe", item_id: "r1", item_name, summary: "2 ingredients", changed_at, change: kind, origin: id === "v3" ? "elsewhere" : "here" };
}

const versions = [change("v3", "deleted", "Leek soup", "2026-11-12T10:00:00Z"), change("v2", "edited", "Leek soup", "2026-11-11T10:00:00Z"), change("v1", "created", "Soup", "2026-11-10T10:00:00Z")];

function page_with_history() {
  const calls = {
    list_recent_changes: vi.fn(async (limit: number) => versions.slice(0, limit)),
    list_item_history: vi.fn(async () => versions),
    restore_item_version: vi.fn(async () => undefined),
  };
  set_page_api({ host: "desktop", calls: calls as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
  return calls;
}

// ============================================================================
// History
// ============================================================================

describe("history on the page", () => {
  it("titles the page History, or the app's own name for it", async () => {
    page_with_history();
    const { rerender } = render(<HistoryView />);
    expect(await screen.findByRole("heading", { name: "History" })).toBeTruthy();
    rerender(<HistoryView title="Playlist history" />);
    expect(screen.getByRole("heading", { name: "Playlist history" })).toBeTruthy();
  });

  it("lists the latest changes and brings a deleted item back after asking", async () => {
    const calls = page_with_history();
    render(<><HistoryView subtitle="Every recipe's changes." /><Dialogs /><Toasts /></>);

    const table = await screen.findByRole("table", { name: "Latest changes" });
    expect(within(table).getAllByText("Recipe").length).toBe(3);
    expect(within(table).getByText("On another device")).toBeTruthy();
    expect(screen.getByText("Every recipe's changes.")).toBeTruthy();
    fireEvent.click(within(table).getByRole("button", { name: "Bring back" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Bring back" }));

    await waitFor(() => expect(calls.restore_item_version).toHaveBeenCalledWith("recipe", "v3"));
    expect(await screen.findByText("Leek soup is back as it was")).toBeTruthy();
  });

  it("opens one item's versions from its button, offering only the ones before how it is now", async () => {
    const calls = page_with_history();
    calls.list_item_history.mockResolvedValue(versions.slice(1));
    render(<><HistoryButton kind="recipe" item_id="r1" name="Leek soup" /><Dialogs /></>);

    fireEvent.click(screen.getByRole("button", { name: "History of Leek soup" }));
    const table = await screen.findByRole("table", { name: "History of Leek soup" });

    expect(calls.list_item_history).toHaveBeenCalledWith("recipe", "r1");
    expect(within(table).getAllByRole("button", { name: "Restore" })).toHaveLength(1);
  });
});
