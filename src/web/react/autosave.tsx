// Text that saves itself: use_autosave saves a moment after typing pauses and at once when the page is left or hidden,
// SaveStatus says whether it is saved, and AutosaveText is a rich text field that does both by itself. web/text_saver holds the text.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type MouseEvent, type Ref } from "react";

import type { SaveState } from "../autosave.ts";
import { stamp } from "../format.ts";
import { create_text_saver, record_text_saver, type SaveText, type SetAsideText, type TextSaver } from "../text_saver.ts";
import { confirm_dialog, text_dialog } from "./dialog.tsx";
import { RichText } from "./rich_text.tsx";

// ── Saving ───────────────────────────────────────────────────────────────────

// stored, the text as last loaded, is ignored while typing is unsaved, and when stored_at, its resource's current_at, is before the last save.
// keep_as names the record, so its unsaved text outlives the field and the page, and save must then honour its check; without it the text is lost with the field when its last save fails.
export function use_autosave(stored: string, save: SaveText, stored_at?: number | null, keep_as?: string) {
  const held = useRef<{ keep_as: string | undefined; saver: TextSaver } | null>(null);
  if (held.current === null || held.current.keep_as !== keep_as) held.current = { keep_as, saver: keep_as === undefined ? create_text_saver(stored) : record_text_saver(keep_as, stored) };
  const { saver } = held.current;
  saver.save_with(save);
  const view = useSyncExternalStore(saver.subscribe, saver.view, saver.view);

  // Before the page is painted, so words kept from before show at once.
  const opened = useRef<TextSaver | null>(null);
  const text = opened.current === saver ? view.text : saver.text_on_opening(stored, stored_at);
  useLayoutEffect(() => {
    opened.current = saver;
    return saver.open();
  }, [saver]);
  useLayoutEffect(() => saver.offer(stored, stored_at), [saver, stored, stored_at]);

  return { ...view, text, change: saver.change, flush: saver.flush, put_back: saver.put_back, drop_set_aside: saver.drop_set_aside };
}

// ── Status ───────────────────────────────────────────────────────────────────

export interface SaveStatusLabels {
  saving: string;
  saved: string;
  failed: string;
  retry: string;
}

const english_labels: SaveStatusLabels = { saving: "Saving…", saved: "Saved", failed: "Not saved", retry: "Try again" };

// refusal is why the server will not take the text, so nothing tries again by itself.
export function SaveStatus({ state, refusal, on_retry, labels }: { state: SaveState; refusal?: string | null; on_retry: () => void; labels?: Partial<SaveStatusLabels> }) {
  const words = { ...english_labels, ...labels };
  if (state !== "failed") return <span className="muted small" role="status">{state === "saving" ? words.saving : words.saved}</span>;
  return (
    <span className="inline-row" role="alert">
      {refusal ? `${words.failed}: ${refusal}` : words.failed}
      <button type="button" onClick={on_retry}>{words.retry}</button>
    </span>
  );
}

// ── Words set aside ──────────────────────────────────────────────────────────

const describe_set_aside = (words: SetAsideText, label: string): string => `${label} as you left it here at ${stamp(words.typed_at / 1000)} was not saved, and it may have changed since. Using it replaces all of the text below, which stays in the history.`;

// Words typed here that were never saved, whose text has changed since.
export function SetAsideNotice({ words, label, on_put_back, on_drop, ref }: { words: SetAsideText; label: string; on_put_back: (seen: SetAsideText) => void; on_drop: (seen: SetAsideText) => void; ref?: Ref<HTMLDivElement> }) {
  const put_back = (event: MouseEvent<HTMLButtonElement>) => {
    // The button goes with the notice, so typing goes on in the text.
    event.currentTarget.closest(".banner")?.parentElement?.querySelector<HTMLElement>("[contenteditable='true']")?.focus();
    on_put_back(words);
  };
  // Others may be set aside while the question is open, so it is about these.
  const throw_away = () => confirm_dialog({ title: "Throw away this text?", message: "It is kept nowhere else.", confirm_label: "Throw away", danger: true, run: async () => on_drop(words) });
  return (
    <div ref={ref} className="banner" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3) var(--space-5)", marginBottom: "var(--space-5)", scrollMargin: "var(--space-5)" }}>
      <span>{describe_set_aside(words, label)}</span>
      <span className="inline-row">
        {([["Read it", () => text_dialog("Text not saved", words.text)], ["Use it instead", put_back], ["Throw away", throw_away]] as const).map(([name, run]) => <button key={name} type="button" onClick={run}>{name}</button>)}
      </span>
    </div>
  );
}

// ── Field ────────────────────────────────────────────────────────────────────

export interface AutosaveTextProps {
  // The Markdown as last loaded.
  value: string;
  // When value was current, a resource's current_at, so a load older than the last save never replaces what was saved.
  value_at?: number | null;
  // Names the record on this server, so text not yet saved outlives the field and is kept in this browser until it is.
  keep_as?: string;
  // With keep_as it is given a check to honour, as update_<name> of a record kept once does.
  save: SaveText;
  label: string;
  placeholder?: string;
  autofocus?: boolean;
  class_name?: string;
  // Draws what stands above the text, such as a heading, given the status to show in it; the status alone unless set.
  head?: (status: React.ReactNode) => React.ReactNode;
}

export function AutosaveText({ value, value_at, keep_as, save, head = (status) => status, autofocus = false, ...field }: AutosaveTextProps) {
  const { text, state, refusal, set_aside, change, flush, put_back, drop_set_aside } = use_autosave(value, save, value_at, keep_as);
  const notice = useRef<HTMLDivElement>(null);
  // Autofocus goes to the end of the text, which on a phone may lie far below the notice; a text without it never moves its page.
  const show_notice = useCallback((): void => {
    if (autofocus) void notice.current?.scrollIntoView?.({ block: "nearest" });
  }, [autofocus]);
  useEffect(() => show_notice(), [set_aside, show_notice]);
  return (
    <>
      {/* Always there, so a screen reader announces words when they are set aside, and first, so nothing below moves to make room for it. */}
      {keep_as !== undefined && <span className="visually-hidden" aria-live="polite">{set_aside && describe_set_aside(set_aside, field.label)}</span>}
      {head(<SaveStatus state={state} refusal={refusal} on_retry={() => void flush()} />)}
      {set_aside && <SetAsideNotice ref={notice} words={set_aside} label={field.label} on_put_back={(seen) => void put_back(seen)} on_drop={drop_set_aside} />}
      <RichText {...field} value={text} autofocus={autofocus} on_autofocused={show_notice} on_change={change} on_blur={() => void flush()} />
    </>
  );
}
