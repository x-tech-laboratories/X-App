// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PageApi } from "../src/app/protocol.ts";
import { set_page_api } from "../src/app/web/page.ts";
import { text_page } from "../src/app/web/text_page.tsx";

afterEach(() => cleanup());

describe("text_page", () => {
  it("shows the record's text in a page that fills the window, with its history", async () => {
    const calls = { get_pad: vi.fn(async () => ({ id: "pad", text: "Milk" })), update_pad: vi.fn(async () => undefined) };
    set_page_api({ host: "desktop", calls: calls as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
    const page = text_page({ name: "pad", label: "Pad", field: "text" });
    render(<>{page.view([])}</>);

    expect((await screen.findByRole("textbox", { name: "Pad" })).textContent).toContain("Milk");
    expect(screen.getByRole("heading", { name: "Pad" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Saved");
    expect(screen.getByRole("button", { name: "History of Pad" })).toBeTruthy();
    expect(page).toMatchObject({ id: "pad", contained: true });
    expect(calls.update_pad).not.toHaveBeenCalled();
  });
});
