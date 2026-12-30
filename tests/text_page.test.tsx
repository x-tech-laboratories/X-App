// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { args_body } from "../src/api_spec.ts";
import type { PageApi } from "../src/app/protocol.ts";
import { data_watch, set_page_api } from "../src/app/web/page.ts";
import { text_hash } from "../src/text_index.ts";
import { changed_since_typed } from "../src/typed_on.ts";
import { text_page } from "../src/app/web/text_page.tsx";

afterEach(() => cleanup());

// The arguments a call was given by name, as its server reads them.
const given = (args: unknown) => JSON.parse(args_body([args])) as { changes: { text: string }; typed_on: string[]; save_id: string };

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
    // Nothing stands between the heading and the text, which would take room there.
    expect(screen.getByRole("banner").nextElementSibling!.contains(screen.getByRole("textbox", { name: "Pad" }))).toBe(true);
    expect(document.querySelector("[aria-live='polite']")!.className).toBe("visually-hidden");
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
    const update_pad = vi.fn(async (args: unknown) => void (on_server = given(args).changes.text));
    set_page_api({ host: "desktop", calls: { get_pad, update_pad } as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
    render(<>{text_page({ name: "pad", label: "Pad", field: "text" }).view([])}</>);
    await screen.findByRole("textbox", { name: "Pad" });

    reads_wait = true;
    on_server = "from the phone";
    act(() => data_watch.bump());
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Heading" })));
    await waitFor(() => expect(on_server).toBe("## start"), { timeout: 3000 });
    await act(async () => waiting[0]!());

    expect(screen.getByRole("textbox", { name: "Pad" }).textContent).toBe("start");
  });

  it("keeps what was typed when the page is left while its save is on the way, and shows it on coming back", async () => {
    localStorage.clear();
    const saves: (() => void)[] = [];
    const update_note = vi.fn((_args: unknown) => new Promise<void>((resolve) => saves.push(resolve)));
    set_page_api({ host: "desktop", calls: { get_note: async () => ({ id: "note", text: "start" }), update_note } as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
    const view = <>{text_page({ name: "note", label: "Note", field: "text" }).view([])}</>;
    const { unmount } = render(view);
    await screen.findByRole("textbox", { name: "Note" });
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Heading" })));
    unmount();
    expect(given(update_note.mock.calls[0]![0]).changes).toEqual({ text: "## start" });
    expect(Object.keys(localStorage)).toHaveLength(1);

    render(view);
    expect((await screen.findByRole("textbox", { name: "Note" })).querySelector("h2")?.textContent).toBe("start");
    await act(async () => saves[0]!());
    expect(screen.getByRole("status").textContent).toBe("Saved");
    expect(Object.keys(localStorage)).toHaveLength(0);
  });

  it.each([["desktop", "desktop|"], ["web", "http://localhost:3000/pads/|"]] as const)("names its kept words the same after an update of the app, on the %s", async (host, address) => {
    localStorage.clear();
    const names = new Set<string>();
    const update_memo = vi.fn(async () => { throw new Error("offline"); });
    for (const page_address of ["/pads/", "/pads/index.html"]) {
      history.replaceState(null, "", page_address);
      set_page_api({ host, calls: { get_memo: async () => ({ id: "memo", text: "start" }), update_memo } as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
      const { unmount } = render(<>{text_page({ name: "memo", label: "Memo", field: "text" }).view([])}</>);
      await screen.findByRole("textbox", { name: "Memo" });
      act(() => void fireEvent.click(screen.getByRole("button", { name: "Heading" })));
      await waitFor(() => expect(update_memo).toHaveBeenCalled(), { timeout: 3000 });
      for (const name of Object.keys(localStorage)) names.add(name.replace(/:[^:]*$/, ""));
      unmount();
    }
    history.replaceState(null, "", "/");
    expect([...names]).toEqual([`x-app-unsaved:${address}|memo|text`]);
  });

  it("keeps the words of another server a window works on apart", async () => {
    localStorage.clear();
    for (const current of ["local", "remote-1"]) {
      const connections = { list_connections: async () => ({ connections: [], current }) } as unknown as NonNullable<PageApi["connections"]>;
      set_page_api({ host: "desktop", connections, calls: { get_page: async () => ({ id: "page", text: "start" }), update_page: async () => { throw new Error("offline"); } } as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
      const { unmount } = render(<>{text_page({ name: "page", label: "Page", field: "text" }).view([])}</>);
      await screen.findByRole("textbox", { name: "Page" });
      act(() => void fireEvent.click(screen.getByRole("button", { name: "Heading" })));
      unmount();
    }
    expect(Object.keys(localStorage).map((name) => name.replace(/:[^:]*$/, "")).sort()).toEqual(["x-app-unsaved:desktop|local|page|text", "x-app-unsaved:desktop|remote-1|page|text"]);
  });

  it.each([
    ["naming the other text", changed_since_typed("Draft", "from the phone")],
    ["in order and without a text, on a server that knows no names of texts", new Error("unknown argument typed_on, save_id")],
  ])("sends words just typed again once they were refused, %s", async (_, refusal) => {
    localStorage.clear();
    const update_draft = vi.fn(async (..._args: unknown[]) => {
      if (update_draft.mock.calls.length === 1) throw refusal;
    });
    set_page_api({ host: "web", calls: { get_draft: async () => ({ id: "draft", text: "start" }), update_draft } as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
    render(<>{text_page({ name: "draft", label: "Draft", field: "text" }).view([])}</>);
    await screen.findByRole("textbox", { name: "Draft" });
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Heading" })));
    await waitFor(() => expect(update_draft).toHaveBeenCalledTimes(2), { timeout: 3000 });
    const { changes, typed_on, save_id } = given(update_draft.mock.calls[0]![0]);
    const [again, ...others] = update_draft.mock.calls[1]!;
    if (refusal.message.startsWith("unknown")) expect([again, ...others]).toEqual([changes, null, save_id]);
    else expect(given(again)).toEqual({ changes, typed_on: [...typed_on, text_hash("from the phone")], save_id });
    expect(screen.queryByRole("button", { name: "Use it instead" })).toBeNull();
  });

  it("asks a save that nobody typed for to be made only over the text it was typed on, and reads again when refused", async () => {
    localStorage.clear();
    let on_server = "start";
    let is_away = true;
    const update_list = vi.fn(async (..._args: unknown[]) => {
      throw is_away ? new Error("offline") : changed_since_typed("List", "from the phone");
    });
    set_page_api({ host: "web", calls: { get_list: async () => ({ id: "list", text: on_server }), update_list } as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
    render(<>{text_page({ name: "list", label: "List", field: "text" }).view([])}</>);
    await screen.findByRole("textbox", { name: "List" });
    act(() => void fireEvent.click(screen.getByRole("button", { name: "Heading" })));
    const again = await screen.findByRole("button", { name: "Try again" }, { timeout: 3000 });
    is_away = false;
    on_server = "from the phone";
    await act(async () => void fireEvent.click(again));

    const [first, second] = update_list.mock.calls;
    expect(given(first![0])).toEqual({ changes: { text: "## start" }, typed_on: [text_hash("start")], save_id: expect.any(String) });
    expect(second).toEqual(first);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "List" }).textContent).toBe("from the phone"));
    expect(screen.getByRole("button", { name: "Use it instead" })).toBeTruthy();
  });
});
