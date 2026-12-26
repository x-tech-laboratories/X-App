// Saves a value a moment after it stops changing, one save at a time, so the last value is the one kept: the loop under
// use_autosave and use_account_pref. A value whose save failed is kept, so another try or a later change sends it.

export type SaveState = "saved" | "saving" | "failed";

export const default_save_delay_in_milliseconds = 600;

export interface AutosaverOptions<Value> {
  // leaving is true for a save sent as the page goes, which should outlive it.
  save: (value: Value, leaving: boolean) => Promise<unknown>;
  delay_in_milliseconds?: () => number | undefined;
  on_state?: (state: SaveState) => void;
  on_error?: (error: unknown) => void;
}

export interface Autosaver<Value> {
  change: (value: Value) => void;
  // Saves what waits now, such as when a field is left or on another try.
  flush: () => Promise<void>;
  // Sends what waits at once without waiting for a save already going, such as when the page is hidden.
  leave: () => void;
  // Whether a value waits, is being saved or failed to save.
  has_unsaved: () => boolean;
}

export function create_autosaver<Value>(options: AutosaverOptions<Value>): Autosaver<Value> {
  let waiting: { value: Value } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let going = 0;
  let looping = false;

  // Whether the value was saved; one that was not waits again, unless a newer one does.
  const send = async (change: { value: Value }, leaving: boolean): Promise<boolean> => {
    going += 1;
    try {
      await options.save(change.value, leaving);
      return true;
    } catch (error) {
      waiting ??= change;
      options.on_error?.(error);
      return false;
    } finally {
      going -= 1;
    }
  };

  const flush = async (): Promise<void> => {
    clearTimeout(timer);
    if (looping || waiting === null) return;
    looping = true;
    let saved = true;
    while (saved && waiting !== null) {
      const change = waiting;
      waiting = null;
      saved = await send(change, false);
    }
    looping = false;
    options.on_state?.(saved ? "saved" : "failed");
  };

  return {
    change: (value) => {
      waiting = { value };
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
      void send(change, true).then((saved) => options.on_state?.(saved ? "saved" : "failed"));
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
