// Text that saves itself: use_autosave saves a moment after typing pauses and at once when the page is left or hidden,
// SaveStatus says whether it is saved, and AutosaveText is a rich text field that does both by itself.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";

import { create_autosaver, on_page_leave, type SaveState } from "../autosave.ts";
import { pass_login_needed } from "../states.ts";
import { RichText } from "./rich_text.tsx";

// ── Saving ───────────────────────────────────────────────────────────────────

// stored, the text as last loaded, is ignored while typing is unsaved, and when stored_at, its resource's current_at, is before the last save.
export function use_autosave(stored: string, save: (text: string) => Promise<unknown>, stored_at?: number | null) {
  const [text, set_text] = useState(stored);
  const [state, set_state] = useState<SaveState>("saved");
  const latest_save = useRef(save);
  latest_save.current = save;
  const saved_at = useRef(-Infinity);
  const [saver] = useState(() => create_autosaver<string>({
    save: async (next) => {
      await latest_save.current(next);
      saved_at.current = performance.now();
    },
    on_state: set_state,
    on_error: pass_login_needed,
  }));

  useEffect(() => {
    if (saver.has_unsaved() || (stored_at ?? Infinity) < saved_at.current) return;
    set_text(stored);
  }, [saver, stored, stored_at]);

  useEffect(() => {
    const stop = on_page_leave(saver.leave);
    return () => {
      stop();
      saver.leave();
    };
  }, [saver]);

  const change = (next: string): void => {
    set_text(next);
    saver.change(next);
  };
  return { text, state, change, flush: saver.flush };
}

// ── Status ───────────────────────────────────────────────────────────────────

export interface SaveStatusLabels {
  saving: string;
  saved: string;
  failed: string;
  retry: string;
}

const english_labels: SaveStatusLabels = { saving: "Saving…", saved: "Saved", failed: "Not saved", retry: "Try again" };

export function SaveStatus({ state, on_retry, labels }: { state: SaveState; on_retry: () => void; labels?: Partial<SaveStatusLabels> }) {
  const words = { ...english_labels, ...labels };
  if (state !== "failed") return <span className="muted small" role="status">{state === "saving" ? words.saving : words.saved}</span>;
  return (
    <span className="inline-row" role="alert">
      {words.failed}
      <button type="button" onClick={on_retry}>{words.retry}</button>
    </span>
  );
}

// ── Field ────────────────────────────────────────────────────────────────────

export interface AutosaveTextProps {
  // The Markdown as last loaded.
  value: string;
  // When value was current, a resource's current_at, so a load older than the last save never replaces what was saved.
  value_at?: number | null;
  save: (markdown: string) => Promise<unknown>;
  label: string;
  placeholder?: string;
  autofocus?: boolean;
  class_name?: string;
  // Draws what stands above the text, such as a heading, given the status to show in it; the status alone unless set.
  head?: (status: React.ReactNode) => React.ReactNode;
}

export function AutosaveText({ value, value_at, save, head = (status) => status, ...field }: AutosaveTextProps) {
  const { text, state, change, flush } = use_autosave(value, save, value_at);
  return (
    <>
      {head(<SaveStatus state={state} on_retry={() => void flush()} />)}
      <RichText {...field} value={text} on_change={change} on_blur={() => void flush()} />
    </>
  );
}
