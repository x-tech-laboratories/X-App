// Links that add something, such as x-pad://pad/add?text=Buy%20milk: the page says what the link would add and adds it
// only once the user agrees, since any program or web page can open one.

// ── Imports ──────────────────────────────────────────────────────────────────

import { useEffect } from "react";

import type { EntityField } from "../../entity.ts";
import { is_day } from "../../dates.ts";
import { append_markdown } from "../../web/markdown_text.ts";
import { confirm_dialog } from "../../web/react/dialog.tsx";
import { is_editable } from "../../web/react/entity_views.tsx";
import { SettingRow } from "../../web/react/layout.tsx";
import { use_route } from "../../web/react/shell.tsx";
import { show_error, toast } from "../../web/react/toasts.tsx";
import { is_single, type ListedEntity, type SingleEntity } from "../entity_widgets.ts";
import { add_record } from "./records_page.tsx";
import { calls } from "./page.ts";

// ── What a link adds ─────────────────────────────────────────────────────────

// How a link adds to one kind of record, named by the kind in render_app's link_adds.
export interface LinkAdd {
  // What it adds to, such as "Task".
  label: string;
  // The page shown once the link is taken, such as "tasks".
  page: string;
  // What the link's values would add, or an error saying why they cannot be.
  read: (values: URLSearchParams) => { shown: readonly [label: string, value: string][]; add: () => Promise<unknown> };
}

type RecordCalls = Record<string, (...args: unknown[]) => Promise<unknown>>;

const record_calls = (): RecordCalls => calls() as unknown as RecordCalls;

// A link's text as the field takes it; undefined when it does not, as for a link to another record.
function field_value(field: EntityField, text: string): unknown {
  switch (field.type) {
    case "text":
    case "markdown":
      return text;
    case "number":
    case "money":
    case "integer":
      return text.trim() !== "" && Number.isFinite(Number(text)) && (field.type !== "integer" || Number.isInteger(Number(text))) ? Number(text) : undefined;
    case "boolean":
      return { true: true, false: false }[text];
    case "choice":
      return field.options?.includes(text) ? text : undefined;
    case "date":
      return is_day(text) ? text : undefined;
    default:
      return undefined;
  }
}

// How a link adds one of the app's records, or adds text to the end of the one it keeps.
export function entity_link_add(entity: ListedEntity | SingleEntity, page: string, add_with: readonly string[] = []): LinkAdd {
  const label = entity.label;
  return {
    label,
    page,
    read: (given) => {
      const values = Object.fromEntries(
        [...given].map(([key, text]) => {
          const field = Object.hasOwn(entity.fields, key) && !(is_single(entity) && key !== entity.text_field) ? entity.fields[key] : undefined;
          const value = field && is_editable(field) ? field_value(field, text) : undefined;
          if (value === undefined) throw new Error(`This link gives ${label} something it does not take: ${key}.`);
          return [key, value];
        }),
      );
      const needed = is_single(entity) ? [entity.text_field] : add_with;
      const missing = needed.find((key) => String(values[key] ?? "").trim() === "");
      if (missing !== undefined) throw new Error(`This link does not say the ${entity.label_of(missing).toLowerCase()} to add.`);
      return {
        shown: Object.keys(values).map((key) => [entity.label_of(key), given.get(key)!]),
        add: async () => {
          if (!is_single(entity)) return add_record(entity, add_with, values);
          const kept = (await record_calls()[entity.call_names.get]!()) as Record<string, unknown>;
          await record_calls()[entity.call_names.update]!({ [entity.text_field]: append_markdown(String(kept[entity.text_field] ?? ""), String(values[entity.text_field])) });
        },
      };
    },
  };
}

// ── Asking ───────────────────────────────────────────────────────────────────

// Asks about the link the page is on, then leaves its address, so going back or loading again does not ask twice.
export function AddLinkPrompt({ adds }: { adds: Readonly<Record<string, LinkAdd>> }) {
  const { parts, query } = use_route();
  const [kind = "", action] = parts;
  const link_add = parts.length === 2 && action === "add" && query.size > 0 && Object.hasOwn(adds, kind) ? adds[kind]! : null;
  const values = link_add ? query.toString() : "";

  useEffect(() => {
    if (!link_add) return;
    location.replace(`#/${link_add.page}`);
    try {
      const { shown, add } = link_add.read(new URLSearchParams(values));
      confirm_dialog({
        title: `Add to ${link_add.label}?`,
        message: <><p>This comes from a link or another app. Add it only if you opened or shared it.</p>{shown.map(([label, value]) => <SettingRow key={label} label={label}><pre className="output">{value}</pre></SettingRow>)}</>,
        confirm_label: "Add",
        busy_label: "Adding…",
        run: () => add().then(() => void toast("Added.", { tone: "good" }), show_error),
      });
    } catch (error) {
      show_error(error);
    }
  }, [link_add, values]);
  return null;
}
