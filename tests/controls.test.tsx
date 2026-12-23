// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ColorPicker, CommitInput, DateTimeField, FileButton, is_segmented, NumberField, number_field_chars, PathInput, PeriodStepper, SearchBox, Select, Switch, TreePicker, TreeSelect } from "../src/web/react/controls.tsx";
import type { TreeItem } from "../src/web/tree.ts";

afterEach(cleanup);

// ============================================================================
// Search box
// ============================================================================

describe("SearchBox", () => {
  test("hands on the text once typing pauses, and shows a value cleared from outside", () => {
    vi.useFakeTimers();
    const on_input = vi.fn();
    const { rerender } = render(<SearchBox label="Search" value="" on_input={on_input} auto_focus />);
    const field = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search" });

    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "milk" } });
    expect(on_input).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(on_input).toHaveBeenCalledWith("milk");

    rerender(<SearchBox label="Search" value="milk" on_input={on_input} />);
    expect(field.value).toBe("milk");
    rerender(<SearchBox label="Search" value="" on_input={on_input} />);
    expect(field.value).toBe("");
    vi.useRealTimers();
  });

  test("drops typing not yet handed on when the value is cleared from outside", () => {
    vi.useFakeTimers();
    const on_input = vi.fn();
    const { rerender } = render(<SearchBox label="Search" value="milk" on_input={on_input} />);
    const field = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search" });

    fireEvent.change(field, { target: { value: "milkshake" } });
    rerender(<SearchBox label="Search" value="" on_input={on_input} />);
    vi.advanceTimersByTime(200);

    expect(field.value).toBe("");
    expect(on_input).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  test("submits on Enter without waiting, and clears on Escape, taking a submitted search back", () => {
    vi.useFakeTimers();
    const on_input = vi.fn();
    const on_submit = vi.fn();
    render(<SearchBox label="Search" value="" on_input={on_input} on_submit={on_submit} />);
    const field = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search" });

    fireEvent.change(field, { target: { value: "milk" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(on_input).toHaveBeenCalledWith("milk");
    expect(on_submit).toHaveBeenCalledWith("milk");

    fireEvent.keyDown(field, { key: "Escape" });
    expect(field.value).toBe("");
    expect(on_input).toHaveBeenLastCalledWith("");
    expect(on_submit).toHaveBeenLastCalledWith("");
    expect(on_submit).toHaveBeenCalledTimes(2);

    fireEvent.change(field, { target: { value: "tea" } });
    fireEvent.change(field, { target: { value: "" } });
    vi.advanceTimersByTime(200);
    expect(on_submit).toHaveBeenCalledTimes(2);
    expect(on_input).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  test("with only on_submit, typing hands nothing on until Enter, and an emptied draft submits nothing", () => {
    vi.useFakeTimers();
    const on_submit = vi.fn();
    render(<SearchBox label="Search" value="" on_submit={on_submit} />);
    const field = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search" });

    fireEvent.change(field, { target: { value: "milk" } });
    vi.advanceTimersByTime(500);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(on_submit).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "tea" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(on_submit).toHaveBeenCalledWith("tea");
    expect(on_submit).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  test("shows a submit button as a search form, empties itself after submitting, and lets a paste be taken whole", () => {
    const on_submit = vi.fn();
    const on_paste = vi.fn((text: string) => text.startsWith("https://"));
    render(<SearchBox label="Search" value="" on_submit={on_submit} on_paste={on_paste} submit_label="Search" clear_on_submit />);
    const field = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search" });

    expect(screen.getByRole("search")).toBeTruthy();
    fireEvent.change(field, { target: { value: "milk" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(on_submit).toHaveBeenCalledWith("milk");
    expect(field.value).toBe("");

    fireEvent.paste(field, { clipboardData: { getData: () => "https://example.com/v" } });
    expect(on_paste).toHaveBeenCalledWith("https://example.com/v");
    expect(field.value).toBe("");

    fireEvent.change(field, { target: { value: "" } });
    expect(on_submit).toHaveBeenCalledTimes(1);
  });

  test("offers suggestions for the text so far, and searches one taken with the arrow keys and Enter", async () => {
    const on_submit = vi.fn();
    const suggestions = vi.fn((text: string) => ["cats", "cat videos", "dogs"].filter((each) => each.startsWith(text)));
    render(<SearchBox label="Search" value="" on_submit={on_submit} suggestions={suggestions} clear_on_submit />);
    const field = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search" });

    fireEvent.focus(field);
    expect(await screen.findAllByRole("option")).toHaveLength(3);
    fireEvent.change(field, { target: { value: "cat" } });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });

    expect(on_submit).toHaveBeenCalledWith("cat videos");
    expect(field.value).toBe("");
  });

  test("still searches what was typed on Enter with nothing lit, and takes a suggestion clicked", async () => {
    const on_submit = vi.fn();
    render(<SearchBox label="Search" value="" on_submit={on_submit} suggestions={() => ["cats"]} />);
    const field = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search" });

    fireEvent.change(field, { target: { value: "ca" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(on_submit).toHaveBeenLastCalledWith("ca");

    fireEvent.focus(field);
    fireEvent.mouseDown(await screen.findByRole("option", { name: "cats" }));
    expect(on_submit).toHaveBeenLastCalledWith("cats");
    expect(field.value).toBe("cats");
  });
});

// ============================================================================
// Switch
// ============================================================================

describe("Switch", () => {
  test("is named for screen readers alone by default, its Off and On halves hidden from them", () => {
    const { container } = render(<Switch label="Follow" checked={false} on_change={() => {}} />);

    expect(screen.getByRole("switch", { name: "Follow" })).toBeTruthy();
    expect(container.textContent).toBe("OffOn");
    expect([...container.querySelectorAll("span")].map((half) => half.getAttribute("aria-hidden"))).toEqual(["true", "true"]);
  });

  test("is one button with role switch, Off then On, telling its state by aria-checked", () => {
    const { rerender } = render(<Switch label="Follow" checked={false} on_change={() => {}} />);
    const button = screen.getByRole("switch", { name: "Follow" });

    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("aria-checked")).toBe("false");
    expect([...button.children].map((half) => half.textContent)).toEqual(["Off", "On"]);
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    rerender(<Switch label="Follow" checked on_change={() => {}} />);
    expect(button.getAttribute("aria-checked")).toBe("true");
  });

  test("flips from a click on either half, as a button does for Space and Enter", async () => {
    const on_change = vi.fn();
    const { rerender } = render(<Switch label="Follow" checked={false} on_change={on_change} />);

    fireEvent.click(screen.getByText("Off"));
    expect(on_change).toHaveBeenLastCalledWith(true);
    await waitFor(() => expect(screen.getByRole("switch").getAttribute("aria-busy")).toBe("false"));
    rerender(<Switch label="Follow" checked on_change={on_change} />);
    fireEvent.click(screen.getByText("On"));
    expect(on_change).toHaveBeenLastCalledWith(false);
  });

  test("shows the new state while it saves, keeps its focus, and flips back when the change does not take", async () => {
    let answer: (taken: boolean) => void = () => {};
    const on_change = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    render(<Switch label="Follow" checked={false} on_change={on_change} />);
    const button = screen.getByRole("switch", { name: "Follow" });
    button.focus();

    fireEvent.click(button);
    expect(button.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(on_change).toHaveBeenCalledTimes(1);
    answer(false);
    await waitFor(() => expect(button.getAttribute("aria-checked")).toBe("false"));
  });

  test("is disabled as a whole", () => {
    render(<Switch label="Follow" checked={false} on_change={() => {}} disabled />);

    expect(screen.getByRole("switch", { name: "Follow" }).matches(":disabled")).toBe(true);
  });

  test("shows its label beside it when asked, and a click on the words flips it", () => {
    const on_change = vi.fn();
    render(<Switch label="Shuffle" checked={false} on_change={on_change} show_label />);

    fireEvent.click(screen.getByText("Shuffle"));

    expect(screen.getByRole("switch", { name: "Shuffle" })).toBeTruthy();
    expect(screen.getByText("Shuffle").closest("label")!.className).toBe("check");
    expect(on_change).toHaveBeenCalledWith(true);
  });
});

// ============================================================================
// Choices
// ============================================================================

describe("is_segmented", () => {
  test("takes two or three options as a segmented button and four or more as a select", () => {
    expect([1, 2, 3, 4, 7].map(is_segmented)).toEqual([false, true, true, false, false]);
  });
});

// ============================================================================
// Numbers
// ============================================================================

describe("NumberField's width and zero word", () => {
  test("is as wide as the largest number its range holds, and wide enough for its zero word", () => {
    expect(number_field_chars({ min: 0, max: 60 })).toBe(2);
    expect(number_field_chars({ min: 1, max: 3650 })).toBe(4);
    expect(number_field_chars({ min: 0 })).toBe(4);
    expect(number_field_chars({ min: -100, max: 50 })).toBe(4);
    expect(number_field_chars({ min: 0, max: 10, step: 0.5 })).toBe(4);
    expect(number_field_chars({ min: 0, max: 60, zero_word: "Never" })).toBe(5);
  });

  test("hands its width to the sheet, the same whatever number it holds", () => {
    const { rerender } = render(<NumberField label="Break" bare value={5} min={0} max={240} on_change={() => {}} />);
    const stepper = screen.getByRole("textbox", { name: "Break" }).parentElement!;

    expect(stepper.style.getPropertyValue("--number-chars")).toBe("3");
    rerender(<NumberField label="Break" bare value={120} min={0} max={240} on_change={() => {}} />);
    expect(stepper.style.getPropertyValue("--number-chars")).toBe("3");
  });

  test("shows the zero word at 0, steps up from it to 1, and takes the word or 0 typed", () => {
    const on_change = vi.fn();
    const { rerender } = render(<NumberField label="Break" bare value={0} min={0} max={240} zero_word="Never" on_change={on_change} />);
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Break" });

    expect(field.value).toBe("Never");
    fireEvent.click(screen.getByRole("button", { name: "More break" }));
    expect(on_change).toHaveBeenLastCalledWith(1);
    rerender(<NumberField label="Break" bare value={1} min={0} max={240} zero_word="Never" on_change={on_change} />);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Break" }).value).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Less break" }));
    expect(on_change).toHaveBeenLastCalledWith(0);
    for (const typed of ["never", "0"]) {
      const box = screen.getByRole<HTMLInputElement>("textbox", { name: "Break" });
      fireEvent.change(box, { target: { value: typed } });
      fireEvent.blur(box);
      expect(on_change).toHaveBeenLastCalledWith(0);
    }
  });

  test("marks its unit hidden while the zero word shows, and sizes the whole control by the field", () => {
    const { rerender } = render(<NumberField label="Break" bare value={0} min={0} max={240} unit="minutes" zero_word="Never" on_change={() => {}} />);
    // The joined control holds the stepper, which holds the field.
    const control = screen.getByRole("textbox", { name: "Break" }).parentElement!.parentElement!;

    expect(control.classList.contains("zero-word")).toBe(true);
    expect(screen.getByText("minutes").getAttribute("aria-hidden")).toBe("true");
    expect(control.style.getPropertyValue("--number-chars")).toBe("5");
    rerender(<NumberField label="Break" bare value={5} min={0} max={240} unit="minutes" zero_word="Never" on_change={() => {}} />);
    expect(control.classList.contains("zero-word")).toBe(false);
    expect(screen.getByText("minutes").getAttribute("aria-hidden")).toBeNull();
    expect(control.style.getPropertyValue("--number-chars")).toBe("5");
  });

  test("keeps a select of units at 0", () => {
    render(<NumberField label="Break" bare value={0} min={0} max={240} unit="min" units={["min", "h"]} on_unit_change={() => {}} zero_word="Never" on_change={() => {}} />);

    expect(screen.getByRole("textbox", { name: "Break" }).parentElement!.parentElement!.classList.contains("zero-word")).toBe(false);
    expect(screen.getByRole("combobox", { name: "Break in" })).toBeTruthy();
  });
});

// ============================================================================
// Select
// ============================================================================

describe("Select", () => {
  test("keeps its labelled field by default", () => {
    render(<Select label="Sort" options={[["name", "Name"], ["date", "Date"]]} value="name" on_change={() => {}} />);

    expect(screen.getByLabelText("Sort").closest(".field")).toBeTruthy();
  });

  test("bare, renders only the select, named by its label, and hands back number values", () => {
    const on_change = vi.fn();
    const { container } = render(<Select bare label="Week starts" options={[[0, "Sunday"], [1, "Monday"]]} value={0} on_change={on_change} />);

    fireEvent.change(screen.getByRole("combobox", { name: "Week starts" }), { target: { value: "1" } });

    expect(container.firstElementChild!.tagName).toBe("SELECT");
    expect(on_change).toHaveBeenCalledWith(1);
  });

  test("draws option groups under their headings after the loose options, leaving out empty ones", () => {
    const on_change = vi.fn();
    const groups = [
      { label: "Push", options: [["bench", "Bench Press"], ["dip", "Dip"]] as [string, string][] },
      { label: "Chest", options: [["bench", "Bench Press"]] as [string, string][] },
      { label: "Legs", options: [] },
    ];
    render(<Select bare label="Exercise" options={[["", "Pick an exercise…"]]} groups={groups} value="" on_change={on_change} />);

    const select = screen.getByRole("combobox", { name: "Exercise" });
    expect([...select.querySelectorAll("optgroup")].map((group) => group.label)).toEqual(["Push", "Chest"]);
    expect(screen.getAllByRole("option", { name: "Bench Press" })).toHaveLength(2);
    expect(select.firstElementChild!.textContent).toBe("Pick an exercise…");

    fireEvent.change(select, { target: { value: "dip" } });
    expect(on_change).toHaveBeenCalledWith("dip");
  });

  test("searchable, narrows the options as typed, groups as headings that are never picked, and hands back the value", () => {
    const on_change = vi.fn();
    const groups = [
      { label: "Push", options: [["bench", "Bench Press"], ["dip", "Dip"]] as [string, string][] },
      { label: "Legs", options: [["squat", "Squat"]] as [string, string][] },
      { label: "Empty", options: [] },
    ];
    render(<Select searchable label="Exercise" options={[["", "Pick an exercise…"]]} groups={groups} value="dip" on_change={on_change} />);
    const field = screen.getByRole<HTMLInputElement>("combobox", { name: "Exercise" });

    expect(field.closest(".field")).toBeTruthy();
    expect(field.value).toBe("Push › Dip");
    fireEvent.focus(field);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Pick an exercise…", "Bench Press", "Dip", "Squat"]);
    expect(screen.getByText("Push").className).toBe("tree-picker-heading");
    expect(screen.queryByText("Empty")).toBeNull();
    expect(screen.getByRole("option", { name: "Dip" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.change(field, { target: { value: "legs" } });
    expect(screen.getByText("No matches")).toBeTruthy();
    fireEvent.change(field, { target: { value: "squ" } });
    expect(screen.getByText("Legs").className).toBe("tree-picker-heading");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(on_change).toHaveBeenCalledWith("squat");
  });

  test("searchable and bare, hands back number values and keeps its disabled state", () => {
    const on_change = vi.fn();
    const { container, rerender } = render(<Select searchable bare label="Week starts" options={[[0, "Sunday"], [1, "Monday"]]} value={0} on_change={on_change} />);
    const field = screen.getByRole<HTMLInputElement>("combobox", { name: "Week starts" });

    expect(container.firstElementChild!.className).toBe("tree-picker");
    expect(field.value).toBe("Sunday");
    fireEvent.focus(field);
    fireEvent.mouseDown(screen.getByRole("option", { name: "Monday" }));
    expect(on_change).toHaveBeenCalledWith(1);

    rerender(<Select searchable bare disabled label="Week starts" options={[[0, "Sunday"], [1, "Monday"]]} value={0} on_change={on_change} />);
    expect(field.disabled).toBe(true);
  });
});

// ============================================================================
// Fields
// ============================================================================

describe("CommitInput", () => {
  test("saves once left or on Enter, and shows the saved value again", () => {
    const on_commit = vi.fn((event: { currentTarget: HTMLInputElement }) => event.currentTarget.value);
    const { rerender } = render(<CommitInput aria-label="Title" value="Old" on_commit={on_commit} />);
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Title" });

    fireEvent.change(input, { target: { value: "New" } });
    expect(on_commit).not.toHaveBeenCalled();
    input.focus();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(on_commit.mock.results[0]!.value).toBe("New");

    rerender(<CommitInput aria-label="Title" value="Saved" on_commit={on_commit} />);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Title" }).value).toBe("Saved");
  });
});

describe("NumberField", () => {
  test("steps with the buttons and arrow keys, keeps within its limits and saves typing once left", () => {
    const on_change = vi.fn();
    const { rerender } = render(<NumberField label="Weight" value={60} on_change={on_change} min={0} max={61} step={2.5} unit="kg" />);
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Weight" });

    fireEvent.click(screen.getByRole("button", { name: "More weight" }));
    expect(on_change).toHaveBeenLastCalledWith(61);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(on_change).toHaveBeenLastCalledWith(57.5);

    fireEvent.change(field, { target: { value: "42,5" } });
    fireEvent.blur(field);
    expect(on_change).toHaveBeenLastCalledWith(42.5);

    rerender(<NumberField label="Weight" value={0} on_change={on_change} min={0} />);
    expect(screen.getByRole("button", { name: "Less weight" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("textbox", { name: "Weight" }), { target: { value: "" } });
    fireEvent.blur(screen.getByRole("textbox", { name: "Weight" }));
    expect(on_change).toHaveBeenLastCalledWith(null);
  });

  test("spells its unit out after the stepper, or offers a choice of units there", () => {
    const on_unit_change = vi.fn();
    const { container, rerender } = render(<NumberField label="Rest" value={90} on_change={() => {}} unit="s" bare />);
    const unit = container.querySelector(".number-unit > .unit")!;
    expect(unit.textContent).toBe("seconds");
    expect(unit.previousElementSibling!.className).toBe("number-field-inputs");

    rerender(<NumberField label="Rest" value={90} on_change={() => {}} unit="beats" bare />);
    expect(container.querySelector(".unit")!.textContent).toBe("beats");

    rerender(<NumberField label="Increase" value={2.5} on_change={() => {}} unit="kg" units={["kg", "%"]} on_unit_change={on_unit_change} bare />);
    const choice = screen.getByRole<HTMLSelectElement>("combobox", { name: "Increase in" });
    expect([...choice.options].map((option) => option.textContent)).toEqual(["kilograms", "percent"]);
    fireEvent.change(choice, { target: { value: "%" } });
    expect(on_unit_change).toHaveBeenCalledWith("%");

    rerender(<NumberField label="Sets" value={3} on_change={() => {}} bare />);
    expect(container.querySelector(".number-unit")).toBeNull();
  });
});

describe("DateTimeField", () => {
  test("shows only the date until a day is set", () => {
    render(<DateTimeField label="Due" value={null} on_change={() => {}} />);

    expect(screen.getByLabelText("Due date")).toBeTruthy();
    expect(screen.queryByLabelText("Due time")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear due date" })).toBeNull();
  });

  test("joins the day and time, and clearing the date clears both", () => {
    const on_change = vi.fn();
    render(<DateTimeField label="Due" value="2026-06-10T09:30" on_change={on_change} />);

    fireEvent.change(screen.getByLabelText("Due time"), { target: { value: "10:15" } });
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2026-06-11" } });
    fireEvent.change(screen.getByLabelText("Due time"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear due date" }));

    expect(on_change.mock.calls).toEqual([["2026-06-10T10:15"], ["2026-06-11T09:30"], ["2026-06-10"], [null]]);
  });

  test("has no time when time is not allowed", () => {
    render(<DateTimeField label="Start" value="2026-06-10" allow_time={false} on_change={() => {}} />);

    expect(screen.queryByLabelText("Start time")).toBeNull();
  });
});

// ============================================================================
// Pickers
// ============================================================================

describe("PeriodStepper", () => {
  const now = new Date(2026, 5, 10, 12, 0);

  test("steps months, takes a picked month, ignores a half-typed one and comes back to this month", () => {
    const on_change = vi.fn();
    const { rerender } = render(<PeriodStepper label="Month" period="month" value="2026-01" on_change={on_change} now={now} locale="en-US" />);

    expect(screen.getByRole("group", { name: "Month" }).textContent).toContain("January 2026");
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(on_change).toHaveBeenLastCalledWith("2025-12");
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(on_change).toHaveBeenLastCalledWith("2026-02");
    fireEvent.change(screen.getByLabelText("Pick a month"), { target: { value: "2026-04" } });
    expect(on_change).toHaveBeenLastCalledWith("2026-04");
    on_change.mockClear();
    fireEvent.change(screen.getByLabelText("Pick a month"), { target: { value: "2026-1" } });
    expect(on_change).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "This month" }));
    expect(on_change).toHaveBeenLastCalledWith("2026-06");
    rerender(<PeriodStepper label="Month" period="month" value="2026-06" on_change={on_change} now={now} />);
    expect(screen.getByRole("button", { name: "This month" })).toHaveProperty("disabled", true);
  });

  test("steps weeks from their Monday, takes any picked day as its week and comes back to this week", () => {
    const on_change = vi.fn();
    const { rerender } = render(<PeriodStepper label="Week" period="week" value="2026-06-01" on_change={on_change} now={now} locale="en-US" />);

    expect(screen.getByRole("group", { name: "Week" }).textContent).toMatch(/Jun 1\s–\s7, 2026$/);
    fireEvent.click(screen.getByRole("button", { name: "Previous week" }));
    expect(on_change).toHaveBeenLastCalledWith("2026-05-25");
    fireEvent.click(screen.getByRole("button", { name: "Next week" }));
    expect(on_change).toHaveBeenLastCalledWith("2026-06-08");
    fireEvent.change(screen.getByLabelText("Pick a week"), { target: { value: "2026-06-18" } });
    expect(on_change).toHaveBeenLastCalledWith("2026-06-15");

    fireEvent.click(screen.getByRole("button", { name: "This week" }));
    expect(on_change).toHaveBeenLastCalledWith("2026-06-08");
    rerender(<PeriodStepper label="Week" period="week" value="2026-06-08" on_change={on_change} now={now} />);
    expect(screen.getByRole("button", { name: "This week" })).toHaveProperty("disabled", true);
  });

  test("steps days and names them relative to today", () => {
    const on_change = vi.fn();
    render(<PeriodStepper label="Day" period="day" value="2026-06-11" on_change={on_change} now={now} locale="en-US" />);

    expect(screen.getByRole("group", { name: "Day" }).textContent).toContain("Tomorrow");
    fireEvent.click(screen.getByRole("button", { name: "Next day" }));
    expect(on_change).toHaveBeenLastCalledWith("2026-06-12");
    fireEvent.click(screen.getByRole("button", { name: "Today" }));
    expect(on_change).toHaveBeenLastCalledWith("2026-06-10");
  });

  test("names the current day by its date, not a second Today", () => {
    render(<PeriodStepper label="Day" period="day" value="2026-06-10" on_change={vi.fn()} now={now} locale="en-US" />);

    const group = screen.getByRole("group", { name: "Day" });
    expect(group.textContent?.match(/Today/g)).toHaveLength(1);
    expect(group.textContent).toContain("Jun 10, 2026");
  });
});

describe("ColorPicker", () => {
  const swatches = ["#e5484d", "#30a46c"];

  test("checks the chosen swatch and picks another or none", () => {
    const on_change = vi.fn();
    render(<ColorPicker label="Colour" value="#30A46C" swatches={swatches} on_change={on_change} />);

    expect(screen.getByRole("radio", { name: "#30a46c" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "No colour" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByLabelText("Other colour").className).toBe("color-custom");

    fireEvent.click(screen.getByRole("radio", { name: "#e5484d" }));
    fireEvent.click(screen.getByRole("radio", { name: "No colour" }));
    fireEvent.change(screen.getByLabelText("Other colour"), { target: { value: "#123456" } });

    expect(on_change.mock.calls).toEqual([["#e5484d"], [null], ["#123456"]]);
  });

  test("marks the system chooser for any other colour, and can leave out None", () => {
    render(<ColorPicker label="Colour" value="#123456" swatches={swatches} allow_none={false} on_change={() => {}} />);

    expect(screen.getByLabelText<HTMLInputElement>("Other colour").className).toBe("color-custom chosen");
    expect(screen.getByLabelText<HTMLInputElement>("Other colour").value).toBe("#123456");
    expect(screen.queryByRole("radio", { name: "No colour" })).toBeNull();
  });
});

describe("TreeSelect", () => {
  interface Tag extends TreeItem { name: string }
  const tags: Tag[] = [
    { id: "h", parent_id: null, position: 2, name: "Home" },
    { id: "c", parent_id: "w", position: 1, name: "Clients" },
    { id: "w", parent_id: null, position: 1, name: "Work" },
  ];

  // jsdom has no CSS.supports, so each test says whether options can be styled, as in Chromium, or not, as in Firefox.
  const supports_styled_options = (styled: boolean) => vi.stubGlobal("CSS", { supports: (property: string, value: string) => styled && property === "appearance" && value === "base-select" });
  afterEach(() => vi.unstubAllGlobals());

  test("lists the tree indented by depth with each path, greying disabled ones", () => {
    supports_styled_options(true);
    const on_change = vi.fn();
    render(<TreeSelect label="Parent" items={tags} name_of={(tag) => tag.name} value="c" blank_label="No parent" disabled_ids={["w"]} on_change={on_change} />);
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Parent" });
    const options = [...select.options];

    expect(options.map((option) => option.querySelector(".tree-option-name")?.textContent ?? option.textContent)).toEqual(["No parent", "Work", "Clients", "Home"]);
    expect(options.map((option) => option.style.getPropertyValue("--depth"))).toEqual(["", "0", "1", "0"]);
    expect(options[2]!.querySelector(".tree-option-path")!.textContent).toBe("Work › Clients");
    expect(options[2]!.title).toBe("Work › Clients");
    expect(options[1]!.disabled).toBe(true);
    expect(select.value).toBe("c");
    expect(select.title).toBe("Work › Clients");

    fireEvent.change(select, { target: { value: "" } });
    expect(on_change).toHaveBeenCalledWith("");
  });

  test("shows each name alone, indented, where options cannot be styled, keeping the path on hover", () => {
    supports_styled_options(false);
    render(<TreeSelect label="Parent" items={tags} name_of={(tag) => tag.name} value="c" blank_label="No parent" on_change={() => {}} />);
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Parent" });
    const options = [...select.options];

    expect(options.map((option) => option.textContent)).toEqual(["No parent", "Work", "\u00a0\u00a0\u00a0Clients", "Home"]);
    expect(options[2]!.title).toBe("Work › Clients");
    expect(select.querySelector("button")).toBeNull();
    expect(select.value).toBe("c");
  });

  test("searchable, is a TreePicker with the blank choice first, greying disabled ones", () => {
    const on_change = vi.fn();
    render(<TreeSelect searchable label="Parent" items={tags} name_of={(tag) => tag.name} value="c" blank_label="No parent" disabled_ids={["w"]} on_change={on_change} />);
    const field = screen.getByRole<HTMLInputElement>("combobox", { name: "Parent" });

    expect(field.tagName).toBe("INPUT");
    expect(field.value).toBe("Work › Clients");
    fireEvent.focus(field);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["No parent", "Work", "Clients", "Home"]);
    expect(screen.getByRole("option", { name: "Work" }).getAttribute("aria-disabled")).toBe("true");

    fireEvent.change(field, { target: { value: "cli" } });
    expect(screen.queryByRole("option", { name: "No parent" })).toBeNull();
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.mouseDown(screen.getByRole("option", { name: "No parent" }));
    expect(on_change).toHaveBeenCalledWith("");
  });
});

describe("TreePicker", () => {
  interface Task extends TreeItem { name: string }
  const tasks: Task[] = [
    { id: "h", parent_id: null, position: 2, name: "Home" },
    { id: "p", parent_id: "h", position: 1, name: "Paint fence" },
    { id: "c", parent_id: "w", position: 1, name: "Call clients" },
    { id: "w", parent_id: null, position: 1, name: "Work" },
    { id: "r", parent_id: "w", position: 2, name: "Write report" },
  ];
  const names = () => screen.queryAllByRole("option").map((option) => option.textContent);

  test("shows the chosen path closed, and the whole tree indented once it takes focus", () => {
    render(<TreePicker label="Task" items={tasks} name_of={(task) => task.name} value="c" placeholder="Choose a task…" on_change={vi.fn()} />);
    const field = screen.getByRole<HTMLInputElement>("combobox", { name: "Task" });

    expect(field.value).toBe("Work › Call clients");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.focus(field);
    expect(field.value).toBe("");
    expect(field.placeholder).toBe("Work › Call clients");
    expect(names()).toEqual(["Work", "Call clients", "Write report", "Home", "Paint fence"]);
    expect(screen.getAllByRole("option").map((option) => option.style.getPropertyValue("--depth"))).toEqual(["0", "1", "1", "0", "1"]);
    expect(screen.getByRole("option", { name: "Call clients" }).getAttribute("aria-selected")).toBe("true");
  });

  test("narrows to matching names under their parents, which cannot be picked", () => {
    const on_change = vi.fn();
    render(<TreePicker label="Task" items={tasks} name_of={(task) => task.name} value="" placeholder="Choose a task…" on_change={on_change} />);
    const field = screen.getByRole("combobox", { name: "Task" });

    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "REPORT" } });
    expect(names()).toEqual(["Work", "Write report"]);
    expect(screen.getByRole("option", { name: "Work" }).getAttribute("aria-disabled")).toBe("true");

    fireEvent.mouseDown(screen.getByRole("option", { name: "Work" }));
    expect(on_change).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "zzz" } });
    expect(screen.getByText("No matches")).toBeTruthy();
  });

  test("walks past disabled tasks with the arrows, picks with Enter and closes on Escape", () => {
    const on_change = vi.fn();
    const on_key_down = vi.fn();
    render(
      <div onKeyDown={on_key_down}>
        <TreePicker label="Task" items={tasks} name_of={(task) => task.name} value="" placeholder="Choose a task…" disabled_ids={["w", "c"]} on_change={on_change} />
      </div>
    );
    const field = screen.getByRole("combobox", { name: "Task" });

    fireEvent.focus(field);
    expect(screen.getByRole("option", { name: "Write report" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "Paint fence" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(on_change).toHaveBeenCalledWith("p");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(on_key_down.mock.calls.map(([event]) => event.key)).not.toContain("Escape");
  });

  test("offers typed text as a new item when no name matches it, last in the list", () => {
    const on_change = vi.fn();
    const on_create = vi.fn();
    render(<TreePicker label="Task" items={tasks} name_of={(task) => task.name} value="" placeholder="Choose a task…" on_change={on_change} on_create={on_create} />);
    const field = screen.getByRole("combobox", { name: "Task" });

    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "home" } });
    expect(names()).toEqual(["Home"]);

    fireEvent.change(field, { target: { value: " Hom " } });
    expect(names()).toEqual(["Home", 'Add "Hom"']);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(on_create).toHaveBeenCalledWith("Hom");
    expect(on_change).not.toHaveBeenCalled();

    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "zzz" } });
    expect(screen.queryByText("No matches")).toBeNull();
    fireEvent.mouseDown(screen.getByRole("option", { name: 'Add "zzz"' }));
    expect(on_create).toHaveBeenLastCalledWith("zzz");
  });

  test("offers a blank row first that picks nothing, chosen while the value is empty, and found by its label", () => {
    const on_change = vi.fn();
    render(<TreePicker label="Task" items={tasks} name_of={(task) => task.name} value="" placeholder="None" blank_label="None" on_change={on_change} />);
    const field = screen.getByRole("combobox", { name: "Task" });

    fireEvent.focus(field);
    expect(names()[0]).toBe("None");
    expect(screen.getByRole("option", { name: "None" }).className).toContain("chosen");
    expect(screen.getByRole("option", { name: "None" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "Work" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.change(field, { target: { value: "non" } });
    expect(names()).toEqual(["None"]);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(on_change).toHaveBeenCalledWith("");
  });
});

// ============================================================================
// Path input
// ============================================================================

describe("PathInput", () => {
  test("typing changes the path, and Browse takes what the picker chooses but not a cancel", async () => {
    const on_change = vi.fn();
    const pick = vi.fn<(current: string) => Promise<string | null>>().mockResolvedValueOnce("/music").mockResolvedValueOnce(null);
    render(<PathInput label="Music folder" value="/home" on_change={on_change} pick={pick} />);

    fireEvent.change(screen.getByRole("textbox", { name: "Music folder" }), { target: { value: "/tmp" } });
    expect(on_change).toHaveBeenLastCalledWith("/tmp");

    fireEvent.click(screen.getByRole("button", { name: "Browse…" }));
    await screen.findByRole("button", { name: "Browse…" });
    await Promise.resolve();
    expect(pick).toHaveBeenCalledWith("/home");
    expect(on_change).toHaveBeenLastCalledWith("/music");

    fireEvent.click(screen.getByRole("button", { name: "Browse…" }));
    await Promise.resolve();
    expect(on_change).toHaveBeenCalledTimes(2);
  });
});

// ============================================================================
// File button
// ============================================================================

describe("FileButton", () => {
  test("opens a hidden picker that never takes focus, hands over the picked file's text and name and lets the same file be picked again", async () => {
    const on_text = vi.fn();
    render(<FileButton label="Import…" picker_label="Import commands" accept=".json" on_text={on_text} />);
    const picker = screen.getByLabelText<HTMLInputElement>("Import commands");
    expect(picker.type).toBe("file");
    expect(picker.hidden).toBe(true);
    expect(picker.closest("label")).toBeNull();
    const click = vi.spyOn(picker, "click");
    fireEvent.click(screen.getByRole("button", { name: "Import…" }));
    expect(click).toHaveBeenCalled();
    fireEvent.change(picker, { target: { files: [new File(['{"a":1}'], "a.json")] } });
    await vi.waitFor(() => expect(on_text).toHaveBeenCalledWith('{"a":1}', "a.json"));
    expect(picker.value).toBe("");
  });

  test("hands over nothing when the pick is cancelled", async () => {
    const on_text = vi.fn();
    render(<FileButton label="Import" accept=".json" on_text={on_text} />);
    fireEvent.change(screen.getByLabelText("Import"), { target: { files: [] } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(on_text).not.toHaveBeenCalled();
  });
});
