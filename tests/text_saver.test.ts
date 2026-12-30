// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { text_hash } from "../src/text_index.ts";
import { changed_since_typed } from "../src/typed_on.ts";
import { ApiError } from "../src/web/api.ts";
import { create_kept_words, type KeptWordsStorage } from "../src/web/kept_words.ts";
import { LoginNeeded } from "../src/web/states.ts";
import { create_text_saver, type SaveCheck, type TextSaver } from "../src/web/text_saver.ts";

const record = "https://pad.example.org/|pad|text";
const listeners = vi.spyOn(window, "addEventListener");

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  for (const [name, listener] of listeners.mock.calls) window.removeEventListener(name, listener);
  listeners.mockClear();
  vi.useRealTimers();
});

// ============================================================================
// A server and its pages
// ============================================================================

// A server with one text and the saves it has made, whose answers can fail, and the pages open on it. An older one refuses typed_on, as it does any argument it lacks.
function start(on_server = "start", storage: KeptWordsStorage | undefined = localStorage) {
  const server = { text: on_server, made: new Set<string>(), tries: [] as string[], checks: [] as SaveCheck[], failure: null as Error | null, is_older: false };
  const pages: { saver: TextSaver; is_shown: boolean }[] = [];
  const reload = () => {
    for (const { saver, is_shown } of pages) if (is_shown) saver.offer(server.text);
  };
  const arrive = (text: string, { typed_on, save_id }: SaveCheck) => {
    if (typed_on && server.is_older) throw new ApiError("unknown argument typed_on, save_id", 400);
    if (server.is_older || !server.made.has(save_id)) {
      if (typed_on && text !== server.text && !typed_on.includes(text_hash(server.text))) throw changed_since_typed("Pad", server.text);
      server.text = text;
      server.made.add(save_id);
    }
    setTimeout(reload, 1);
  };
  const save = async (text: string, check?: SaveCheck) => {
    server.tries.push(text);
    server.checks.push(check!);
    if (server.failure) throw server.failure;
    arrive(text, check!);
  };
  const open_page = () => {
    const saver = create_text_saver(server.text, record, storage);
    saver.save_with(save);
    const shown = { saver, is_shown: true };
    pages.push(shown);
    const open_field = () => {
      shown.is_shown = true;
      const close = saver.open();
      saver.offer(server.text);
      return () => {
        shown.is_shown = false;
        close();
      };
    };
    return { saver, open_field, close_field: open_field() };
  };
  const change_elsewhere = (text: string) => {
    server.text = text;
    reload();
  };
  return { server, open_page, change_elsewhere, arrive };
}

const offline = () => new Error("offline");
const on = (...texts: string[]) => texts.map(text_hash);
const later = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds);
const drop_seen = (saver: TextSaver) => saver.drop_set_aside(saver.view().set_aside!);
const put_back_seen = (saver: TextSaver) => saver.put_back(saver.view().set_aside!);
const kept_texts = () => Object.values({ ...localStorage } as Record<string, string>).map((raw) => (JSON.parse(raw) as { text: string }).text).sort();
const put_pages_away = () => window.dispatchEvent(new Event("pagehide"));
const show_pages_again = () => window.dispatchEvent(new Event("pageshow"));

// Types words while saves fail, then brings the server back.
async function type_while_offline({ server }: ReturnType<typeof start>, saver: TextSaver, text: string) {
  server.failure = offline();
  saver.change(text);
  await later(600);
}

// ============================================================================
// Trying again
// ============================================================================

