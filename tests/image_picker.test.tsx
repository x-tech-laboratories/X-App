// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ImagePicker } from "../src/web/react/image_picker.tsx";

afterEach(cleanup);

const picture = new File(["x"], "bench.png", { type: "image/png" });

test("an empty picker opens the file picker and hands over a picked picture", () => {
  const on_file = vi.fn();
  render(<ImagePicker label="Picture" src="" on_file={on_file} on_remove={() => {}} />);
  const input = screen.getByLabelText("Choose a file for picture") as HTMLInputElement;
  const click = vi.spyOn(input, "click");

  fireEvent.click(screen.getByRole("button", { name: "Choose picture" }));
  expect(click).toHaveBeenCalled();
  fireEvent.change(input, { target: { files: [picture] } });
  expect(on_file).toHaveBeenCalledWith(picture);
});

test("an empty picker takes a dropped picture and leaves other files alone", () => {
  const on_file = vi.fn();
  render(<ImagePicker label="Picture" src="" on_file={on_file} on_remove={() => {}} />);
  const tile = screen.getByRole("button", { name: "Choose picture" });

  fireEvent.drop(tile, { dataTransfer: { files: [new File(["x"], "notes.txt", { type: "text/plain" })] } });
  expect(on_file).not.toHaveBeenCalled();
  fireEvent.drop(tile, { dataTransfer: { files: [picture] } });
  expect(on_file).toHaveBeenCalledWith(picture);
});

test("a picker with a picture shows it with Choose another and Remove", () => {
  const on_remove = vi.fn();
  render(<ImagePicker label="Picture" src="data:image/png;base64,AA==" on_file={() => {}} on_remove={on_remove} />);

  expect(screen.getByRole("img", { name: "Picture" }).getAttribute("src")).toBe("data:image/png;base64,AA==");
  expect(screen.getByRole("button", { name: "Choose another picture" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove picture" }));
  expect(on_remove).toHaveBeenCalled();
});
