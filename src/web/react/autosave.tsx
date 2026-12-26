// Text that saves itself: use_autosave saves a moment after typing pauses and at once when the page is left or hidden,
// SaveStatus says whether it is saved, and AutosaveText is a rich text field that does both by itself.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";

import { create_autosaver, on_page_leave, type SaveState } from "../autosave.ts";
import { pass_login_needed } from "../states.ts";
import { RichText } from "./rich_text.tsx";

// ── Saving ───────────────────────────────────────────────────────────────────

// stored is the text as last loaded. While there is unsaved typing it is ignored, so a change from another device never
// replaces what is being written.
export function use_autosave(stored: string, save: (text: string) => Promise<unknown>) {
  const [text, set_text] = useState(stored);
  const [state, set_state] = useState<SaveState>("saved");
  const latest_save = useRef(save);
  latest_save.current = save;
  const [saver] = useState(() => create_autosaver<string>({ save: (next) => latest_save.current(next), on_state: set_state, on_error: pass_login_needed }));

  useEffect(() => {
    if (!saver.has_unsaved()) set_text(stored);
  }, [saver, stored]);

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

export function SaveStatus({ state, on_retry }: { state: SaveState; on_retry: () => void }) {
  if (state !== "failed") return <span className="muted small" role="status">{state === "saving" ? "Saving…" : "Saved"}</span>;
  return (
    <span className="inline-row" role="alert">
      Not saved
      <button type="button" onClick={on_retry}>Try again</button>
    </span>
  );
}

// ── Field ────────────────────────────────────────────────────────────────────

export interface AutosaveTextProps {
  // The Markdown as last loaded.
  value: string;
  save: (markdown: string) => Promise<unknown>;
  label: string;
  placeholder?: string;
  autofocus?: boolean;
  class_name?: string;
  // Draws what stands above the text, such as a heading, given the status to show in it; the status alone unless set.
  head?: (status: React.ReactNode) => React.ReactNode;
}

export function AutosaveText({ value, save, head = (status) => status, ...field }: AutosaveTextProps) {
  const { text, state, change, flush } = use_autosave(value, save);
  return (
    <>
      {head(<SaveStatus state={state} on_retry={() => void flush()} />)}
      <RichText {...field} value={text} on_change={change} on_blur={() => void flush()} />
    </>
  );
}
