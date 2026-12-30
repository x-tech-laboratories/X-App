// The text of one self-saving field: what it shows, the saving of it, and a copy kept in this browser until the server has
// it, so words outlive the field, a failed save, a closed page and a session that ended. web/react/autosave draws it.
// Each text typed is one Typed, which carries all a save of it needs. Every save is made only over a text the words were typed
// on, which the server checks as it writes. Refused for that, words typed just now are sent again to go over the text that
// is there, and any others are set aside for the person to decide.

// ── Imports ──────────────────────────────────────────────────────────────────

import { text_hash } from "../text_index.ts";
import { is_changed_since_typed, is_typed_on_unknown, refused_over } from "../typed_on.ts";
import { ApiError, is_refused_for_good } from "./api.ts";
import { create_autosaver, on_page_leave, type SaveState } from "./autosave.ts";
import { describe_call_error } from "./errors.ts";
import { create_kept_words, new_id, type KeptWords, type KeptWordsStorage } from "./kept_words.ts";
import { browser_storage } from "./prefs.ts";
import { pass_login_needed } from "./states.ts";
import { create_watch } from "./watch.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

// What a save tells the server, as update_<name> of a record kept once takes it.
export interface SaveCheck {
  // The hashes of the texts it was typed on, to be saved only over one of those; null to go over anything, only for a server too old to check.
  typed_on: readonly string[] | null;
  // The same for every try of the same words, so the server knows a save it has made.
  save_id: string;
}

// The check is given when the record is named.
export type SaveText = (text: string, check?: SaveCheck) => Promise<unknown>;

// Words that never reached the server, whose text has changed since they were typed.
export interface SetAsideText {
  text: string;
  typed_at: number;
}

export interface TextSaverView {
  text: string;
  state: SaveState;
  // Why the server will not take the text, so no other try is made by itself; null otherwise.
  refusal: string | null;
  set_aside: SetAsideText | null;
}

export interface TextSaver {
  view: () => TextSaverView;
  subscribe: (listener: () => void) => () => void;
  // How the text is saved from now on.
  save_with: (save: SaveText) => void;
  change: (text: string) => void;
  // Saves what is unsaved now, such as on Try again.
  flush: () => Promise<void>;
  // Takes the text as loaded, unless typing is unsaved or loaded_at says it is older than the last save, and looks for words kept earlier.
  offer: (stored: string, loaded_at?: number | null) => void;
  // The text a field starts with, before it is open and has offered what was loaded.
  text_on_opening: (stored: string, loaded_at?: number | null) => string;
  // A field shows the text from now on; returns how to say it no longer does.
  open: () => () => void;
  // Shows and saves the words set aside that the person saw in place of the text, or drops them; any others stay.
  put_back: (seen: SetAsideText) => Promise<void>;
  drop_set_aside: (seen: SetAsideText) => void;
}

// A text the person typed, or chose from the words set aside; it never changes, the next letter makes another.
interface Typed extends KeptWords {
  // When the person asked for it to be saved, by typing or choosing it; words found in the browser's storage were not asked for.
  asked_at: number;
  is_typed: boolean;
}

// ── Saver ────────────────────────────────────────────────────────────────────

const first_retry_in_milliseconds = 5000;
const longest_retry_in_milliseconds = 60_000;
// How soon words another open page still has are looked at again, in case that page has gone.
const look_again_in_milliseconds = 15_000;
// How long after the person typed or chose words a save still counts as theirs.
const just_now_in_milliseconds = 5000;
// How many times words just typed go over another text that came between.
const most_goes_over = 3;

const was_just_asked = (words: Typed): boolean => Math.abs(Date.now() - words.asked_at) < just_now_in_milliseconds;

// Whether the server did not save the words because it has another text, or may have one and cannot tell.
const is_left_to_the_person = (error: unknown): boolean => is_changed_since_typed(error) || is_typed_on_unknown(error);

const describe_refusal = (error: unknown): string => (error instanceof ApiError && error.status === 413 ? "The text is too long for the server." : describe_call_error(error));

