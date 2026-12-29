// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { default_save_delay_in_milliseconds } from "../src/web/autosave.ts";
import { SaveStatus, use_autosave } from "../src/web/react/autosave.tsx";
import { use_resource } from "../src/web/react/states.tsx";
import { create_watch } from "../src/web/watch.ts";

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

// ============================================================================
// Late reads
// ============================================================================

const read_time_in_milliseconds = 900;

// A field whose server answers each read late, with what was stored when it was asked, and which reads again after every change.
async function start_with_late_reads() {
  let on_server = "start";
  let refuses_saves = false;
  const watch = create_watch();
  const read = () => {
    const answer = on_server;
    return new Promise<string>((resolve) => setTimeout(() => resolve(answer), read_time_in_milliseconds));
  };
  const save = async (text: string) => {
    if (refuses_saves) throw new Error("offline");
    on_server = text;
    watch.bump();
  };
  const seen: string[] = [];
  const { result } = renderHook(() => {
    const stored = use_resource(read, [], { watch });
    const field = use_autosave(stored.data ?? "", save, stored.current_at);
    if (seen.at(-1) !== field.text) seen.push(field.text);
    return field;
  });
  // In steps, since React draws what one act changed only once, at its end.
  const after = async (milliseconds: number) => {
    for (let passed = 0; passed < milliseconds; passed += 100) await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
  };
  await after(read_time_in_milliseconds);
  seen.length = 0;
  return {
    field: result,
    seen,
    after,
    type: (text: string) => act(() => result.current.change(result.current.text + text)),
    change_elsewhere: (text: string) => act(() => {
      on_server = text;
      watch.bump();
    }),
    refuse_saves: () => void (refuses_saves = true),
    on_server: () => on_server,
  };
}

describe("use_autosave with reads answered late", () => {
  it("shows the saved text throughout when a read begun before the save is answered after it", async () => {
    const { seen, after, type, change_elsewhere, on_server } = await start_with_late_reads();
    change_elsewhere("from the phone");
    type(" typed");
    await after(5000);

    expect(seen).toEqual(["start typed"]);
    expect(on_server()).toBe("start typed");
  });

  it("builds on the saved text what is typed once such a read was answered", async () => {
    const { field, after, type, change_elsewhere, on_server } = await start_with_late_reads();
    change_elsewhere("from the phone");
    type(" typed");
    await after(read_time_in_milliseconds + 100);
    type(" more");
    await after(5000);

    expect(on_server()).toBe("start typed more");
    expect(field.current.text).toBe("start typed more");
  });

  it("shows a change made elsewhere after the save, even one that brings the older text back", async () => {
    const { field, after, type, change_elsewhere } = await start_with_late_reads();
    change_elsewhere("from the phone");
    type(" typed");
    await after(read_time_in_milliseconds + 100);
    change_elsewhere("from the phone");
    await after(5000);

    expect(field.current.text).toBe("from the phone");
  });

  it("keeps the typed text and says so when its save fails while a read is under way", async () => {
    const { field, after, type, change_elsewhere, refuse_saves } = await start_with_late_reads();
    refuse_saves();
    change_elsewhere("from the phone");
    type(" typed");
    await after(5000);

    expect(field.current.text).toBe("start typed");
    expect(field.current.state).toBe("failed");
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
