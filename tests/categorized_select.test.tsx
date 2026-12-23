// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CategorizedSelect, categorized_groups, shown_category } from "../src/web/react/categorized_select.tsx";

afterEach(cleanup);

const foods = [
  { id: "c", name: "Chicken", categories: ["Protein/Meat"] },
  { id: "b", name: "Beef", categories: ["Protein/Meat", "Favourites"] },
  { id: "t", name: "Tofu", categories: ["Protein"] },
  { id: "w", name: "Water", categories: [] },
];

describe("categorized select", () => {
  it("puts each item under each of its categories, by name, the empty categories left out and the uncategorised last", () => {
    expect(shown_category("Protein/Meat")).toBe("Protein › Meat");
    expect(categorized_groups(foods, ["Favourites", "Protein", "Protein/Meat", "Grains"])).toEqual([
      { label: "Favourites", options: [["b", "Beef"]] },
      { label: "Protein", options: [["t", "Tofu"]] },
      { label: "Protein › Meat", options: [["b", "Beef"], ["c", "Chicken"]] },
      { label: "Uncategorized", options: [["w", "Water"]] },
    ]);
    expect(categorized_groups(foods, ["Protein"], { exclude: new Set(["t", "w"]), label_of: (food) => food.name.toUpperCase() })).toEqual([]);
  });

  it("offers the groups in a select, and says so when nothing is left", () => {
    const on_change = vi.fn();
    const { rerender } = render(<CategorizedSelect label="Food" items={foods} categories={["Protein/Meat"]} value="" placeholder="Pick a food" on_change={on_change} />);
    const select = screen.getByRole("combobox", { name: "Food" }) as HTMLSelectElement;
    expect(screen.getByRole("group", { name: "Protein › Meat" })).toBeTruthy();
    fireEvent.change(select, { target: { value: "c" } });
    expect(on_change).toHaveBeenCalledWith("c");

    rerender(<CategorizedSelect label="Food" items={[]} categories={[]} value="" placeholder="Pick a food" empty_label="No foods left" on_change={on_change} />);
    expect(screen.getByRole("option", { name: "No foods left" })).toBeTruthy();
  });
});
