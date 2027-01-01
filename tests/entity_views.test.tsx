// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { define_entity, item_text_fields } from "../src/entity.ts";
import { entity_columns, entity_form_spec, entity_records } from "../src/web/react/entity_views.tsx";
import { SpecForm, SpecRecords, SpecTable } from "../src/web/react/spec_form.tsx";

afterEach(cleanup);

const item = define_entity({
  name: "item",
  plural: "items",
  label: "Item",
  table: "items",
  fields: {
    list_id: { type: "link", to: "lists", writable: false, hint: "" },
    day: { type: "date", hint: "" },
    title: { type: "text", title: true, hint: "" },
    cost: { type: "money", hint: "" },
    shop_id: { type: "link", to: "shops", nullable: true, hint: "" },
    done: { type: "boolean", hint: "" },
    notes: { type: "markdown", hint: "" },
  },
  add_with: ["list_id", "day"],
  order: "day",
});

interface Item {
  id: string;
  day: string;
  title: string;
  cost: number;
  shop_id: string | null;
  done: number;
  notes: string;
}

const bread: Item = { id: "i1", day: "2026-08-01", title: "Bread", cost: 3, shop_id: null, done: 0, notes: "" };

describe("entity views", () => {
  it("make a live table from the fields, a link once given its choices, with a column worked out after a field", () => {
    const columns = entity_columns<Item>(item, { fields: { shop_id: { options: [["s1", "Corner shop"]], placeholder: "Anywhere" } }, after: { cost: [{ kind: "computed", label: "With tax", text: (row) => (row.cost * 1.1).toFixed(2) }] } });
    expect(columns.map((column) => column.label)).toEqual(["Day", "Title", "Cost", "With tax", "Shop", "Done"]);

    const on_change = vi.fn();
    render(<SpecTable<Item> caption="Items" columns={columns} rows={[bread]} row_key={(row) => row.id} row_label={(row) => row.title} on_change={on_change} />);
    const title = screen.getByRole("textbox", { name: "Bread title" });
    fireEvent.change(title, { target: { value: "Rye" } });
    expect(on_change).not.toHaveBeenCalled();
    fireEvent.blur(title);
    fireEvent.change(screen.getByLabelText("Bread day"), { target: { value: "" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Bread shop" }), { target: { value: "s1" } });
    expect(on_change.mock.calls.map(([, patch]) => patch)).toEqual([{ title: "Rye" }, { shop_id: "s1" }]);
    expect(screen.getByRole("cell", { name: "3.30" })).toBeTruthy();
  });

  it("leave out a field no form may set: one only its command writes, and the times the record was added and changed", () => {
    const fields = { title: { type: "text", title: true, hint: "" }, position: { type: "integer", writable: false, hint: "" }, created_at: { type: "text", required: true, created: true, hint: "" }, updated_at: { type: "text", required: true, changed: true, hint: "" } } as const;
    const entity = define_entity({ name: "tag", plural: "tags", label: "Tag", table: "tags", fields, add_with: ["title"], order: "position" });

    expect(entity_columns(entity).map((column) => column.label)).toEqual(["Title"]);
    expect(JSON.stringify(entity_form_spec(entity))).toContain("Title");
    expect(JSON.stringify(entity_form_spec(entity))).not.toMatch(/Position|Created at|Updated at/);
  });

  it("make a form with the long text under its own heading at the end, edited with formatting", async () => {
    const on_save = vi.fn();
    render(<SpecForm spec={entity_form_spec<Item>(item, { fields: { shop_id: false } })} initial={{ ...bread, notes: "Sliced." }} on_save={on_save} on_cancel={() => {}} />);
    fireEvent.click(screen.getByRole("switch", { name: "Done" }));
    fireEvent.click(await screen.findByRole("button", { name: "Heading" }));
    expect(screen.getByRole("textbox", { name: "Notes" }).querySelector("h2")?.textContent).toBe("Sliced.");
    expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["Notes"]);
    expect(screen.queryByRole("combobox", { name: "Shop" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(on_save).toHaveBeenCalledWith({ ...bread, done: true, notes: "## Sliced." });
  });

  it("give an item a description column and notes at the end of its form from item_text_fields", async () => {
    const food = define_entity({ name: "food", plural: "foods", label: "Food", table: "foods", fields: { name: { type: "text", title: true, hint: "" }, ...item_text_fields("food") }, add_with: [], order: "name" });
    expect(food.fields.description).toMatchObject({ type: "text", label: "Description" });
    expect(entity_columns(food).map((column) => column.label)).toEqual(["Name", "Description"]);
    const spec = entity_form_spec(food);
    expect(spec.sections.map((section) => [section.heading, section.fields.map((field) => field.label)])).toEqual([
      [null, ["Name", "Description"]],
      ["Notes", ["Notes"]],
    ]);
  });

  it("show records as text that open their form in a dialog, saving only what changed, and add one from +", async () => {
    const on_save = vi.fn();
    const columns = entity_columns<Item>(item);
    render(<SpecRecords<Item> caption="Items" columns={columns} rows={[bread]} row_key={(row) => row.id} row_label={(row) => row.title} form={entity_form_spec<Item>(item)} on_save={on_save} new_row={() => ({ ...bread, id: "", title: "" })} add_label="Add item" />);

    expect(screen.getByRole("cell", { name: "Bread" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: new Date(2026, 7, 1).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit Bread" }));
    const dialog = screen.getByRole("dialog", { name: "Edit Bread" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), { target: { value: "Rye" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(on_save).toHaveBeenCalledWith({ ...bread, title: "Rye" }, { title: "Rye" }, false));

    fireEvent.click(await screen.findByRole("button", { name: "Add item" }));
    fireEvent.change(within(screen.getByRole("dialog", { name: "Add item" })).getByRole("textbox", { name: "Title" }), { target: { value: "Milk" } });
    fireEvent.click(within(screen.getByRole("dialog", { name: "Add item" })).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(on_save).toHaveBeenLastCalledWith({ ...bread, id: "", title: "Milk" }, { ...bread, id: "", title: "Milk" }, true));
  });

  it("tick a switch in a record table without opening the form, saving just that field", () => {
    const on_save = vi.fn();
    render(<SpecRecords<Item> caption="Items" columns={entity_columns<Item>(item)} rows={[bread]} row_key={(row) => row.id} row_label={(row) => row.title} form={entity_form_spec<Item>(item)} on_save={on_save} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Bread done" }));
    expect(on_save).toHaveBeenCalledWith({ ...bread, done: true }, { done: true }, false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("word a record table from the entity's names: its caption, Add button and empty state", async () => {
    const records = entity_records<Item>(item);
    expect([records.caption, records.add_label, records.empty]).toEqual(["Items", "Add item", "No items yet"]);
    render(<SpecRecords<Item> {...records} rows={[]} row_key={(row) => row.id} row_label={(row) => row.title} on_save={vi.fn()} new_row={() => bread} />);
    expect(screen.getByRole("toolbar", { name: "Items tools" })).toBeTruthy();
    expect(screen.getByText("No items yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    expect(await screen.findByRole("dialog", { name: "Add item" })).toBeTruthy();
  });

  it("shows an empty value as a dash", () => {
    render(<SpecRecords<Item> {...entity_records<Item>(item)} rows={[{ ...bread, title: "" }]} row_key={(row) => row.id} row_label={(row) => row.id} on_save={vi.fn()} />);
    expect(within(screen.getAllByRole("row")[1]!).getAllByRole("cell")[1]!.textContent).toBe("—");
  });

  it("opens the app's own dialog in place of the form, with the row or null for a new one", () => {
    const opened: (Item | null)[] = [];
    const dialog = (row: Item | null, close: () => void) => {
      opened.push(row);
      return <div role="dialog" aria-label="Own"><button type="button" onClick={close}>Close</button></div>;
    };
    render(<SpecRecords<Item> {...entity_records<Item>(item)} rows={[bread]} row_key={(row) => row.id} row_label={(row) => row.title} dialog={dialog} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Bread" }));
    expect(opened.at(-1)).toBe(bread);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add item" }));
    expect(opened.at(-1)).toBeNull();
    expect(screen.getByRole("dialog", { name: "Own" })).toBeTruthy();
  });
});
