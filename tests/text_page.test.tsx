// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PageApi } from "../src/app/protocol.ts";
import { data_watch, set_page_api } from "../src/app/web/page.ts";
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

  it("keeps the saved text when a read begun before the save is answered after it", async () => {
    let on_server = "start";
    let reads_wait = false;
    const waiting: (() => void)[] = [];
    const get_pad = (): Promise<unknown> => {
      const answer = { id: "pad", text: on_server };
      return reads_wait ? new Promise((resolve) => waiting.push(() => resolve(answer))) : Promise.resolve(answer);
    };
    const update_pad = vi.fn(async ({ text }: { text: string }) => void (on_server = text));
    set_page_api({ host: "desktop", calls: { get_pad, update_pad } as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
    render(<>{text_page({ name: "pad", label: "Pad", field: "text" }).view([])}</>);
    await screen.findByRole("textbox", { name: "Pad" });

    reads_wait = true;
    on_server = "from the phone";
    act(() => data_watch.bump());
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Heading" })));
    await waitFor(() => expect(update_pad).toHaveBeenCalledWith({ text: "## start" }), { timeout: 3000 });
    await act(async () => waiting[0]!());

    expect(screen.getByRole("textbox", { name: "Pad" }).textContent).toBe("start");
  });
});
