// A page that is one text filling the window and saving itself, for a record app/single_entity keeps: text_page gives
// the page for an app's list and text_widget the same text as a widget, so the app writes no view.

// ── Imports ──────────────────────────────────────────────────────────────────

import { PageHeading } from "../../web/react/layout.tsx";
import { AutosaveText } from "../../web/react/autosave.tsx";
import { Loaded } from "../../web/react/states.tsx";
import { HistoryButton } from "./item_history.tsx";
import { by_name } from "../../api_spec.ts";
import { is_changed_since_typed } from "../../typed_on.ts";
import type { SaveCheck } from "../../web/text_saver.ts";
import { calls, data_watch, page, use_data } from "./page.ts";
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

// The field's name in this browser. On the web apps may share an address under folders of their own; elsewhere the page's folder changes with every update and the storage is the app's alone. A window may work on another server's copy.
async function kept_name(name: string, field: string): Promise<string> {
  const connection = (await page().connections?.list_connections())?.current ?? "";
  return [page().host === "web" ? new URL(".", location.href).href : page().host, connection, name, field].join("|");
}

// Saves the field. The texts it was typed on are given by name, so a server that does not know them refuses rather than saves over anything. A refusal because of them means this page has missed a change.
async function save_field(name: string, field: string, text: string, { typed_on, save_id }: SaveCheck): Promise<void> {
  const update = record_calls()[`update_${name}`]!;
  const changes = { [field]: text };
  try {
    await (typed_on === null ? update(changes, null, save_id) : update(by_name({ changes, typed_on, save_id })));
  } catch (error) {
    if (is_changed_since_typed(error)) data_watch.bump();
    throw error;
  }
}

// The record's text, saving itself, under a head given its save status.
function RecordText({ name, label, field, placeholder, head, autofocus = false }: TextPageOptions & { head?: (status: React.ReactNode) => React.ReactNode; autofocus?: boolean }) {
  const stored = use_data(async () => {
    const [record, keep_as] = await Promise.all([record_calls()[`get_${name}`]!(), kept_name(name, field)]);
    return { text: String((record as Record<string, unknown>)[field] ?? ""), keep_as };
  }, [name, field]);
  return (
    <Loaded resource={stored}>
      {({ text, keep_as }) => (
        <AutosaveText
          value={text}
          value_at={stored.current_at}
          keep_as={keep_as}
          save={(next, check) => save_field(name, field, next, check!)}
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

// The same text as a widget, for render_app's widget_views; it takes no focus, since it opens beside other things.
export function text_widget(options: TextPageOptions): () => React.ReactNode {
  return () => <RecordText {...options} />;
}
