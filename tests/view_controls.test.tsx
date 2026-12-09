// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { BackArrowButton, BulkActionBar, create_return_memory, TreeFoldButtons, TreeLevelSelect, use_escape_back, use_selection } from "../src/web/react/view_controls.tsx";

afterEach(cleanup);

test("TreeFoldButtons disables Collapse/Expand according to state and runs callbacks", () => {
  const on_collapse = vi.fn();
  const on_expand = vi.fn();
  const { rerender } = render(
    <TreeFoldButtons has_expanded={true} has_collapsed={false} on_collapse_all={on_collapse} on_expand_all={on_expand} />,
  );
  const collapse = screen.getByRole("button", { name: "Collapse all" });
  const expand = screen.getByRole("button", { name: "Expand all" });
  expect(collapse.hasAttribute("disabled")).toBe(false);
  expect(expand.hasAttribute("disabled")).toBe(true);
  fireEvent.click(collapse);
  expect(on_collapse).toHaveBeenCalledOnce();

  rerender(<TreeFoldButtons has_expanded={false} has_collapsed={true} on_collapse_all={on_collapse} on_expand_all={on_expand} />);
  expect(screen.getByRole("button", { name: "Collapse all" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
  expect(on_expand).toHaveBeenCalledOnce();
});

test("BackArrowButton and use_escape_back call on_back except inside form fields or dialogs", () => {
  const on_back = vi.fn();
  function Host() {
    use_escape_back(on_back);
    return (
      <div>
        <BackArrowButton on_back={on_back} />
        <input aria-label="Field" />
      </div>
    );
  }
  render(<Host />);

  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(on_back).toHaveBeenCalledTimes(1);

  fireEvent.keyDown(window, { key: "Escape" });
  expect(on_back).toHaveBeenCalledTimes(2);

  // Escape inside an input is ignored.
  fireEvent.keyDown(screen.getByLabelText("Field"), { key: "Escape" });
  expect(on_back).toHaveBeenCalledTimes(2);

  // Escape while a dialog is open is ignored.
  const dialog = document.createElement("dialog");
  dialog.setAttribute("open", "");
  document.body.appendChild(dialog);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(on_back).toHaveBeenCalledTimes(2);
  dialog.remove();
});

test("create_return_memory remembers matching hashes and ignores others", () => {
  const memory = create_return_memory((hash) => hash.startsWith("#/all") || hash.startsWith("#/tag/"), "#/all");
  expect(memory.get()).toBe("#/all");
  memory.remember("#/tag/work");
  expect(memory.get()).toBe("#/tag/work");
  memory.remember("#/item/123");
  expect(memory.get()).toBe("#/tag/work");
});

test("use_selection and BulkActionBar handle toggle, Shift+click range, select all, clear, and pruning", () => {
  const on_archive = vi.fn();
  function Host({ keys }: { keys: string[] }) {
    const sel = use_selection(keys);
    return (
      <div>
        {keys.map((key) => (
          <button key={key} type="button" onClick={(e) => sel.toggle(key, e.shiftKey)} aria-pressed={sel.selected.has(key)}>
            {key}
          </button>
        ))}
        <BulkActionBar count={sel.count} total={keys.length} on_select_all={sel.select_all} on_clear={sel.clear}>
          <button type="button" onClick={() => on_archive([...sel.selected])}>
            Archive
          </button>
        </BulkActionBar>
      </div>
    );
  }

  const { rerender } = render(<Host keys={["a", "b", "c", "d"]} />);
  expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();

  // Click 'a', Shift+click 'c' -> selects a, b, c.
  fireEvent.click(screen.getByRole("button", { name: "a" }));
  fireEvent.click(screen.getByRole("button", { name: "c" }), { shiftKey: true });
  const bar = screen.getByRole("region", { name: "Bulk actions" });
  expect(bar.textContent).toContain("3 selected");

  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
  expect(on_archive).toHaveBeenCalledWith(["a", "b", "c"]);

  // Select all hides the Select all button once every visible item is picked.
  fireEvent.click(screen.getByRole("button", { name: "Select all" }));
  expect(screen.getByRole("region", { name: "Bulk actions" }).textContent).toContain("4 selected");
  expect(screen.queryByRole("button", { name: "Select all" })).toBeNull();

  // Shrinking visible keys prunes removed keys automatically.
  rerender(<Host keys={["a", "b"]} />);
  expect(screen.getByRole("region", { name: "Bulk actions" }).textContent).toContain("2 selected");

  // Clear empties selection and hides the bar.
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();
});

test("TreeLevelSelect offers each level, names the last All levels, and shows Some levels when folded by hand", () => {
  const on_change = vi.fn();
  const { rerender } = render(<TreeLevelSelect levels={3} value={2} on_change={on_change} />);
  const select = screen.getByRole("combobox", { name: "Show levels" });
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Top level", "2 levels", "All levels"]);
  expect((select as HTMLSelectElement).value).toBe("2");
  fireEvent.change(select, { target: { value: "3" } });
  expect(on_change).toHaveBeenCalledWith(3);

  rerender(<TreeLevelSelect levels={3} value={null} on_change={on_change} />);
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Some levels", "Top level", "2 levels", "All levels"]);
  expect((screen.getByRole("combobox", { name: "Show levels" }) as HTMLSelectElement).value).toBe("");
});