// Keeps the unsaved text under the record's name and tries again by itself, or does neither without one.
export function create_text_saver(initial: string, record?: string, storage: KeptWordsStorage | undefined = browser_storage() as Storage | undefined): TextSaver {
  const watch = create_watch();
  const kept = record === undefined ? null : create_kept_words(record, storage);
  let view: TextSaverView = { text: initial, state: "saved", refusal: null, set_aside: null };
  let save: SaveText = async () => undefined;
  let loaded = initial;
  // The hashes of the texts the server may hold that what is typed next is typed on.
  let may_hold: readonly string[] = [text_hash(initial)];
  // The text shown while the server is not known to have it.
  let unsaved: Typed | null = null;
  let last_sent: Typed | null = null;
  let under_way = 0;
  // The id for the next save of words that were sent beside an older save still under way.
  const next_ids = new WeakMap<Typed, string>();
  // Words a save of which the server confirmed.
  const confirmed = new WeakSet<Typed>();
  // Whether the server refused typed_on as an argument it does not know.
  let is_older_server = false;
  let saved_at = -Infinity;
  // Nobody is signed in, so another try waits until a field is opened again.
  let needs_login = false;
  let put_away = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retry_wait = first_retry_in_milliseconds;
  let look_again: ReturnType<typeof setTimeout> | undefined;
  let open_fields = 0;
  let stop_listening: (() => void) | null = null;

  const show = (next: Partial<TextSaverView>): void => {
    if (Object.entries(next).every(([key, value]) => view[key as keyof TextSaverView] === value)) return;
    view = { ...view, ...next };
    watch.bump();
  };

  const keep = (): void => {
    if (unsaved) kept?.keep_own(unsaved, put_away);
  };

  // ── Saving ─────────────────────────────────────────────────────────────────

  // The one rule for words that go over another text: no newer ones were sent, they were asked for just now, and typed without waiting for another save or another try. A server older than typed_on can check nothing, so there it is enough that they were asked for just now.
  const goes_over = (words: Typed, waited: boolean): boolean => last_sent === words && was_just_asked(words) && (is_older_server || (words.is_typed && !waited));

  const send = async (words: Typed, waited: boolean, save_id = words.save_id): Promise<void> => {
    const { text } = words;
    if (record === undefined) return void (await save(text));
    let { typed_on } = words;
    for (let refusals = 1; ; refusals += 1) {
      try {
        return void (await save(text, { typed_on: is_older_server && goes_over(words, waited) ? null : typed_on, save_id }));
      } catch (error) {
        is_older_server ||= is_typed_on_unknown(error);
        // Asked only now, since the answer may have taken long.
        if (!is_left_to_the_person(error) || refusals > most_goes_over || !goes_over(words, waited)) throw error;
        // Named, so that this save too replaces no text written after it, should it come late or twice.
        const present = refused_over(error);
        if (present !== null) typed_on = [...words.typed_on, present];
        else if (!is_older_server) throw error;
      }
    }
  };

  const autosaver = create_autosaver<Typed>({
    save: async (words, _leaving, waited) => {
      may_hold = [...new Set([...may_hold, text_hash(words.text)])];
      last_sent = words;
      keep();
      // The older save beside it may have arrived after it, so the next one is a save of its own, not one the server knows.
      const save_id = next_ids.get(words) ?? words.save_id;
      under_way += 1;
      if (under_way > 1) next_ids.set(words, new_id());
      try {
        await send(words, waited, save_id);
        confirmed.add(words);
      } catch (error) {
        if (!is_left_to_the_person(error)) throw error;
        // What was typed meanwhile was typed on these words, so it stands for them; and words saved once need nobody to decide.
        if (unsaved !== words || confirmed.has(words)) return;
        kept?.set_aside(words);
        show({ text: loaded });
      } finally {
        under_way -= 1;
      }
      saved_at = performance.now();
    },
    on_state: (state) => {
      clearTimeout(retry);
      if (state === "saved") {
        loaded = view.text;
        may_hold = [text_hash(loaded)];
        unsaved = null;
        kept?.drop_own();
        show({ state, refusal: null });
        return look_for_kept();
      }
      if (state === "failed" && kept && !put_away && !needs_login && view.refusal === null) {
        retry = setTimeout(() => {
          retry_wait = Math.min(retry_wait * 2, longest_retry_in_milliseconds);
          void autosaver.flush();
        }, retry_wait);
      }
      show({ state });
    },
    on_error: (error) => {
      if (pass_login_needed(error)) needs_login = true;
      show({ refusal: is_refused_for_good(error) ? describe_refusal(error) : null });
    },
  });

  // Shows the words and saves them.
  const take = (words: Typed): void => {
    unsaved = words;
    show({ text: words.text, refusal: null });
    needs_login = false;
    retry_wait = first_retry_in_milliseconds;
    keep();
    autosaver.change(words);
  };
  const change = (text: string): void => {
    const now = Date.now();
    take({ text, typed_at: now, asked_at: now, typed_on: may_hold, save_id: new_id(), is_typed: true });
  };

  // ── Words kept earlier ─────────────────────────────────────────────────────

  const show_set_aside = (): void => {
    const words = kept?.newest_set_aside(loaded) ?? null;
    if (words?.text !== view.set_aside?.text || words?.typed_at !== view.set_aside?.typed_at) show({ set_aside: words && { text: words.text, typed_at: words.typed_at } });
  };

  // Words typed on the text shown go on in the field; for others the server says whether it had them, and only those it never had are set aside.
  const look_for_kept = (): void => {
    if (!kept || put_away || open_fields === 0 || autosaver.has_unsaved()) return;
    clearTimeout(look_again);
    if (kept.has_held()) look_again = setTimeout(look_for_kept, look_again_in_milliseconds);
    show_set_aside();
    const words = kept.take_left(loaded);
    if (words === null) return;
    const found: Typed = { ...words, asked_at: -Infinity, is_typed: false };
    if (words.typed_on.includes(text_hash(loaded))) {
      take(found);
      kept.drop(words);
      return void autosaver.flush();
    }
    send(found, true).then(
      () => kept.drop(words),
      (error: unknown) => {
        const is_decided = is_left_to_the_person(error) || is_refused_for_good(error);
        if (!is_decided) kept.leave(words);
        else {
          kept.set_aside(words);
          kept.drop(words);
        }
        return is_decided;
      },
    ).then((is_decided) => {
      if (is_decided !== false) return look_for_kept();
      clearTimeout(look_again);
      look_again = setTimeout(look_for_kept, first_retry_in_milliseconds);
    });
  };

  // ── The page ───────────────────────────────────────────────────────────────

  const on_put_away = (): void => {
    put_away = true;
    clearTimeout(retry);
    keep();
  };
  const on_shown = (): void => {
    if (!put_away) return;
    put_away = false;
    if (!autosaver.has_unsaved()) return look_for_kept();
    retry_wait = first_retry_in_milliseconds;
    keep();
    void autosaver.flush();
  };

  const listen = (): (() => void) => {
    const stop_leaving = on_page_leave(autosaver.leave);
    window.addEventListener("pagehide", on_put_away);
    window.addEventListener("pageshow", on_shown);
    return () => {
      stop_leaving();
      window.removeEventListener("pagehide", on_put_away);
      window.removeEventListener("pageshow", on_shown);
    };
  };

  const is_ignored = (loaded_at: number | null | undefined): boolean => autosaver.has_unsaved() || (loaded_at ?? Infinity) < saved_at;

  return {
    view: () => view,
    subscribe: watch.subscribe,
    save_with: (next) => void (save = next),
    change,
    flush: async () => {
      needs_login = false;
      await autosaver.flush();
    },
    offer: (stored, loaded_at) => {
      // Kept for when the text shown gives way to it.
      if (is_ignored(loaded_at)) return void (loaded = autosaver.has_unsaved() ? stored : loaded);
      loaded = stored;
      may_hold = [text_hash(stored)];
      show({ text: stored, state: "saved" });
      look_for_kept();
    },
    text_on_opening: (stored, loaded_at) => (is_ignored(loaded_at) ? view.text : kept?.left_on(stored)?.text ?? stored),
    open: () => {
      open_fields += 1;
      stop_listening ??= listen();
      needs_login = false;
      if (open_fields === 1) void autosaver.flush();
      return () => {
        open_fields -= 1;
        if (!needs_login) void autosaver.flush();
        if (open_fields > 0 || record !== undefined) return;
        stop_listening?.();
        stop_listening = null;
      };
    },
    put_back: async (seen) => {
      const words = kept?.shown_set_aside(seen);
      if (!words) return show_set_aside();
      if (unsaved) kept!.leave_apart(unsaved);
      // Asked for now, so a save of its own, over the text the person sees it replace.
      take({ ...words, typed_on: may_hold, asked_at: Date.now(), save_id: new_id(), is_typed: false });
      kept!.drop(words);
      show_set_aside();
      await autosaver.flush();
    },
    drop_set_aside: (seen) => {
      const words = kept?.shown_set_aside(seen);
      if (words) kept!.drop(words);
      show_set_aside();
    },
  };
}

// ── One saver per record ─────────────────────────────────────────────────────

const savers = new Map<string, TextSaver>();

// The record's own saver, the same for every field and every visit while the page is open.
export function record_text_saver(record: string, initial: string): TextSaver {
  let saver = savers.get(record);
  if (!saver) savers.set(record, (saver = create_text_saver(initial, record)));
  return saver;
}