describe("a save that fails", () => {
  it("is tried again after its field is gone, less and less often, until the server has the text", async () => {
    const world = start();
    const { saver, close_field } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    expect(saver.view().state).toBe("failed");
    close_field();
    await later(300_000);
    expect(world.server.tries.length).toBeGreaterThan(5);
    expect(world.server.tries.length).toBeLessThan(12);
    expect(kept_texts()).toEqual(["start typed"]);

    world.server.failure = null;
    await later(60_000);
    expect(world.server.text).toBe("start typed");
    expect(saver.view().state).toBe("saved");
    expect(kept_texts()).toEqual([]);
  });

  it("waits a minute at most between tries, and tries nothing more on a page shown that was never put away", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    await later(1_800_000);
    const tries = world.server.tries.length;
    await later(600_000);
    expect(world.server.tries.length - tries).toBeGreaterThanOrEqual(9);
    const before_shown = world.server.tries.length;
    show_pages_again();
    await later(0);
    expect(world.server.tries).toHaveLength(before_shown);
  });

  it("starts with short waits again after the next change", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    await later(300_000);
    saver.change("start typed more");
    await later(600);
    world.server.failure = null;
    await later(5000);
    expect(world.server.text).toBe("start typed more");
  });

  it("goes on being tried after the browser's storage was cleared", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    localStorage.clear();
    await later(5000);
    expect(kept_texts()).toEqual(["start typed"]);
    world.server.failure = null;
    await later(10_000);
    expect(world.server.text).toBe("start typed");
  });

  it("is made over an earlier try that arrived though its answer was lost", async () => {
    const { server, open_page } = start();
    const { saver } = open_page();
    server.failure = offline();
    saver.change("start typed");
    await later(600);
    server.text = "start typed";
    saver.change("start");
    await later(600);
    server.failure = null;
    await later(5000);
    expect(server.text).toBe("start");
    expect(saver.view()).toMatchObject({ state: "saved", set_aside: null });
  });

  it("waits for a field to open again when nobody is signed in", async () => {
    const passed_on = vi.spyOn(Promise, "reject").mockReturnValue(Promise.resolve() as unknown as Promise<never>);
    const { server, open_page } = start();
    const { saver, open_field, close_field } = open_page();
    server.failure = new LoginNeeded();
    saver.change("start typed");
    await later(600);
    close_field();
    await later(600_000);
    expect(server.tries).toEqual(["start typed"]);

    server.failure = null;
    open_field();
    await later(0);
    expect(server.text).toBe("start typed");
    expect(passed_on).toHaveBeenCalledOnce();
    passed_on.mockRestore();
  });

  it("is given up once the server refuses for good, saying why, the words staying kept", async () => {
    const { server, open_page } = start();
    const { saver } = open_page();
    server.failure = new ApiError("Request body is too large", 413);
    saver.change("start typed");
    await later(600_000);
    expect(server.tries).toHaveLength(1);
    expect(saver.view()).toMatchObject({ state: "failed", refusal: "The text is too long for the server.", text: "start typed" });
    expect(kept_texts()).toEqual(["start typed"]);

    server.failure = null;
    await saver.flush();
    expect(saver.view()).toMatchObject({ state: "saved", refusal: null });
  });

  it("is tried again, and never forgotten, in a browser that keeps nothing", async () => {
    const full = { length: 0, key: () => null, getItem: () => null, removeItem: () => undefined, setItem: () => { throw new Error("full"); } };
    const world = start("start", full);
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    await later(5000);
    expect(saver.view()).toMatchObject({ text: "from the phone", set_aside: { text: "start typed" } });
  });
});

// ============================================================================
// A text that has changed since
// ============================================================================

