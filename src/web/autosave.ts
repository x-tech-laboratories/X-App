// Saves a value a moment after it stops changing, one save at a time, so the last value is the one kept: the loop under
// use_autosave and use_account_pref. A value whose save failed is kept, so another try or a later change sends it.

export type SaveState = "saved" | "saving" | "failed";

export const default_save_delay_in_milliseconds = 600;

export interface AutosaverOptions<Value> {
  // leaving is true for a save sent as the page goes, which should outlive it. waited is true for a value that was due while another save was under way, or is tried again, so not for one sent as soon as it was due.
  save: (value: Value, leaving: boolean, waited: boolean) => Promise<unknown>;
  delay_in_milliseconds?: () => number | undefined;
  on_state?: (state: SaveState) => void;
  on_error?: (error: unknown) => void;
}

export interface Autosaver<Value> {
  change: (value: Value) => void;
  // Saves what waits now, or once the saves under way have ended, such as when a field is left or on another try.
  flush: () => Promise<void>;
  // Sends what waits at once without waiting for a save already going, such as when the page is hidden; once both have ended the value is sent again, since the older one may have arrived last.
  leave: () => void;
  // Whether a value waits, is being saved or failed to save.
  has_unsaved: () => boolean;
}

interface Change<Value> {
  value: Value;
  waited: boolean;
}

export function create_autosaver<Value>(options: AutosaverOptions<Value>): Autosaver<Value> {
  let waiting: Change<Value> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let going = 0;
  let looping = false;
  // The value last sent, and whether two sends of it or an older one were under way together.
  let last_sent: Change<Value> | null = null;
  let overlapped = false;

  // Whether to go on, false once the last value sent was not saved; it then waits again, as one that may have been overtaken does, unless a newer one waits.
  const send = async (change: Change<Value>, leaving: boolean): Promise<boolean> => {
    last_sent = change;
    going += 1;
    overlapped ||= going > 1;
    let saved = true;
    try {
      await options.save(change.value, leaving, change.waited);
    } catch (error) {
      saved = last_sent !== change;
      if (!saved) waiting ??= change;
      options.on_error?.(error);
    }
    going -= 1;
    if (going === 0 && overlapped) {
      overlapped = false;
      waiting ??= last_sent;
    }
    if (waiting) waiting.waited = true;
    return saved;
  };

  const report = (saved: boolean): void => {
    if (going === 0 && !looping) options.on_state?.(saved && waiting === null ? "saved" : saved ? "saving" : "failed");
  };

  const flush = async (): Promise<void> => {
    clearTimeout(timer);
    if (waiting === null) return;
    if (looping || going > 0) return void (waiting.waited = true);
    looping = true;
    let saved = true;
    while (saved && waiting !== null) {
      const change = waiting;
      waiting = null;
      saved = await send(change, false);
    }
    looping = false;
    report(saved);
  };

  return {
    change: (value) => {
      waiting = { value, waited: false };
      options.on_state?.("saving");
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), options.delay_in_milliseconds?.() ?? default_save_delay_in_milliseconds);
    },
    flush,
    leave: () => {
      clearTimeout(timer);
      if (waiting === null) return;
      const change = waiting;
      waiting = null;
      void send(change, true).then((saved) => {
        if (saved && waiting !== null && going === 0) return flush();
        report(saved);
      });
    },
    has_unsaved: () => waiting !== null || going > 0,
  };
}

// Calls leave when the page is hidden or closed; returns how to stop.
export function on_page_leave(leave: () => void): () => void {
  const on_visibility = (): void => {
    if (document.visibilityState === "hidden") leave();
  };
  window.addEventListener("pagehide", leave);
  document.addEventListener("visibilitychange", on_visibility);
  return () => {
    window.removeEventListener("pagehide", leave);
    document.removeEventListener("visibilitychange", on_visibility);
  };
}
