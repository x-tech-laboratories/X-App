// A page that is one text filling the window and saving itself, for a record app/single_entity keeps: text_page gives
// the page for an app's list and text_widget the same text as a widget, so the app writes no view.

// ── Imports ──────────────────────────────────────────────────────────────────

import { PageHeading } from "../../web/react/layout.tsx";
import { AutosaveText } from "../../web/react/autosave.tsx";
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

// The record's text, saving itself, under a head given its save status.
function RecordText({ name, label, field, placeholder, head, autofocus = false }: TextPageOptions & { head?: (status: React.ReactNode) => React.ReactNode; autofocus?: boolean }) {
  const stored = use_data(async () => String(((await record_calls()[`get_${name}`]!()) as Record<string, unknown>)[field] ?? ""), [name, field]);
  return (
    <Loaded resource={stored}>
      {(text) => (
        <AutosaveText
          value={text}
          save={(next) => record_calls()[`update_${name}`]!({ [field]: next })}
          label={label}
          autofocus={autofocus}
          class_name="fills"
          {...(placeholder ? { placeholder } : {})}
          {...(head ? { head } : {})}
        />
      )}
    </Loaded>
  );
}

function TextView(options: TextPageOptions) {
  const { name, label } = options;
  const head = (status: React.ReactNode) => (
    <PageHeading
      title={label}
      actions={
        <div className="inline-row">
          {status}
          <HistoryButton kind={name} item_id={name} name={label} />
        </div>
      }
    />
  );
  return <RecordText {...options} head={head} autofocus />;
}

// Its item link's id, such as x-pad://pad/pad, opens the same view.
export function text_page(options: TextPageOptions): AppPage {
  return { id: options.name, label: options.label, view: () => <TextView {...options} />, view_key: () => "", contained: true };
}

// The same text as a widget, for render_app's widget_views; it takes no focus unless told, since it opens beside other things.
export function text_widget(options: TextPageOptions, autofocus = false): () => React.ReactNode {
  return () => <RecordText {...options} autofocus={autofocus} />;
}