describe("words the server's text has moved on from", () => {
  it.each(["in the open field", "after the field was left"])("are set aside, never saved over the newer text, %s", async (where) => {
    const world = start();
    const { saver, open_field, close_field } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    if (where !== "in the open field") close_field();
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    await later(60_000);
    if (where !== "in the open field") open_field();
    expect(world.server.text).toBe("from the phone");
    expect(saver.view()).toMatchObject({ text: "from the phone", state: "saved", set_aside: { text: "start typed" } });
    expect(kept_texts()).toEqual(["start typed"]);
  });

  it("stay set aside whatever is typed and saved beside them", async () => {
    const world = start();
    const { saver, open_field, close_field } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    close_field();
    await later(0);
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    open_field();
    await later(0);
    saver.change("from the phone N");
    expect(kept_texts()).toEqual(["from the phone N", "start typed"]);
    await later(5000);
    expect(world.server.text).toBe("from the phone N");
    expect(saver.view().set_aside?.text).toBe("start typed");
    expect(kept_texts()).toEqual(["start typed"]);
  });

  it("are set aside once, with what was typed on them while the server was asked", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    const flushed = saver.flush();
    saver.change("start typed on");
    await flushed;
    await later(1000);
    expect(world.server.text).toBe("from the phone");
    expect(kept_texts()).toEqual(["start typed on"]);
  });

  it("are put in a storage that was full as soon as the item they came from is gone", () => {
    const items = new Map<string, string>();
    const with_room_for_one = {
      get length() { return items.size; },
      key: (index: number) => [...items.keys()][index] ?? null,
      getItem: (name: string) => items.get(name) ?? null,
      removeItem: (name: string) => void items.delete(name),
      setItem: (name: string, value: string) => {
        if (items.size > 0 && !items.has(name)) throw new Error("full");
        items.set(name, value);
      },
    };
    const kept = create_kept_words(record, with_room_for_one);
    const words = { text: "typed", typed_at: 1, typed_on: [], save_id: "1" };
    kept.keep_own(words, false);
    kept.set_aside(words);
    kept.drop_own();
    expect([...items.values()].map((raw) => JSON.parse(raw) as object)).toEqual([expect.objectContaining({ text: "typed", standing: "aside" })]);
  });

  it("are kept once when set aside twice", () => {
    const kept = create_kept_words(record, localStorage);
    const words = { text: "typed", typed_at: 1, typed_on: [], save_id: "1" };
    kept.set_aside(words);
    kept.set_aside({ ...words, typed_at: 2, save_id: "2" });
    expect(kept_texts()).toEqual(["typed"]);
  });

  it("are used in place of the text when asked, or thrown away, one after the other", async () => {
    const world = start();
    const { saver } = world.open_page();
    for (const words of ["first", "second"]) {
      await type_while_offline(world, saver, words);
      world.change_elsewhere(`from the phone after the ${words.length}`);
      world.server.failure = null;
      await later(60_000);
    }
    expect(saver.view().set_aside?.text).toBe("second");
    drop_seen(saver);
    expect(saver.view().set_aside?.text).toBe("first");
    await put_back_seen(saver);
    await later(1);
    expect(saver.view()).toMatchObject({ text: "first", state: "saved", set_aside: null });
    expect(world.server.text).toBe("first");
    expect(kept_texts()).toEqual([]);
  });

  it("are shown when used while nothing can be saved, what was typed now being kept in turn", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    await later(5000);
    await type_while_offline(world, saver, "typed now");
    await put_back_seen(saver);
    expect(saver.view()).toMatchObject({ text: "start typed", state: "failed", set_aside: null });
    expect(kept_texts()).toEqual(["start typed", "typed now"]);

    world.server.failure = null;
    await later(10_000);
    expect(world.server.text).toBe("start typed");
    expect(saver.view().set_aside?.text).toBe("typed now");
  });

  it("are settled as the ones the notice shows, though another page set others aside since", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    await later(5000);
    for (const settle of [() => drop_seen(saver), () => void put_back_seen(saver)]) {
      const shown = saver.view().set_aside!.text;
      const unseen = `unseen after ${shown}`;
      localStorage.setItem(`x-app-unsaved:${record}:${unseen}`, JSON.stringify({ text: unseen, typed_at: Date.now(), typed_on: [], save_id: unseen, standing: "aside", seen_at: Date.now() }));
      settle();
      expect(kept_texts()).toContain(unseen);
      expect(saver.view().set_aside?.text).toBe(unseen);
    }
  });

  it("stay when others were set aside while the person was asked, only the ones they saw being settled", async () => {
    const world = start();
    const { saver } = world.open_page();
    for (const [settle, left] of [["drop", "newer for drop"], ["use", "newer for use"]] as const) {
      localStorage.clear();
      await type_while_offline(world, saver, `seen for ${settle}`);
      world.change_elsewhere(`from the phone for ${settle}`);
      world.server.failure = null;
      await later(10_000);
      const seen = saver.view().set_aside!;
      expect(seen.text).toBe(`seen for ${settle}`);
      await type_while_offline(world, saver, left);
      world.change_elsewhere(`from the phone again for ${settle}`);
      world.server.failure = null;
      await later(10_000);
      expect(saver.view().set_aside?.text).toBe(left);
      if (settle === "drop") saver.drop_set_aside(seen);
      else await saver.put_back(seen);
      expect(kept_texts()).toEqual([left]);
      expect(saver.view().set_aside?.text).toBe(left);
      expect(world.server.text).toBe(settle === "drop" ? "from the phone again for drop" : "seen for use");
      drop_seen(saver);
    }
  });

  it("are gone once the server's text is the same", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    await later(5000);
    world.change_elsewhere("start typed");
    expect(saver.view().set_aside).toBeNull();
    expect(kept_texts()).toEqual([]);
  });
});

