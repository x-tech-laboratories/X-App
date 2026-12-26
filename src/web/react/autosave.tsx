// Text that saves itself: use_autosave saves a moment after typing pauses and at once when the page is left or hidden,
// and SaveStatus says whether it is saved, with a way to try again when it is not.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState } from "react";

// ── Saving ───────────────────────────────────────────────────────────────────

export type SaveState = "saved" | "saving" | "failed";

export const save_after_ms = 500;

// stored is the text as last loaded. While there is unsaved typing it is ignored, so a change from another device never
// replaces what is being written.
export function use_autosave(stored: string, save: (text: string) => Promise<unknown>) {
  const [text, set_text] = useState(stored);
  const [state, set_state] = useState<SaveState>("saved");
  const unsaved = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef(false);
  const latest_save = useRef(save);
  latest_save.current = save;

  // One save at a time, so an older text never lands after a newer one.
  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    if (saving.current) return;
    saving.current = true;
    try {
      while (unsaved.current !== null) {
        const sent: string = unsaved.current;
        await latest_save.current(sent);
        if (unsaved.current === sent) unsaved.current = null;
      }
      set_state("saved");
    } catch {
      set_state("failed");
    } finally {
      saving.current = false;
    }
  }, []);

  const change = useCallback((next: string): void => {
    set_text(next);
    set_state("saving");
    unsaved.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), save_after_ms);
  }, [flush]);

  useEffect(() => {
    if (unsaved.current === null) set_text(stored);
  }, [stored]);

  useEffect(() => {
    const leave = (): void => void flush();
    const hide = (): void => {
      if (document.visibilityState === "hidden") leave();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [flush]);

  return { text, state, change, flush };
}

// ── Status ───────────────────────────────────────────────────────────────────

export function SaveStatus({ state, on_retry }: { state: SaveState; on_retry: () => void }) {
  if (state !== "failed") return <span className="muted small" role="status">{state === "saving" ? "Saving…" : "Saved"}</span>;
  return (
    <span className="inline-row" role="alert">
      Not saved
      <button type="button" onClick={on_retry}>Try again</button>
    </span>
  );
}
