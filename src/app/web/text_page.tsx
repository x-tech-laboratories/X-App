// A page that is one text filling the window and saving itself, for a record app/single_entity keeps: text_page gives
// the page for an app's list, so the app writes no view.

// ── Imports ──────────────────────────────────────────────────────────────────

import { PageHeading } from "../../web/react/layout.tsx";
import { SaveStatus, use_autosave } from "../../web/react/autosave.tsx";
import { RichText } from "../../web/react/rich_text.tsx";
import { Loaded } from "../../web/react/states.tsx";
import { HistoryButton } from "./item_history.tsx";
import { calls, use_data } from "./page.ts";
import type { AppPage } from "./settings_page.tsx";

// ── Page ─────────────────────────────────────────────────────────────────────

export interface TextPageOptions {
  // The record's name, as single_entity_feature has it, such as "pad"; also the page's route.
  name: string;
  label: string;
  // The Markdown field shown.
  field: string;
  placeholder?: string;
}

type RecordCalls = Record<string, (...args: unknown[]) => Promise<unknown>>;

const record_calls = (): RecordCalls => calls() as unknown as RecordCalls;

function TextEditor({ stored, name, label, field, placeholder }: TextPageOptions & { stored: string }) {
  const { text, state, change, flush } = use_autosave(stored, (next) => record_calls()[`update_${name}`]!({ [field]: next }));
  return (
    <>
      <PageHeading
        title={label}
        actions={
          <div className="inline-row">
            <SaveStatus state={state} on_retry={() => void flush()} />
            <HistoryButton kind={name} item_id={name} name={label} />
          </div>
        }
      />
      <RichText label={label} value={text} on_change={change} on_blur={() => void flush()} autofocus class_name="fills" {...(placeholder ? { placeholder } : {})} />
    </>
  );
}

function TextView(options: TextPageOptions) {
  const stored = use_data(async () => String(((await record_calls()[`get_${options.name}`]!()) as Record<string, unknown>)[options.field] ?? ""), [options.name, options.field]);
  return <Loaded resource={stored}>{(text) => <TextEditor {...options} stored={text} />}</Loaded>;
}

// Its item link's id, such as x-pad://pad/pad, opens the same view.
export function text_page(options: TextPageOptions): AppPage {
  return { id: options.name, label: options.label, view: () => <TextView {...options} />, view_key: () => "", contained: true };
}
