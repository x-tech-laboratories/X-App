// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CatalogueFormats } from "../src/app/define.ts";
import type { PageApi } from "../src/app/protocol.ts";
import { format_rows, picked_file, report_text, TransferRows } from "../src/app/web/catalogue_rows.tsx";
import { set_page_api } from "../src/app/web/page.ts";
import { SettingsView, type AppPages } from "../src/app/web/settings_page.tsx";
import { Dialogs } from "../src/web/react/dialog.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";
import { zip_text_files } from "../src/zip.ts";
import { sample_app } from "./app/sample_app.ts";

afterEach(cleanup);

// ============================================================================
// Helpers
// ============================================================================

const json = { id: "json", label: "JSON", description: "One file holding everything.", extensions: ["json"], media_type: "application/json" };
const csv = { id: "csv", label: "CSV", extensions: ["csv", "zip"], media_type: "text/csv" };
const notes: CatalogueFormats = { catalogue: "notes", label: "Notes", tables: ["notes"], exports: [json, { ...csv, extensions: ["csv"] }], imports: [json, csv] };

function fake_calls(more: Record<string, unknown> = {}) {
  const calls = {
    get_settings: vi.fn(async () => ({})),
    list_transfer_formats: vi.fn(async () => [notes, { ...notes, catalogue: "tags", label: "Tags", tables: ["tags"] }]),
    export_catalogue: vi.fn(async () => ({ name: "x-sample-notes-2026-12-19.json", media_type: "application/json", text: "{}" })),
    get_import_preview: vi.fn(async () => ({ added: 2, unchanged: 1, differing: [] })),
    import_catalogue: vi.fn(async () => ({ added: 2, updated: 0, unchanged: 1, kept: 0 })),
    ...more,
  };
  set_page_api({ host: "web", calls: calls as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
  return calls;
}

function pick(label: string, name: string, content: string | Uint8Array): void {
  const file = new File([content as BlobPart], name);
  fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
}

const ics = { id: "ics", label: "iCalendar", extensions: ["ics"], media_type: "text/calendar" };
const row = () => render(<><TransferRows catalogues={[notes]} /><Dialogs /><Toasts /></>);

// ============================================================================
// Helpers of the row
// ============================================================================

describe("picked files", () => {
  it("carries text as text and a zip as base64", () => {
    expect(picked_file("notes.csv", new TextEncoder().encode("id,title"))).toEqual({ name: "notes.csv", media_type: "", text: "id,title" });
    const zipped = picked_file("notes.zip", zip_text_files({ "notes.csv": "id" }));
    expect(zipped.text).toBeUndefined();
    expect(atob(zipped.base64!).startsWith("PK")).toBe(true);
  });

  it("makes one row of a format that exports and imports, and a row of one that does only one", () => {
    const rows = format_rows({ ...notes, exports: [...notes.exports, ics] });
    expect(rows.map((each) => [each.id, Boolean(each.exports), Boolean(each.imports)])).toEqual([["json", true, true], ["csv", true, true], ["ics", true, false]]);
    expect(rows[0]!.description).toBe("One file holding everything.");
  });

  it("says what an import did", () => {
    expect(report_text({ added: 1, updated: 2, unchanged: 5, kept: 1 })).toBe("1 row added, 2 rows updated, 1 row kept as they were. A backup was made first.");
    expect(report_text({ added: 0, updated: 0, unchanged: 5, kept: 0 })).toBe("Nothing new: 5 rows already kept.");
  });
});

// ============================================================================
// Row
// ============================================================================

describe("a catalogue's row", () => {
  it("exports in each format the host offers", async () => {
    const calls = fake_calls();
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    row();
    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    await waitFor(() => expect(calls.export_catalogue).toHaveBeenCalledWith("notes", "csv"));
    expect(screen.getByRole("button", { name: "Export JSON" })).toBeTruthy();
    expect(screen.getByText("One file holding everything.")).toBeTruthy();
  });

  it("shows a format that only exports without Import…, and asks which data when there are several catalogues", () => {
    fake_calls();
    const tags = { ...notes, catalogue: "tags", label: "Tags", exports: [json, ics], imports: [json] };
    render(<TransferRows catalogues={[notes, tags]} />);
    expect(screen.queryByText("iCalendar")).toBeNull();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Data" })).getByRole("radio", { name: "Tags" }));
    expect(screen.getByRole("button", { name: "Export iCalendar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Import iCalendar" })).toBeNull();
    expect(screen.queryByText("CSV")).toBeNull();
  });

  it("imports a file with nothing differing at once, and says what it did", async () => {
    const calls = fake_calls();
    row();
    pick("CSV file to import", "notes.csv", "id,title\r\nn1,Milk\r\n");
    await waitFor(() => expect(calls.import_catalogue).toHaveBeenCalledWith("notes", "csv", { name: "notes.csv", media_type: "", text: "id,title\r\nn1,Milk\r\n" }, undefined));
    expect(await screen.findByText("2 rows added. A backup was made first.")).toBeTruthy();
  });

  it("asks which side to keep where rows differ, and writes nothing on Cancel", async () => {
    const differing = [
      { table: "notes", key: "n1", title: "Oat milk", fields: [{ column: "title", mine: "Oat milk", theirs: "Milk" }] },
      { table: "notes", key: "n2", title: "Eggs", fields: [{ column: "title", mine: "Eggs", theirs: "" }] },
    ];
    const calls = fake_calls({ get_import_preview: vi.fn(async () => ({ added: 0, unchanged: 3, differing })) });
    row();
    pick("JSON file to import", "notes.json", "{}");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("2 rows in the file differ from what is kept here. 0 rows are new and 3 rows are the same.")).toBeTruthy();
    expect(within(dialog).getByRole("rowheader", { name: "Oat milk" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(calls.import_catalogue).not.toHaveBeenCalled();

    pick("JSON file to import", "notes.json", "{}");
    const again = await screen.findByRole("dialog");
    fireEvent.click(within(within(again).getByRole("radiogroup", { name: "Keep for Eggs" })).getByRole("radio", { name: "Take the file's" }));
    fireEvent.click(within(again).getByRole("button", { name: "Import" }));
    await waitFor(() => expect(calls.import_catalogue).toHaveBeenCalledWith("notes", "json", expect.objectContaining({ name: "notes.json" }), { "notes/n1": "mine", "notes/n2": "theirs" }));
  });

  it("takes one side for every row", async () => {
    const differing = [{ table: "notes", key: "n1", title: "Oat milk", fields: [{ column: "title", mine: "Oat milk", theirs: "Milk" }] }];
    const calls = fake_calls({ get_import_preview: vi.fn(async () => ({ added: 0, unchanged: 0, differing })) });
    row();
    pick("JSON file to import", "notes.json", "{}");
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(within(dialog).getByRole("radiogroup", { name: "For every row" })).getByRole("radio", { name: "Take the file's" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Import" }));
    await waitFor(() => expect(calls.import_catalogue).toHaveBeenCalledWith("notes", "json", expect.anything(), "theirs"));
  });

  it("shows why a file was refused", async () => {
    const calls = fake_calls({ get_import_preview: vi.fn(async () => { throw new Error("That file was not made by X-Sample."); }) });
    row();
    pick("JSON file to import", "notes.json", "{}");
    expect(await screen.findByText("That file was not made by X-Sample.")).toBeTruthy();
    expect(calls.import_catalogue).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Settings
// ============================================================================

describe("catalogues in Settings", () => {
  const pages: AppPages = { app: sample_app, pages: [{ id: "notes", label: "Notes", view: () => null }] };

  it("has one Import and export section: a row per format, then the settings file", async () => {
    fake_calls();
    render(<SettingsView pages={pages} />);
    await screen.findByRole("button", { name: "Export JSON" });
    expect(screen.getAllByRole("heading", { name: "Import and export" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Import/ }).map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["Import JSON", "Import CSV", "Import…"]);
  });

  it("shows only the settings file on a host too old to list catalogues", async () => {
    fake_calls({ list_transfer_formats: undefined });
    render(<SettingsView pages={pages} />);
    expect(await screen.findByText("Settings file")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Export JSON" })).toBeNull();
  });
});