// ============================================================================
// Which saves go over another text
// ============================================================================

describe("a save over a text its words were not typed on", () => {
  const typed_ons = (checks: SaveCheck[]) => checks.map(({ typed_on }) => typed_on);

  it("is made only once the server refused words just typed, also after an earlier save failed", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    world.server.failure = null;
    saver.change("start typed on");
    await later(600);
    expect(typed_ons(world.server.checks)).toEqual([on("start"), on("start", "start typed")]);

    world.server.text = "from the phone";
    saver.change("start typed on and on");
    await later(600);
    expect(typed_ons(world.server.checks).slice(2)).toEqual([on("start typed on"), on("start typed on", "from the phone")]);
    expect(world.server.text).toBe("start typed on and on");
    expect(saver.view().set_aside).toBeNull();
  });

  it("is made for words typed on during it, so typing goes on over the other text", async () => {
    const world = start();
    const { saver } = world.open_page();
    saver.save_with(async (text, check) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      world.arrive(text, check!);
    });
    saver.change("start A");
    world.server.text = "from the phone";
    await later(700);
    saver.change("start A B");
    await later(10_000);
    expect(world.server.text).toBe("start A B");
    expect(saver.view()).toMatchObject({ state: "saved", set_aside: null });
  });

  it("names the text it goes over, so it replaces none written later when it comes late or twice", async () => {
    const world = start();
    const { saver } = world.open_page();
    const sent: [string, SaveCheck][] = [];
    saver.save_with(async (text, check) => {
      sent.push([text, check!]);
      world.arrive(text, check!);
    });
    world.server.text = "from the phone";
    saver.change("start typed");
    await later(600);
    expect(world.server.text).toBe("start typed");
    world.change_elsewhere("long after");
    for (const [text, check] of sent) world.arrive(text, check);
    expect(world.server.text).toBe("long after");
    expect(() => world.arrive("start typed", { ...sent.at(-1)![1], save_id: "late, not made before" })).toThrow("has changed since");
  });

  it("is made over a text that came between as well, but not without end", async () => {
    const world = start();
    const { saver } = world.open_page();
    let changes = 0;
    let sent = 0;
    const save_while_others_write = (most: number) => saver.save_with(async (text, check) => {
      sent += 1;
      if (changes < most) world.server.text = `other ${(changes += 1)}`;
      world.arrive(text, check!);
    });
    save_while_others_write(2);
    saver.change("start typed");
    await later(600);
    expect(sent).toBe(3);
    expect(world.server.text).toBe("start typed");

    changes = 0;
    sent = 0;
    save_while_others_write(Infinity);
    saver.change("start typed more");
    await later(1000);
    expect(sent).toBe(4);
    expect(saver.view().set_aside?.text).toBe("start typed more");
  });

  it("is not made once the refusal took long to come, nor when the browser sent the first save again by itself", async () => {
    const world = start();
    const { saver } = world.open_page();
    saver.save_with(async (text, check) => {
      await new Promise((resolve) => setTimeout(resolve, 20_000));
      world.arrive(text, check!);
    });
    saver.change("start typed");
    await later(1000);
    world.change_elsewhere("from the phone");
    await later(60_000);
    expect(world.server.text).toBe("from the phone");
    expect(saver.view().set_aside?.text).toBe("start typed");
  });

  // The first save hangs and then fails or succeeds; what is typed meanwhile is saved only after it.
  it.each([["fails", "in the open field"], ["fails", "after the field was left"], ["succeeds", "in the open field"]])("is not made for words that waited behind one that %s, %s", async (end, where) => {
    const world = start();
    const { saver, close_field } = world.open_page();
    const saved: SaveCheck[] = [];
    let end_first = (): void => undefined;
    saver.save_with((_text, check) => {
      saved.push(check!);
      return new Promise<void>((resolve, reject) => (end_first = end === "fails" ? () => reject(offline()) : resolve));
    });
    saver.change("start A");
    await later(600);
    saver.change("start A B");
    await later(1000);
    if (where !== "in the open field") close_field();
    world.server.text = "from the phone";
    saver.save_with(async (text, check) => {
      saved.push(check!);
      world.arrive(text, check!);
    });
    end_first();
    await later(60_000);
    expect(typed_ons(saved)).toEqual([on("start"), on("start", "start A")]);
    expect(world.server.text).toBe("from the phone");
    expect(kept_texts()).toEqual(["start A B"]);
  });

  it("is not made when the timer comes late, such as after the computer slept", async () => {
    const world = start();
    const { saver } = world.open_page();
    saver.change("start typed");
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    world.server.text = "from the phone";
    await later(600);
    expect(world.server.text).toBe("from the phone");
    expect(saver.view().set_aside?.text).toBe("start typed");
  });

  it("is not made for a save that newer words were sent beside as the page was hidden", async () => {
    const world = start();
    const { saver } = world.open_page();
    let refuse_first = (): void => undefined;
    const saved: SaveCheck[] = [];
    saver.save_with((_text, check) => new Promise<void>((_, reject) => {
      saved.push(check!);
      refuse_first = () => reject(changed_since_typed("Pad", "start A B"));
    }));
    saver.change("start A");
    await later(600);
    saver.change("start A B");
    saver.save_with(async (text, check) => {
      saved.push(check!);
      world.arrive(text, check!);
    });
    put_pages_away();
    refuse_first();
    await later(1000);
    expect(saved.map(({ typed_on }) => typed_on)).toEqual([on("start"), on("start", "start A"), on("start", "start A")]);
    expect(saved[2]!.save_id).not.toBe(saved[1]!.save_id);
    expect(world.server.text).toBe("start A B");
    expect(kept_texts()).toEqual([]);
  });

  it("is made once more after an older save sent beside it, which may have brought back what was taken away", async () => {
    const world = start();
    const { saver } = world.open_page();
    let bring_first = (): void => undefined;
    saver.save_with((text, check) => new Promise<void>((resolve) => (bring_first = () => resolve(world.arrive(text, check!)))));
    saver.change("start A");
    await later(600);
    saver.save_with(async (text, check) => world.arrive(text, check!));
    saver.change("start");
    put_pages_away();
    await later(0);
    bring_first();
    await later(1000);
    expect(world.server.text).toBe("start");
    expect(saver.view().text).toBe("start");
  });

  it("makes that one more save only once when its answer is lost and its words are taken away meanwhile", async () => {
    const world = start();
    const { saver } = world.open_page();
    let end_first = (): void => undefined;
    saver.save_with(() => new Promise<void>((_, reject) => (end_first = () => reject(offline()))));
    saver.change("start A");
    await later(600);
    saver.save_with(async (text, check) => world.arrive(text, check!));
    saver.change("start A B");
    put_pages_away();
    await later(0);
    const ids: string[] = [];
    saver.save_with(async (text, check) => {
      ids.push(check!.save_id);
      world.arrive(text, check!);
      if (ids.length > 1) return;
      world.server.text = "start A";
      throw offline();
    });
    end_first();
    await later(0);
    show_pages_again();
    await later(60_000);
    expect(ids).toEqual([ids[0], ids[0]]);
    expect(world.server.text).toBe("start A");
  });

  it("sets nothing aside when that one more save finds a text written after both", async () => {
    const world = start();
    const { saver } = world.open_page();
    let end_first = (): void => undefined;
    saver.save_with(() => new Promise<void>((_, reject) => (end_first = () => reject(offline()))));
    saver.change("start A");
    await later(600);
    saver.save_with(async (text, check) => world.arrive(text, check!));
    saver.change("start A B");
    put_pages_away();
    await later(0);
    world.server.text = "from the phone";
    end_first();
    await later(1000);
    expect(world.server.text).toBe("from the phone");
    expect(kept_texts()).toEqual([]);
  });

  it("is not made for words used from the notice, which go over the text shown and no other", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    await later(5000);
    world.server.text = "from the phone, once more";
    await put_back_seen(saver);
    expect(world.server.text).toBe("from the phone, once more");
    expect(saver.view().set_aside?.text).toBe("start typed");
    world.change_elsewhere("from the phone, once more");
    await put_back_seen(saver);
    expect(world.server.text).toBe("start typed");
  });
});

