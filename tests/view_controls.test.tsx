// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { BackArrowButton, create_return_memory, TreeFoldButtons, use_escape_back } from "../src/web/react/view_controls.tsx";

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
