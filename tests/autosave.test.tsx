// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { default_save_delay_in_milliseconds } from "../src/web/autosave.ts";
import { SaveStatus, use_autosave } from "../src/web/react/autosave.tsx";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const pause = () => act(async () => void (await vi.advanceTimersByTimeAsync(default_save_delay_in_milliseconds)));

function start(save: (text: string) => Promise<unknown>) {
  return renderHook(({ stored }: { stored: string }) => use_autosave(stored, save), { initialProps: { stored: "old" } });
}

describe("use_autosave", () => {
  it("saves once typing pauses", async () => {
    const save = vi.fn(async () => undefined);
    const { result } = start(save);
    act(() => result.current.change("n"));
    act(() => result.current.change("new"));
    expect(save).not.toHaveBeenCalled();
    await pause();
    expect(save.mock.calls).toEqual([["new"]]);
    expect(result.current.state).toBe("saved");
  });

  it("saves at once when the page goes", () => {
    const save = vi.fn(async () => undefined);
    const { result, unmount } = start(save);
    act(() => result.current.change("new"));
    unmount();
    expect(save.mock.calls).toEqual([["new"]]);
  });

  it("saves at once when the browser puts the page away, and takes changes from elsewhere once it is shown again", async () => {
    const save = vi.fn(async () => undefined);
    const { result, rerender } = start(save);
    act(() => result.current.change("new"));
    await act(async () => void window.dispatchEvent(new Event("pagehide")));
    expect(save.mock.calls).toEqual([["new"]]);
    rerender({ stored: "new, and more from the phone" });
    expect(result.current.text).toBe("new, and more from the phone");
  });

  it("takes a change from elsewhere, but never over unsaved typing", async () => {
    const { result, rerender } = start(async () => undefined);
    rerender({ stored: "from the phone" });
    expect(result.current.text).toBe("from the phone");
    act(() => result.current.change("typing"));
    rerender({ stored: "from the phone again" });
    expect(result.current.text).toBe("typing");
  });

  it("sends what was typed during a save after it, never beside it", async () => {
    const waiting: (() => void)[] = [];
    const save = vi.fn((_text: string) => new Promise<void>((done) => waiting.push(done)));
    const { result } = start(save);
    act(() => result.current.change("one"));
    await pause();
    act(() => result.current.change("two"));
    await pause();
    expect(save.mock.calls).toEqual([["one"]]);
    await act(async () => waiting[0]!());
    expect(save.mock.calls).toEqual([["one"], ["two"]]);
    await act(async () => waiting[1]!());
    expect(result.current.state).toBe("saved");
  });

  it("says when a save failed and keeps the text for another try", async () => {
    const save = vi.fn(async (_text: string) => undefined).mockRejectedValueOnce(new Error("offline"));
    const { result } = start(save);
    act(() => result.current.change("new"));
    await pause();
    expect(result.current.state).toBe("failed");
    await act(async () => result.current.flush());
    expect(result.current.state).toBe("saved");
    expect(save).toHaveBeenLastCalledWith("new");
  });
});

describe("SaveStatus", () => {
  it("says it is saved, and offers another try once a save failed", () => {
    const retry = vi.fn();
    const { rerender } = render(<SaveStatus state="saved" on_retry={retry} />);
    expect(screen.getByRole("status").textContent).toBe("Saved");
    rerender(<SaveStatus state="failed" on_retry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain("Not saved");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