// ============================================================================
// A server older than typed_on
// ============================================================================

describe("on a server that does not know typed_on", () => {
  function start_older() {
    const world = start();
    world.server.is_older = true;
    return world;
  }

  it("goes on saving what is typed, also what waited a moment behind another save", async () => {
    const world = start_older();
    const { saver } = world.open_page();
    saver.save_with(async (text, check) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      world.arrive(text, check!);
    });
    for (const text of ["s", "st", "sta", "star"]) {
      saver.change(text);
      await later(700);
    }
    await later(5000);
    expect(world.server.text).toBe("star");
    expect(saver.view()).toMatchObject({ state: "saved", set_aside: null });
    expect(kept_texts()).toEqual([]);
    saver.save_with(async (text, check) => {
      world.server.checks.push(check!);
      world.arrive(text, check!);
    });
    saver.change("start");
    await later(600);
    expect(world.server.checks.map(({ typed_on }) => typed_on)).toEqual([null]);
  });

  it("sets aside words another try or the next page has, saving over nothing, and saves them once the person uses them", async () => {
    const world = start_older();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    await later(60_000);
    expect(world.server.text).toBe("from the phone");
    expect(world.server.tries).toHaveLength(2);
    expect(saver.view()).toMatchObject({ text: "from the phone", state: "saved", set_aside: { text: "start typed" } });
    await put_back_seen(saver);
    expect(world.server.text).toBe("start typed");
    expect(kept_texts()).toEqual([]);
  });

  it("sets aside the words of a closed page, on the text they were typed on or another", async () => {
    for (const text of ["start", "from the phone"]) {
      localStorage.clear();
      const world = start_older();
      const { saver, close_field } = world.open_page();
      await type_while_offline(world, saver, "start typed");
      put_pages_away();
      close_field();
      world.server.failure = null;
      world.server.text = text;
      const next = world.open_page();
      await later(60_000);
      expect(world.server.text).toBe(text);
      expect(next.saver.view()).toMatchObject({ text, set_aside: { text: "start typed" } });
    }
  });
});

