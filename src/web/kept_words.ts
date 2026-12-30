// The unsaved words of one record, kept in this browser so any later page finds them. Each page's unsent text and each
// text set aside for the person is an item of its own, so nothing typed later writes over it. web/text_saver uses it.

import { text_hash } from "../text_index.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export interface KeptWords {
  text: string;
  typed_at: number;
  // The hashes of the texts the server may hold that these words were typed on.
  typed_on: readonly string[];
  // Their own, by which the server knows a save of them it has made.
  save_id: string;
}

// left is a page that has gone, so another may send them; aside waits for the person.
type Standing = "own" | "left" | "aside";

interface KeptItem extends KeptWords {
  standing: Standing;
  // When the page that has them last said so.
  seen_at: number;
}

export type KeptWordsStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

// randomUUID needs HTTPS, which a server at home may lack.
export const new_id = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

const kept_prefix = "x-app-unsaved:";
// A page that has said nothing for longer is gone, such as with its browser; its own tries come at least once a minute.
const silence_in_milliseconds = 130_000;

// ── Items ────────────────────────────────────────────────────────────────────

function parse_item(raw: string | null): KeptItem | null {
  try {
    const item = JSON.parse(raw ?? "null") as Partial<KeptItem> | null;
    const is_whole = typeof item?.text === "string" && typeof item.save_id === "string" && typeof item.typed_at === "number" && typeof item.seen_at === "number" && Array.isArray(item.typed_on) && typeof item.standing === "string";
    return is_whole ? (item as KeptItem) : null;
  } catch {
    return null;
  }
}

export function create_kept_words(record: string, storage: KeptWordsStorage | undefined) {
  const prefix = `${kept_prefix}${record}:`;
  const new_name = (): string => `${prefix}${new_id()}`;
  const own = new_name();
  // What a full storage, or one switched off, refused; it lasts as long as the page.
  const in_memory = new Map<string, KeptItem>();
  // The words given out, by the item they came from.
  const names = new WeakMap<KeptWords, { name: string; seen_at: number }>();
  // Being asked about, so they are not asked about twice.
  const taken = new Set<string>();

  const read = (name: string): KeptItem | null => {
    try {
      return in_memory.get(name) ?? parse_item(storage?.getItem(name) ?? null);
    } catch {
      return null;
    }
  };

  const store = (name: string, item: KeptItem): void => {
    try {
      if (!storage) throw new Error("no storage");
      storage.setItem(name, JSON.stringify(item));
      in_memory.delete(name);
    } catch {
      in_memory.set(name, item);
    }
  };
  const write = (name: string, words: KeptWords, standing: Standing): void =>
    store(name, { text: words.text, typed_at: words.typed_at, typed_on: words.typed_on, save_id: words.save_id, standing, seen_at: Date.now() });

  const remove = (name: string): void => {
    in_memory.delete(name);
    try {
      storage?.removeItem(name);
    } catch {
      // A storage that may not be touched holds nothing to drop.
    }
    // What a full storage refused may fit now.
    for (const [kept_name, item] of in_memory) store(kept_name, item);
  };

  // Every item but this page's own unsent one, the words typed last first.
  const list = (): { name: string; item: KeptItem }[] => {
    let stored: (string | null)[] = [];
    try {
      stored = Array.from({ length: storage?.length ?? 0 }, (_, index) => storage!.key(index));
    } catch {
      // Only what is in memory is left.
    }
    const all = new Set([...in_memory.keys(), ...stored.filter((name) => name?.startsWith(prefix))] as string[]);
    all.delete(own);
    return [...all].flatMap((name) => {
      const item = read(name);
      return item ? [{ name, item }] : [];
    }).sort((first, second) => second.item.typed_at - first.item.typed_at);
  };

  const is_held = (item: KeptItem): boolean => item.standing === "own" && Math.abs(Date.now() - item.seen_at) < silence_in_milliseconds;

  const give = (found: { name: string; item: KeptItem } | undefined): KeptWords | null => {
    if (!found) return null;
    names.set(found.item, { name: found.name, seen_at: found.item.seen_at });
    return found.item;
  };

  return {
    // This page's unsent text, which another page may send once this one is put away.
    keep_own: (words: KeptWords, put_away: boolean): void => write(own, words, put_away ? "left" : "own"),
    drop_own: (): void => remove(own),
    set_aside: (words: KeptWords): void => {
      if (!list().some(({ item }) => item.standing === "aside" && item.text === words.text)) write(new_name(), words, "aside");
    },
    // Unsent words the field gives up for others, asked about once it is saved.
    leave_apart: (words: KeptWords): void => write(new_name(), words, "left"),
    // The words set aside that were typed last, dropping any the server's text is by now.
    newest_set_aside: (stored: string): KeptWords | null => {
      const aside = list().filter(({ item }) => item.standing === "aside");
      for (const { name, item } of aside) if (item.text === stored) remove(name);
      return give(aside.find(({ item }) => item.text !== stored));
    },
    // The words set aside that the person was shown, which another page may have settled since.
    shown_set_aside: (shown: Pick<KeptWords, "text" | "typed_at">): KeptWords | null =>
      give(list().find(({ item }) => item.standing === "aside" && item.text === shown.text && item.typed_at === shown.typed_at)),
    // Whether a page that may still be open has words of its own.
    has_held: (): boolean => list().some(({ item }) => is_held(item)),
    // The words of a page that has gone, those typed on the stored text first; they are this page's to settle until dropped or left.
    take_left: (stored: string): KeptWords | null => {
      const left = list().filter(({ name, item }) => item.standing !== "aside" && !is_held(item) && !taken.has(name));
      const found = left.find(({ item }) => item.typed_on.includes(text_hash(stored))) ?? left[0];
      if (found) taken.add(found.name);
      return give(found);
    },
    left_on: (stored: string): KeptWords | null =>
      list().find(({ name, item }) => item.standing !== "aside" && !is_held(item) && !taken.has(name) && item.typed_on.includes(text_hash(stored)))?.item ?? null,
    leave: (words: KeptWords): void => void taken.delete(names.get(words)?.name ?? ""),
    // Drops the item, unless its page has written to it since.
    drop: (words: KeptWords): void => {
      const from = names.get(words);
      if (!from) return;
      taken.delete(from.name);
      const now = read(from.name);
      if (now?.seen_at === from.seen_at && now.text === words.text) remove(from.name);
    },
  };
}
