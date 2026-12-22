// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SpecDialog, SpecFields, SpecForm, SpecRecords, type ColumnSpec, type FormSpec } from "../src/web/react/spec_form.tsx";

afterEach(cleanup);

interface Portion {
  id: string;
  amount: number;
  unit: string;
}

interface Food {
  name: string;
  brand: string;
  size: number;
  unit: string;
  notes: string;
  kind: string;
  favourite: boolean;
  portions: Portion[];
}

const food: Food = { name: "Oats", brand: "", size: 40, unit: "g", notes: "", kind: "grain", favourite: false, portions: [{ id: "p1", amount: 1, unit: "cup" }] };

const spec: FormSpec<Food> = {
  sections: [
    {
      heading: "Food",
      fields: [
        { kind: "text", key: "name", label: "Name" },
        { kind: "text", key: "brand", label: "Brand", suggestions: ["Quaker"] },
        { kind: "choice", key: "kind", label: "Kind", options: [["grain", "Grain"], ["fruit", "Fruit"]], on_pick: (_record, kind) => (kind === "fruit" ? { unit: "piece" } : {}) },
        { kind: "switch", key: "favourite", label: "Favourite" },
        { kind: "notes", key: "notes", label: "Notes" },
      ],
    },
    {
      heading: "Serving",
      fields: [
        { kind: "joined", label: "Serving", parts: [{ kind: "number", key: "size", label: "Serving size", min: 1 }, { kind: "text", key: "unit", label: "Serving unit" }] },
        { kind: "computed", label: "Per portion", text: (record) => `${record.size} ${record.unit}` },
        {
          kind: "table",
          key: "portions",
          label: "Other units",
          columns: [{ kind: "number", key: "amount", label: "How many" }, { kind: "text", key: "unit", label: "Unit" }],
          new_row: () => ({ id: "new", amount: 1, unit: "" }),
          row_label: (row: Portion) => row.unit || "unit",
          add_label: "Add unit",
        },
      ],
    },
  ],
};

