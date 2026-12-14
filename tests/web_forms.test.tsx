// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { day_of_epoch, epoch_of_day } from "../src/dates.ts";
import { day, id_of, json_file, moment, number, step, text } from "../src/api_schemas.ts";
import { DayStepper, use_day } from "../src/web/react/day.tsx";
import { AddNameForm, DialogButtons, FormButtons, use_rename } from "../src/web/react/forms.tsx";
import { LookupPanel } from "../src/web/react/lookup.tsx";
import { confirm_delete, row_actions_column } from "../src/web/react/row_actions.tsx";
import { Dialogs } from "../src/web/react/dialog.tsx";
import { UnitNumber } from "../src/web/react/unit_number.tsx";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

// ============================================================================
// Forms
// ============================================================================

describe("form pieces", () => {
  it("adds a typed name with the button, keeping it typed when adding failed", async () => {
    const on_add = vi.fn(async (name: string) => name !== "Taken");
    render(<AddNameForm label="New program" button="Add Program" on_add={on_add} />);
    const field = screen.getByRole("textbox", { name: "New program" }) as HTMLInputElement;

    expect((screen.getByRole("button", { name: "Add Program" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: " Taken " } });
    fireEvent.submit(field.form!);
    await waitFor(() => expect(on_add).toHaveBeenCalledWith("Taken"));
    expect(field.value).toBe(" Taken ");

    fireEvent.change(field, { target: { value: "Push" } });
    fireEvent.submit(field.form!);
    await waitFor(() => expect(field.value).toBe(""));
  });

  it("renames in place, saving on Enter and nothing on Escape or an unchanged name", () => {
    const save = vi.fn();
    function List() {
      const rename = use_rename<string>(save);
      return rename.renaming === "a" ? rename.field("a", "Arms") : <button onClick={() => rename.start("a")}>Rename</button>;
    }
    render(<List />);

    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Rename Arms" }), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.blur(screen.getByRole("textbox", { name: "Rename Arms" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const field = screen.getByRole("textbox", { name: "Rename Arms" });
    fireEvent.change(field, { target: { value: "Legs" } });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("a", "Legs");
  });

  it("puts Save and Cancel under a form and a dialog", () => {
    const cancel = vi.fn();
    const save = vi.fn();
    render(<><FormButtons can_save={false} on_cancel={cancel} /><DialogButtons on_save={save} on_cancel={cancel} /></>);

    const [form_save, dialog_save] = screen.getAllByRole("button", { name: "Save" }) as HTMLButtonElement[];
    fireEvent.click(dialog_save!);
    for (const button of screen.getAllByRole("button", { name: "Cancel" })) fireEvent.click(button);

    expect(form_save!.disabled).toBe(true);
    expect(save).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledTimes(2);
  });
});

// ============================================================================
// Fields
// ============================================================================

describe("UnitNumber", () => {
  it("shows a stored value in the unit shown and hands back what is typed as stored", () => {
    const on_change = vi.fn();
    render(<UnitNumber label="Weight" value={10} to_shown={(kg) => kg * 2} to_stored={(lb) => lb / 2} unit="lb" on_change={on_change} setting_row />);
    const field = screen.getByRole("textbox", { name: "Weight" }) as HTMLInputElement;

    expect(field.value).toBe("20");
    fireEvent.change(field, { target: { value: "30" } });
    fireEvent.blur(field);

    expect(on_change).toHaveBeenLastCalledWith(15);
  });

  it("shows 0 as an empty field unless asked, in a form row or bare", () => {
    render(<><UnitNumber label="Empty" value={0} on_change={() => undefined} form_row="empty" /><UnitNumber label="Zero" value={0} show_zero bare on_change={() => undefined} /></>);

    expect((screen.getByRole("textbox", { name: "Empty" }) as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("textbox", { name: "Zero" }) as HTMLInputElement).value).toBe("0");
  });
});

describe("use_day", () => {
  it("starts on the day given and keeps a remembered day for the tab's session", () => {
    function Page({ remember }: { remember?: string }) {
      const [shown, set_shown] = use_day({ initial: "2026-11-10", ...(remember ? { remember } : {}) });
      return <><span>{shown}</span><DayStepper day={shown} on_change={set_shown} /><button onClick={() => set_shown("2026-11-12")}>Jump</button></>;
    }
    const { unmount } = render(<Page remember="diary-day" />);
    fireEvent.click(screen.getByRole("button", { name: "Jump" }));
    unmount();

    render(<Page remember="diary-day" />);

    expect(screen.getByText("2026-11-12")).toBeTruthy();
  });
});

// ============================================================================
// Rows
// ============================================================================

describe("row actions", () => {
  it("lays out Edit, the row's own buttons, History, the trailing ones and Delete, each naming the row", () => {
    const edit = vi.fn();
    const remove = vi.fn();
    const column = row_actions_column<{ name: string }>({
      name: (row) => row.name,
      edit,
      buttons: () => <button>Move</button>,
      history: () => <button>History</button>,
      trailing: () => <button>Up</button>,
      remove,
      remove_text: "Remove",
      width: 120,
    });
    render(<>{column.cell({ name: "Oats" })}</>);

    fireEvent.click(screen.getByRole("button", { name: "Edit Oats" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Oats" }));

    expect(screen.getAllByRole("button").map((button) => button.getAttribute("title") ?? button.textContent)).toEqual(["Edit", "Move", "History", "Up", "Remove"]);
    expect(screen.getByRole("button", { name: "Edit Oats" }).className).toBe("icon");
    expect(screen.getByRole("button", { name: "Remove Oats" }).className).toBe("icon danger");
    expect(edit).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
    expect(column.width).toBe(120);
  });

  it("asks before deleting, then runs the call", async () => {
    const run = vi.fn(async () => undefined);
    render(<Dialogs />);

    confirm_delete("Delete Oats?", "It goes for good.", run);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(run).toHaveBeenCalledOnce());
  });
});

// ============================================================================
// Lookup
// ============================================================================

describe("LookupPanel", () => {
  it("lists what a search found, each source's failure, and hands the picked one over", async () => {
    const on_pick = vi.fn();
    const search = vi.fn(async (query: string) => (query === "none" ? { results: [] } : { results: [{ id: 1, name: `${query} bar` }], errors: ["USDA did not answer."] }));
    render(<LookupPanel label="Search foods" results_label="Foods found" search={search} empty_text="Nothing found." key_of={(result) => result.id} row={(result, pick) => <button onClick={pick}>{result.name}</button>} on_pick={on_pick} />);
    const box = screen.getByRole("searchbox", { name: "Search foods" });

    fireEvent.change(box, { target: { value: "oat" } });
    fireEvent.submit(box.closest("form")!);
    const found = await screen.findByRole("button", { name: "oat bar" });
    expect(screen.getByText("USDA did not answer.")).toBeTruthy();
    fireEvent.click(found);

    expect(on_pick).toHaveBeenCalledWith({ id: 1, name: "oat bar" });
    expect(screen.queryByRole("list", { name: "Foods found" })).toBeNull();

    fireEvent.change(box, { target: { value: "none" } });
    fireEvent.submit(box.closest("form")!);
    expect(await screen.findByText("Nothing found.")).toBeTruthy();
  });

  it("says why a search failed in the app's words", async () => {
    render(<LookupPanel label="Search" results_label="Found" search={async () => Promise.reject(new Error("offline"))} failure_text={(reason) => `Could not search: ${reason}`} empty_text="" key_of={() => 1} row={() => null} on_pick={() => undefined} />);
    const box = screen.getByRole("searchbox", { name: "Search" });

    fireEvent.change(box, { target: { value: "oat" } });
    fireEvent.submit(box.closest("form")!);

    expect(await screen.findByText("Could not search: offline")).toBeTruthy();
  });
});

// ============================================================================
// Shapes
// ============================================================================

describe("chart days and call shapes", () => {
  it("turns a day into a chart's seconds and back, in UTC", () => {
    expect(epoch_of_day("2026-11-10")).toBe(Date.UTC(2026, 10, 10) / 1000);
    expect(day_of_epoch(epoch_of_day("2026-11-10"))).toBe("2026-11-10");
  });

  it("describes the arguments many calls share", () => {
    expect(text("A name.")).toEqual({ type: "string", description: "A name." });
    expect(number("Grams.")).toEqual({ type: "number", description: "Grams." });
    expect(id_of("workout").description).toBe("The workout's id, as a list or get call gives it.");
    expect([day.pattern, moment.type, json_file.type, step.enum]).toEqual(["^\\d{4}-\\d{2}-\\d{2}$", "string", "string", [-1, 1]]);
  });
});
