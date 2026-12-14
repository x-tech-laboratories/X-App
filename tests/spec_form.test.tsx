// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SpecDialog, SpecForm, type FormSpec } from "../src/web/react/spec_form.tsx";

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
        { kind: "choice", key: "kind", label: "Kind", options: [["grain", "Grain"], ["fruit", "Fruit"]] },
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
    fireEvent.change(screen.getByRole("combobox", { name: "Kind" }), { target: { value: "fruit" } });
    fireEvent.click(screen.getByRole("switch", { name: "Favourite" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Notes" }), { target: { value: "Soak overnight." } });
    fireEvent.click(screen.getByRole("button", { name: "More serving size" }));
    expect(screen.getByRole("status", { name: "Per portion" }).textContent).toBe("41 g");

    fireEvent.click(screen.getByRole("button", { name: "Add unit" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove cup" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(on_save).toHaveBeenCalledWith({ ...food, name: "Rolled oats", kind: "fruit", favourite: true, notes: "Soak overnight.", size: 41, portions: [{ id: "new", amount: 1, unit: "" }] });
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

describe("SpecDialog", () => {
  it("draws the form in a dialog with Cancel and Save", () => {
    const on_cancel = vi.fn();
    render(<SpecDialog title="Edit Oats" spec={spec} initial={food} on_save={() => {}} on_cancel={on_cancel} />);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Edit Oats" })).getByRole("button", { name: "Cancel" }));
    expect(on_cancel).toHaveBeenCalled();
  });
});