describe("SpecForm", () => {
  it("draws each field by its kind in its section and saves the record as changed", async () => {
    const on_save = vi.fn();
    render(<SpecForm spec={spec} initial={food} on_save={on_save} on_cancel={() => {}} can_save={(record) => record.name.trim() !== ""} />);

    expect(screen.getByRole("heading", { name: "Food" })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Rolled oats" } });
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Kind" })).getByRole("radio", { name: "Fruit" }));
    fireEvent.click(screen.getByRole("switch", { name: "Favourite" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Notes" }), { target: { value: "Soak overnight." } });
    fireEvent.click(screen.getByRole("button", { name: "More serving size" }));
    expect(screen.getByRole("status", { name: "Per portion" }).textContent).toBe("41 piece");

    fireEvent.click(screen.getByRole("button", { name: "Add unit" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove cup" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(on_save).toHaveBeenCalledWith({ ...food, name: "Rolled oats", kind: "fruit", unit: "piece", favourite: true, notes: "Soak overnight.", size: 41, portions: [{ id: "new", amount: 1, unit: "" }] });
  });

  it("offers Save only while the record may be saved, and leaves out a field whose rule hides it", () => {
    const hiding: FormSpec<Food> = { sections: [{ heading: null, fields: [{ kind: "text", key: "name", label: "Name" }, { kind: "text", key: "brand", label: "Brand", hidden: (record) => record.kind === "grain" }] }] };
    render(<SpecForm spec={hiding} initial={{ ...food, name: "" }} on_save={() => {}} on_cancel={() => {}} can_save={(record) => record.name !== ""} />);

    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("textbox", { name: "Brand" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Oats" } });
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", false);
  });

  it("opens a row's own form in a dialog from its Edit button, and from + for a new row", () => {
    const on_save = vi.fn();
    const rich: FormSpec<Food> = {
      sections: [{
        heading: "Units",
        fields: [{
          kind: "table",
          key: "portions",
          columns: [{ kind: "text", key: "unit", label: "Unit" }, { kind: "number", key: "amount", label: "How many" }],
          new_row: () => ({ id: "new", amount: 2, unit: "" }),
          row_label: (row: Portion) => row.unit || "unit",
          add_label: "Add unit",
          row_form: { title: (row: Portion, adding) => (adding ? "Add unit" : `Edit ${row.unit}`), spec: { sections: [{ heading: null, fields: [{ kind: "text", key: "unit", label: "Unit" }] }] } },
        }],
      }],
    };
    render(<SpecForm spec={rich} initial={food} on_save={on_save} on_cancel={() => {}} />);

    expect(within(screen.getByRole("table", { name: "Add unit" })).getByRole("cell", { name: "cup" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit cup" }));
    const dialog = screen.getByRole("dialog", { name: "Edit cup" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Unit" }), { target: { value: "bowl" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    fireEvent.click(screen.getByRole("button", { name: "Add unit" }));
    fireEvent.change(within(screen.getByRole("dialog", { name: "Add unit" })).getByRole("textbox", { name: "Unit" }), { target: { value: "scoop" } });
    fireEvent.click(within(screen.getByRole("dialog", { name: "Add unit" })).getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Save" }).at(-1)!);

    expect(on_save.mock.calls[0]![0].portions).toEqual([{ id: "p1", amount: 1, unit: "bowl" }, { id: "new", amount: 2, unit: "scoop" }]);
  });
});

describe("SpecForm row dialog width and SpecFields full width", () => {
  const table_spec = (wide?: boolean): FormSpec<Food> => ({
    sections: [{
      heading: "Units",
      fields: [{
        kind: "table",
        key: "portions",
        columns: [{ kind: "text", key: "unit", label: "Unit" }],
        new_row: () => ({ id: "new", amount: 1, unit: "" }),
        row_label: (row: Portion) => row.unit || "unit",
        add_label: "Add unit",
        row_form: { title: (row: Portion, adding) => (adding ? "Add unit" : `Edit ${row.unit}`), spec: { sections: [{ heading: null, fields: [{ kind: "text", key: "unit", label: "Unit" }] }] }, wide },
      }],
    }],
  });

  it("opens the row dialog wide unless the row form sets wide false, for Edit and for +", () => {
    render(<SpecForm spec={table_spec()} initial={food} on_save={() => {}} on_cancel={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit cup" }));
    expect(screen.getByRole("dialog", { name: "Edit cup" }).className.split(" ")).toContain("wide");
    cleanup();

    render(<SpecForm spec={table_spec(false)} initial={food} on_save={() => {}} on_cancel={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit cup" }));
    expect(screen.getByRole("dialog", { name: "Edit cup" }).className.split(" ")).not.toContain("wide");
    fireEvent.click(within(screen.getByRole("dialog", { name: "Edit cup" })).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Add unit" }));
    expect(screen.getByRole("dialog", { name: "Add unit" }).className.split(" ")).not.toContain("wide");
  });

  it("keeps the sections' width cap unless full_width drops it", () => {
    const sections = () => screen.getByRole("textbox", { name: "Name" }).closest("section")!.parentElement!;
    render(<SpecFields spec={spec} record={food} change={() => {}} />);
    expect(sections().style.maxWidth).toBe("");
    cleanup();

    render(<SpecFields spec={spec} record={food} change={() => {}} full_width />);
    expect(sections().style.maxWidth).toBe("none");
  });
});

describe("SpecForm lookups, groups, footnotes and add forms", () => {
  it("fills the form in from a looked-up result, now and later, and names the source in a footnote", async () => {
    let later: ((patch: Partial<Food>) => void) | undefined;
    const spec_with: FormSpec<Food> = {
      sections: [{
        heading: "Fill in",
        fields: [
          {
            kind: "lookup",
            label: "Search food databases",
            search: async () => ({ results: [{ key: 1, name: "Peanut Butter", brand: "Nutty" }] }),
            key_of: (result: { key: number }) => result.key,
            title: (result: { name: string }) => result.name,
            detail: (result: { brand: string }) => result.brand,
            on_pick: (_record, result: { name: string; brand: string }, change) => {
              later = change;
              return { name: result.name, brand: result.brand };
            },
          },
          { kind: "text", key: "name", label: "Name" },
          { kind: "choice", key: "kind", label: "Kind", options: [], groups: [{ label: "Plants", options: [["grain", "Grain"], ["fruit", "Fruit"]] }] },
        ],
      }],
      footnote: { text: "Food data from {link}, openly licensed.", link: { label: "Open Food Facts", href: "https://openfoodfacts.org" } },
    };
    const on_save = vi.fn();
    render(<SpecForm spec={spec_with} initial={food} on_save={on_save} on_cancel={() => {}} />);

    fireEvent.change(screen.getByRole("searchbox", { name: "Search food databases" }), { target: { value: "peanut" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use Peanut Butter" }));
    expect(on_save).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Peanut Butter");
    act(() => later!({ name: "Peanut Butter, smooth" }));
    expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Peanut Butter, smooth");

    expect(within(screen.getByRole("combobox", { name: "Kind" })).getByRole("group", { name: "Plants" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Food Facts" }).closest("p")!.textContent).toBe("Food data from Open Food Facts, openly licensed.");
  });

  it("opens the add form for + alone, and lets the rows edit in place, their columns reading the form's record", () => {
    const on_save = vi.fn();
    const spec_add: FormSpec<Food> = {
      sections: [{
        heading: "Units",
        fields: [{
          kind: "table",
          key: "portions",
          columns: [
            { kind: "text", key: "unit", label: "Unit" },
            { kind: "choice", key: "measured", label: "Measured in", options: (_row: Portion, parent: Food) => [[parent.unit, parent.unit], ["cup", "cup"]] },
          ],
          new_row: () => ({ id: "new", amount: 1, unit: "" }),
          row_label: (row: Portion) => row.unit || "unit",
          add_label: "Add unit",
          add_form: { title: "Add unit", spec: { sections: [{ heading: null, fields: [{ kind: "text", key: "unit", label: "Unit" }] }] }, complete: (row: Portion, record: Food) => ({ ...row, amount: record.size }) },
        }],
      }],
    };
    render(<SpecForm spec={spec_add} initial={food} on_save={on_save} on_cancel={() => {}} />);

    expect([...(screen.getAllByRole("combobox", { name: "Measured in" })[0] as HTMLSelectElement).options].map((option) => option.value)).toEqual(["g", "cup"]);
    fireEvent.click(screen.getByRole("button", { name: "Add unit" }));
    const dialog = screen.getByRole("dialog", { name: "Add unit" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Unit" }), { target: { value: "scoop" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    fireEvent.change(screen.getAllByRole("textbox", { name: "Unit" })[0]!, { target: { value: "mug" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(on_save.mock.calls[0]![0].portions.map((row: Portion) => [row.unit, row.amount])).toEqual([["mug", 1], ["scoop", 40]]);
  });
});

describe("SpecDialog", () => {
  it("draws the form in a dialog with Cancel and Save, and optional header actions and extra buttons", () => {
    const on_cancel = vi.fn();
    const on_delete = vi.fn();
    render(
      <SpecDialog
        title="Edit Oats"
        actions={<button type="button">History</button>}
        buttons={<button type="button" onClick={on_delete}>Delete</button>}
        spec={spec}
        initial={food}
        on_save={() => {}}
        on_cancel={on_cancel}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Edit Oats" });
    expect(within(dialog).getByRole("button", { name: "History" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(on_delete).toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(on_cancel).toHaveBeenCalled();
  });
});

describe("SpecRecords inline editing", () => {
  const columns: ColumnSpec<Food>[] = [
    { kind: "text", key: "name", label: "Name" },
    { kind: "computed", label: "Serving", text: (row) => `${row.size} ${row.unit}`, cell: (row) => <strong>{`${row.size} ${row.unit}`}</strong> },
  ];

  it("opens SpecForm inline in place of the table, preserves the table while hidden, and saves or cancels back", async () => {
    const on_save = vi.fn();
    render(
      <SpecRecords<Food>
        caption="Foods"
        columns={columns}
        rows={[food]}
        row_label={(row) => row.name}
        form={spec}
        edit_mode="inline"
        editor_actions={(row) => <button type="button">{`History of ${row.name}`}</button>}
        new_row={() => ({ ...food, name: "" })}
        add_label="Add food"
        on_save={on_save}
      />,
    );

    expect(screen.getByRole("cell", { name: "40 g" }).querySelector("strong")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit Oats" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { name: "Edit Oats" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "History of Oats" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Foods", hidden: true }).closest("[hidden]")).toBeTruthy();

    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Steel-cut oats" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(on_save).toHaveBeenCalledWith(expect.objectContaining({ name: "Steel-cut oats" }), { name: "Steel-cut oats" }, false);
    expect((await screen.findByRole("table", { name: "Foods" })).closest("[hidden]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add food" }));
    expect(screen.getByRole("heading", { name: "Add food" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /History of/ })).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("heading", { name: "Add food" })).toBeNull();
  });

  it("renders a custom inline editor when editor is given", () => {
    render(
      <SpecRecords<Food>
        caption="Foods"
        columns={columns}
        rows={[food]}
        row_label={(row) => row.name}
        add_label="Add food"
        editor={(row, close) => (
          <div>
            <h2>{row ? `Custom ${row.name}` : "Custom new"}</h2>
            <button type="button" onClick={close}>Done</button>
          </div>
        )}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add food" }));
    expect(screen.getByRole("heading", { name: "Custom new" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("heading", { name: "Custom new" })).toBeNull();
  });
});
