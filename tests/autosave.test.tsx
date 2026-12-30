// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { create_autosaver, default_save_delay_in_milliseconds } from "../src/web/autosave.ts";
import { AutosaveText, SaveStatus, use_autosave } from "../src/web/react/autosave.tsx";
import { Dialogs } from "../src/web/react/dialog.tsx";
import { text_hash } from "../src/text_index.ts";
import { changed_since_typed } from "../src/typed_on.ts";
import type { SaveCheck } from "../src/web/text_saver.ts";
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
async function start_with_late_reads(save_time_in_milliseconds = 0) {
  let on_server = "start";
  let refuses_saves = false;
  const watch = create_watch();
  const read = () => {
    const answer = on_server;
    return new Promise<string>((resolve) => setTimeout(() => resolve(answer), read_time_in_milliseconds));
  };
  const save = async (text: string) => {
    if (refuses_saves) throw new Error("offline");
    if (save_time_in_milliseconds > 0) await new Promise((resolve) => setTimeout(resolve, save_time_in_milliseconds));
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

  it("shows a change made elsewhere that brings back the very text it ignored as too old", async () => {
    const { field, after, type, change_elsewhere } = await start_with_late_reads();
    change_elsewhere("from the phone");
    type(" typed");
    await after(700);
    change_elsewhere("from the phone");
    await after(5000);

    expect(field.current.text).toBe("from the phone");
  });

  it("ignores a read begun while the save was still on its way", async () => {
    const { seen, after, type, change_elsewhere } = await start_with_late_reads(500);
    type(" typed");
    await after(700);
    change_elsewhere("from the phone");
    await after(5000);

    expect(seen).toEqual(["start typed"]);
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

// ============================================================================
// Saves under way together
// ============================================================================

describe("create_autosaver", () => {
  // Each save waits until the test ends it.
  function start_saver() {
    const saves: { value: string; end: () => void; fail: () => void }[] = [];
    const states: string[] = [];
    const saver = create_autosaver<string>({ save: (value) => new Promise<void>((end, reject) => saves.push({ value, end, fail: () => reject(new Error("offline")) })), on_state: (state) => states.push(state) });
    const settle = () => vi.advanceTimersByTimeAsync(0);
    saver.change("older");
    void saver.flush();
    saver.change("newer");
    saver.leave();
    return { saver, saves, states, settle, sent: () => saves.map((save) => save.value) };
  }

  it("says which values waited: those due during another save, and those sent after one or once more", async () => {
    const sent: [string, boolean][] = [];
    const ends: (() => void)[] = [];
    const saver = create_autosaver<string>({ save: (value, _leaving, waited) => (sent.push([value, waited]), new Promise<void>((_, reject) => ends.push(() => reject(new Error("offline"))))) });
    saver.change("one");
    await pause();
    saver.change("typed as the page goes");
    saver.leave();
    saver.change("due before the page goes");
    await pause();
    saver.leave();
    expect(sent).toEqual([["one", false], ["typed as the page goes", false], ["due before the page goes", true]]);
    for (const end of ends) end();
    await vi.advanceTimersByTimeAsync(0);
    void saver.flush();
    expect(sent.at(-1)).toEqual(["due before the page goes", true]);
    saver.change("two");
    expect(sent).toHaveLength(4);
  });

  it("sends the newer value once more after both have ended, since the older one may have arrived last", async () => {
    const { saver, saves, states, settle, sent } = start_saver();
    expect(sent()).toEqual(["older", "newer"]);
    saves[1]!.end();
    await settle();
    expect(states.at(-1)).toBe("saving");
    saves[0]!.end();
    await settle();
    expect(sent()).toEqual(["older", "newer", "newer"]);
    expect(saver.has_unsaved()).toBe(true);
    saves[2]!.end();
    await settle();
    expect(states.at(-1)).toBe("saved");
    expect(saver.has_unsaved()).toBe(false);
  });

  it("does so when the older one ends first, or fails", async () => {
    for (const ends_well of [true, false]) {
      const { saves, states, settle, sent } = start_saver();
      if (ends_well) saves[0]!.end();
      else saves[0]!.fail();
      await settle();
      saves[1]!.end();
      await settle();
      expect(sent()).toEqual(["older", "newer", "newer"]);
      saves[2]!.end();
      await settle();
      expect(states.at(-1)).toBe("saved");
    }
  });

  it("says the save failed when the newer one did, and sends it on another try", async () => {
    const { saver, saves, states, settle, sent } = start_saver();
    saves[0]!.end();
    await settle();
    saves[1]!.fail();
    await settle();
    expect(states.at(-1)).toBe("failed");
    void saver.flush();
    expect(sent()).toEqual(["older", "newer", "newer"]);
  });
});

// ============================================================================
// A field that is left
// ============================================================================

describe("AutosaveText with keep_as", () => {
  beforeEach(() => localStorage.clear());
  const toggle_heading = () => act(() => void fireEvent.click(screen.getByRole("button", { name: "Heading" })));
  const shown = () => screen.getByRole("textbox", { name: "Pad" }).querySelector("h1, h2, h3") !== null;

  it("shows the words again when it opens before their save has ended, whatever the server still answers", async () => {
    let end_save = (): void => undefined;
    const save = vi.fn((_text: string) => new Promise<void>((resolve) => (end_save = resolve)));
    const field = <AutosaveText label="Pad" value="start" save={save} keep_as="left-while-saving" />;
    const { unmount } = render(field);
    toggle_heading();
    unmount();
    expect(save).toHaveBeenCalledWith("## start", expect.objectContaining({ typed_on: [text_hash("start")] }));

    render(field);
    expect(shown()).toBe(true);
    await act(async () => end_save());
    expect(shown()).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Saved");
  });

  it("offers words from an earlier visit once the text has changed since", async () => {
    localStorage.setItem("x-app-unsaved:changed-since:1", JSON.stringify({ text: "typed before", typed_at: Date.now(), typed_on: ["other"], save_id: "one", standing: "left", seen_at: 0 }));
    const save = vi.fn(async (_text: string, check?: SaveCheck) => {
      if (check!.save_id === "one") throw changed_since_typed("Pad", "start");
    });
    render(<AutosaveText label="Pad" value="start" save={save} keep_as="changed-since" />);
    const region = document.querySelector("[aria-live='polite']")!;
    expect(region.textContent).toBe("");
    await act(async () => undefined);
    const sentence = /^Pad as you left it here at .* was not saved, and it may have changed since. Using it replaces all of the text below, which stays in the history.$/;
    expect(region.textContent).toMatch(sentence);
    expect(screen.getAllByText(sentence)).toHaveLength(2);
    expect(save.mock.calls).toEqual([["typed before", { typed_on: ["other"], save_id: "one" }]]);

    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Use it instead" })));
    expect(save).toHaveBeenLastCalledWith("typed before", { typed_on: expect.arrayContaining([text_hash("start")]), save_id: expect.any(String) });
    expect(screen.queryByRole("button", { name: "Use it instead" })).toBeNull();
    expect(region.isConnected && region.textContent).toBe("");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Pad" }));
  });

  describe("where the page stands", () => {
    // What each scroll went to, and whether the text had its focus by then; it returns a promise, as newer browsers do.
    const scrolls: { to: string; is_focused: boolean }[] = [];
    beforeEach(() => {
      scrolls.length = 0;
      HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
        scrolls.push({ to: this.className, is_focused: document.activeElement?.getAttribute("role") === "textbox" });
        return Promise.resolve();
      } as typeof HTMLElement.prototype.scrollIntoView;
    });
    afterEach(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView);
    const open = async (name: string, save = async (): Promise<unknown> => undefined) => {
      const field = () => <AutosaveText label="Pad" value="start" save={save} keep_as={name} autofocus />;
      const { rerender } = render(field());
      await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Pad" }));
      return { redraw: () => rerender(field()) };
    };
    const keep = (name: string, standing: string) => localStorage.setItem(`x-app-unsaved:${name}:1`, JSON.stringify({ text: "typed before", typed_at: 1000, typed_on: ["other"], save_id: "one", standing, seen_at: 0 }));

    it("is at the notice once the text has its focus", async () => {
      keep("scroll-aside", "aside");
      await open("scroll-aside");
      expect(scrolls.at(-1)).toEqual({ to: "banner", is_focused: true });
    });

    it("goes to a notice that comes later", async () => {
      keep("scroll-later", "left");
      let refuse = (): void => undefined;
      await open("scroll-later", () => new Promise((_, reject) => (refuse = () => reject(changed_since_typed("Pad", "start")))));
      expect(scrolls).toEqual([]);
      await act(async () => refuse());
      expect(scrolls).toEqual([{ to: "banner", is_focused: true }]);
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Use it instead" })));
      expect(screen.queryByRole("button", { name: "Use it instead" })).toBeNull();
      expect(screen.getByRole("textbox", { name: "Pad" }).textContent).toBe("typed before");
    });

    it("does not go back to the same notice as the field is drawn again and later text is saved", async () => {
      keep("scroll-once", "aside");
      const save = vi.fn(async () => undefined);
      const { redraw } = await open("scroll-once", save);
      const before = scrolls.length;
      redraw();
      for (let saves = 1; saves <= 2; saves += 1) {
        toggle_heading();
        await pause();
        expect(save).toHaveBeenCalledTimes(saves);
      }
      expect(screen.getByRole("button", { name: "Use it instead" })).toBeTruthy();
      expect(scrolls).toHaveLength(before);
    });

    it("stays where it is without autofocus", async () => {
      keep("scroll-low", "aside");
      render(<AutosaveText label="Pad" value="start" save={async () => undefined} keep_as="scroll-low" />);
      await pause();
      expect(screen.getByRole("button", { name: "Use it instead" })).toBeTruthy();
      expect(scrolls).toEqual([]);
    });

    it("is left to the text without a notice", async () => {
      await open("scroll-none");
      expect(scrolls).toEqual([]);
    });
  });

  it("throws away the words the question was asked about, not ones set aside while it was open", async () => {
    const set_aside = (text: string, typed_at: number) => localStorage.setItem(`x-app-unsaved:thrown:${text}`, JSON.stringify({ text, typed_at, typed_on: [], save_id: text, standing: "aside", seen_at: 0 }));
    set_aside("seen", 1000);
    const field = (value: string) => <><AutosaveText label="Pad" value={value} save={async () => undefined} keep_as="thrown" /><Dialogs /></>;
    const { rerender } = render(field("start"));
    fireEvent.click(screen.getByRole("button", { name: "Throw away" }));
    set_aside("newer", 2000);
    rerender(field("from the phone"));
    const answers = screen.getAllByRole("button", { name: "Throw away", hidden: true });
    await act(async () => void fireEvent.click(answers.find((button) => button.closest("dialog"))!));
    expect(Object.keys(localStorage)).toEqual(["x-app-unsaved:thrown:newer"]);
  });

  // What the editor would spell anew, or adds a line of its own below, on writing.
  const awkward_texts: [string, string][] = [
    ["blank lines at its end", "start\n\n\n\n"],
    ["blank lines at both ends and between", "\n\nfirst\n\n\n\nsecond\n\n"],
    ["nothing but blank lines", "\n\n\n"],
    ["line ends of Windows", "first\r\n\r\nsecond\r\n"],
    ["a code block last", "start\n\n```js\nlet a = 1;\n```\n"],
    ["a code block that never closes", "```\nlet a = 1;\n\n"],
    ["a table last", "| a | b |\n|---|:-:|\n| 1 | 2 |\n\n"],
    ["HTML, a picture and a bare address", "<div>\nraw\n</div>\n\n![cat](cat.png)\n\nhttps://example.com/a_b\n\n"],
    ["other signs for lists and headings", "Title\n=====\n\n* one\n* two\n\n+ [ ] task\n\n3) three\n"],
  ];

  it.each(awkward_texts)("counts neither opening, entering nor leaving a text with %s as typing", async (_, text) => {
    const save = vi.fn(async () => undefined);
    const field = (value: string) => <AutosaveText label="Pad" value={value} save={save} keep_as={`drawn ${text}`} autofocus />;
    const { rerender, unmount } = render(field("start"));
    const enter_and_leave = async () => {
      const box = screen.getByRole("textbox", { name: "Pad" });
      act(() => {
        box.focus();
        fireEvent.click(box);
        box.blur();
      });
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    };
    await enter_and_leave();
    rerender(field(text));
    await enter_and_leave();
    unmount();
    render(field(text));
    await enter_and_leave();

    expect(save).not.toHaveBeenCalled();
    expect(localStorage).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toBe("Saved");
    expect(screen.queryByRole("button", { name: "Use it instead" })).toBeNull();
  });

  it.each(awkward_texts)("saves kept words with %s once, just as they were kept", async (_, text) => {
    localStorage.setItem(`x-app-unsaved:kept ${text}:1`, JSON.stringify({ text, typed_at: 1, typed_on: [text_hash("start")], save_id: "one", standing: "left", seen_at: 0 }));
    const save = vi.fn(async (_text: string) => undefined);
    const field = (value: string) => <AutosaveText label="Pad" value={value} save={save} keep_as={`kept ${text}`} />;
    const { rerender } = render(field("start"));
    await pause();
    rerender(field(text));
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    expect(save.mock.calls.map(([saved]) => saved)).toEqual([text]);
    expect(localStorage).toHaveLength(0);
  });

  it("does not undo to the text of an earlier visit", async () => {
    const save = vi.fn(async (_text: string) => undefined);
    const field = (value: string) => <AutosaveText label="Pad" value={value} save={save} keep_as="undo" />;
    const { unmount } = render(field("start"));
    toggle_heading();
    await pause();
    unmount();
    render(field("from the phone"));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Pad" }), { key: "z", code: "KeyZ", ctrlKey: true });
    await pause();
    expect(screen.getByRole("textbox", { name: "Pad" }).textContent).toBe("from the phone");
    expect(save.mock.calls.map(([text]) => text)).toEqual(["## start"]);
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
    rerender(<SaveStatus state="failed" refusal="The text is too long." on_retry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain("Not saved: The text is too long.");
  });
});