// ============================================================================
// Words of a page that has gone
// ============================================================================

describe("words a closed page left unsaved", () => {
  async function leave_words(world: ReturnType<typeof start>, text = "start typed") {
    const page = world.open_page();
    await type_while_offline(world, page.saver, text);
    put_pages_away();
    page.close_field();
    await later(0);
    return page;
  }

  it("are in the next page's field from the start, and saved, when the text is still the one they were typed on", async () => {
    const world = start();
    await leave_words(world);
    world.server.failure = null;
    const { saver } = world.open_page();
    expect(create_text_saver("start", record).text_on_opening("start")).toBe("start");
    expect(saver.view().text).toBe("start typed");
    await later(0);
    expect(world.server.text).toBe("start typed");
    expect(kept_texts()).toEqual([]);
  });

  it("are what a field starts with, so nothing is replaced in it", async () => {
    const world = start();
    await leave_words(world);
    const saver = create_text_saver("start", record);
    expect(saver.text_on_opening("start")).toBe("start typed");
    expect(saver.text_on_opening("from the phone")).toBe("from the phone");
  });

  it("are dropped without a notice when the server had them before its text changed", async () => {
    const world = start();
    await leave_words(world);
    world.arrive("start typed", world.server.checks.at(-1)!);
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    const { saver } = world.open_page();
    expect(saver.view().set_aside).toBeNull();
    await later(0);
    expect(saver.view()).toMatchObject({ text: "from the phone", set_aside: null });
    expect(world.server.text).toBe("from the phone");
    expect(kept_texts()).toEqual([]);
  });

  it("are set aside when the text changed since, each copy of its own", async () => {
    const world = start();
    await leave_words(world, "start first");
    await later(1000);
    await leave_words(world, "start second");
    world.change_elsewhere("from the phone");
    world.server.failure = null;
    const { saver } = world.open_page();
    await later(0);
    expect(world.server.text).toBe("from the phone");
    expect(saver.view().set_aside?.text).toBe("start second");
    expect(kept_texts()).toEqual(["start first", "start second"]);
  });

  it("wait for the server to answer before anything is said about them", async () => {
    const world = start();
    await leave_words(world);
    world.change_elsewhere("from the phone");
    const { saver } = world.open_page();
    await later(14_000);
    expect(saver.view().set_aside).toBeNull();
    world.server.failure = null;
    await later(5000);
    expect(saver.view().set_aside?.text).toBe("start typed");
  });

  it("do not replace what the next page saved when the closed one is shown again", async () => {
    const world = start();
    const first = world.open_page();
    let fail_late = (): void => undefined;
    first.saver.save_with((text, check) => {
      world.arrive(text, check!);
      return new Promise((_, reject) => (fail_late = () => reject(offline())));
    });
    first.saver.change("start typed");
    put_pages_away();
    listeners.mockClear();
    const second = world.open_page();
    await later(0);
    expect(world.server.text).toBe("start typed");
    second.saver.change("rewritten");
    await later(600);

    // The save sent as the page went is still under way when it comes back, and fails only then.
    first.saver.save_with(async (text, check) => {
      if (!check!.typed_on) throw new Error("sent as if it was just typed");
      world.arrive(text, check!);
    });
    show_pages_again();
    fail_late();
    await later(60_000);
    expect(world.server.text).toBe("rewritten");
    expect(first.saver.view()).toMatchObject({ state: "saved", set_aside: null });
  });

  it("are sent by the closed page itself when it is shown again and no other page took them", async () => {
    const world = start();
    const { saver } = world.open_page();
    await type_while_offline(world, saver, "start typed");
    put_pages_away();
    await later(0);
    const tries = world.server.tries.length;
    await later(600_000);
    expect(world.server.tries).toHaveLength(tries);
    world.server.failure = null;
    show_pages_again();
    await later(0);
    expect(world.server.text).toBe("start typed");
  });

  it.each([["later", 1], ["on a clock set back by a year", -365 * 24 * 60 * 60 * 1000]])("are left to a page still open, and taken once it has said nothing for a while, %s", async (_, set_by) => {
    localStorage.setItem(`x-app-unsaved:${record}:1`, JSON.stringify({ text: "start typed", typed_at: Date.now(), typed_on: [text_hash("start")], save_id: "1", standing: "own", seen_at: Date.now() }));
    const world = start();
    const { saver } = world.open_page();
    await later(20_000);
    expect(saver.view().text).toBe("start");
    if (set_by < 0) vi.setSystemTime(Date.now() + set_by);
    const reads = vi.spyOn(Storage.prototype, "getItem");
    await later(150_000);
    expect(reads.mock.calls.length).toBeLessThan(60);
    expect(world.server.text).toBe("start typed");
    reads.mockRestore();
  });

  it("stay kept when their page came back and wrote on while the server was asked about them", async () => {
    const item = `x-app-unsaved:${record}:1`;
    const words = { text: "start typed", typed_at: Date.now(), typed_on: ["another text"], save_id: "1", standing: "left", seen_at: Date.now() };
    localStorage.setItem(item, JSON.stringify(words));
    let answer = (): void => undefined;
    const saver = create_text_saver("start", record);
    saver.save_with(() => new Promise<void>((resolve) => (answer = resolve)));
    saver.open();
    saver.offer("start");
    await later(1000);
    localStorage.setItem(item, JSON.stringify({ ...words, text: "start typed more", standing: "own", seen_at: Date.now() }));
    answer();
    await later(0);
    expect(kept_texts()).toEqual(["start typed more"]);
  });

  it("are looked for again only while another page has some", async () => {
    start().open_page();
    const looks = vi.spyOn(Storage.prototype, "key");
    localStorage.setItem("unrelated", "1");
    await later(60_000);
    expect(looks).not.toHaveBeenCalled();
    looks.mockRestore();
  });

  it("are taken over whole: the texts they were typed on, when, and the save they belong to", async () => {
    const left = { text: "start typed", typed_at: 1000, typed_on: [text_hash("start"), text_hash("start ty")], save_id: "one", standing: "left", seen_at: 0 };
    localStorage.setItem(`x-app-unsaved:${record}:1`, JSON.stringify(left));
    const world = start();
    world.server.failure = offline();
    world.open_page();
    await later(0);
    expect(world.server.checks).toEqual([{ typed_on: left.typed_on, save_id: "one" }]);
    expect(Object.values({ ...localStorage } as Record<string, string>).map((raw) => JSON.parse(raw) as object)).toEqual([expect.objectContaining({ text: "start typed", typed_at: 1000, typed_on: left.typed_on, save_id: "one", standing: "own" })]);
  });

  it("go into the field when typed on its text, before ones typed later on another", async () => {
    const left = { typed_on: [text_hash("start")], standing: "left", seen_at: 0 };
    localStorage.setItem(`x-app-unsaved:${record}:1`, JSON.stringify({ ...left, text: "start typed", typed_at: 1, save_id: "1" }));
    localStorage.setItem(`x-app-unsaved:${record}:2`, JSON.stringify({ ...left, text: "elsewhere", typed_at: 2, typed_on: ["another"], save_id: "2" }));
    const world = start();
    const { saver } = world.open_page();
    expect(saver.view().text).toBe("start typed");
    await later(100);
    expect(world.server.text).toBe("start typed");
    expect(saver.view().set_aside?.text).toBe("elsewhere");
  });

  it("are asked about once at a time, however often the page looks", async () => {
    localStorage.setItem(`x-app-unsaved:${record}:1`, JSON.stringify({ text: "elsewhere", typed_at: 1, typed_on: ["another"], save_id: "1", standing: "left", seen_at: 0 }));
    const { saver } = start().open_page();
    const save = vi.fn(() => new Promise<void>(() => undefined));
    saver.save_with(save);
    for (const text of ["start", "start again", "start once more"]) saver.offer(text);
    await later(60_000);
    expect(save.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("are left alone when they belong to another record or cannot be read", async () => {
    localStorage.setItem("x-app-unsaved:another|pad|text:1", JSON.stringify({ text: "another's", typed_at: 1, typed_on: [], save_id: "1", standing: "left", seen_at: 0 }));
    localStorage.setItem(`x-app-unsaved:${record}:1`, "{");
    const { saver } = start().open_page();
    await later(20_000);
    expect(saver.view()).toMatchObject({ text: "start", state: "saved", set_aside: null });
    expect(localStorage).toHaveLength(2);
  });
});
