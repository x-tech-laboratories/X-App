// The app's widgets on an Android home screen, whichever part of the app keeps its data: its page, or its own daemon on
// the phone. Android draws the widgets while the app is closed, so whoever keeps the data hands it their rows as they
// stand after each change, made from the entity each widget shows. A tick changed there comes back as a HomeEdit, which
// waits on the Android side (HomeWidget) until it was saved. Nothing here needs a page.

// ── Imports ──────────────────────────────────────────────────────────────────

import { item_link } from "../items.ts";
import { create_autosaver, type Autosaver } from "../web/autosave.ts";
import { escape_html, inline_html, markdown_blocks } from "../web/markdown_html.ts";
import { set_task, task_marks } from "../web/markdown_text.ts";
import { entity_columns, entity_words, is_editable } from "../web/react/entity_views.tsx";
import { shown_text } from "../web/shown_text.ts";
import { is_single, read_widget_records, shown_entity, type EntityWidget, type ListedEntity, type WidgetRecord } from "./entity_widgets.ts";
import type { WidgetSpec } from "./widgets.ts";

// ── Rows ─────────────────────────────────────────────────────────────────────

// One row as Android draws it: simple HTML, a tick for a thing done or not, and a smaller line under it.
export interface HomeRow {
  html: string;
  done?: boolean;
  // Which thing its tick is, handed back in a HomeEdit; a row without one only shows its tick.
  tick?: string;
  detail?: string;
  // How deep in a nested list it stands.
  depth?: number;
  // The item it opens; the widget's own link unless set.
  link?: string;
}

export interface HomeWidget {
  name: string;
  empty: string;
  // What a tap beside the rows opens, or "" for the app's first page.
  link: string;
  rows: HomeRow[];
}

// Android draws every row it is given, and all of them cross to its launcher.
export const most_rows = 200;

type Block = ReturnType<typeof markdown_blocks>[number];

// Android's HTML runs a code block's lines together.
const code_html = (text: string): string => `<tt>${escape_html(text.trimEnd()).replaceAll("\n", "<br>")}</tt>`;

// A block's words as HTML, without a task's box, which is drawn as the row's tick.
function block_html(block: Block): string {
  if (block.type === "code") return code_html(block.text as string);
  if (block.type === "table") return [block.header, ...block.rows].map((row: { tokens: Block[] }[]) => row.map((cell) => inline_html(cell.tokens)).join(" · ")).join("<br>");
  if (block.type === "blockquote") return (block.tokens ?? []).map(block_html).filter(Boolean).join("<br>");
  if (block.type === "html") return escape_html((block.text as string).trimEnd());
  return inline_html((block.tokens ?? []).filter((token) => token.type !== "checkbox"));
}

// A Markdown text as rows, one for each paragraph, heading and list item, a task's box as its tick.
export function markdown_rows(text: string): HomeRow[] {
  const rows: HomeRow[] = [];
  const add_list = (list: Block, depth: number): void => {
    (list.items as Block[]).forEach((item, index) => {
      const inside = item.tokens ?? [];
      const marker = item.task ? "" : list.ordered ? `${Number(list.start) + index}. ` : "• ";
      const html = inside.filter((block) => block.type !== "list" && block.type !== "space").map(block_html).filter(Boolean).join("<br>");
      rows.push({ html: marker + html, ...(item.task ? { done: item.checked === true } : {}), ...(depth ? { depth } : {}) });
      for (const block of inside) if (block.type === "list") add_list(block, depth + 1);
    });
  };
  for (const block of markdown_blocks(text)) {
    if (block.type === "list") add_list(block, 0);
    else if (block.type === "heading") rows.push({ html: `<b>${block_html(block)}</b>` });
    else if (block.type === "table") rows.push(...block_html(block).split("<br>").map((html) => ({ html })));
    else if (!["space", "hr", "def"].includes(block.type)) rows.push({ html: block_html(block) });
  }
  // A tick can be changed only where the text's own task lines are the ones drawn, one for one.
  const marks = task_marks(text);
  const tasks = rows.filter((row) => row.done !== undefined);
  if (tasks.length === marks.length) tasks.forEach((row, place) => (row.tick = `${place}:${marks[place]!.label}`));
  return rows;
}

// The field a record's tick stands for: its first yes-or-no field shown.
const tick_field = (widget: EntityWidget): string | undefined => shown_entity(widget).keys.find((key) => widget.entity.fields[key]!.type === "boolean");

// A record as a row: its title, its first yes-or-no field as the tick, and its other shown fields as the line under it.
function record_row(widget: EntityWidget, entity: ListedEntity, record: WidgetRecord, scheme: string): HomeRow {
  const shown = shown_entity(widget);
  const title = shown.keys.find((key) => entity.fields[key]!.title);
  const tick = tick_field(widget);
  const columns = entity_columns<WidgetRecord>({ ...shown, keys: shown.keys.filter((key) => key !== title && key !== tick) });
  const detail = columns.map((column) => shown_text(column, record)).filter(Boolean).join(" · ");
  const ticked = tick ? { done: Boolean(record[tick]), ...(is_editable(entity.fields[tick]!) ? { tick: record.id } : {}) } : {};
  return { html: escape_html(entity.title_of(record)), ...ticked, ...(detail ? { detail } : {}), link: item_link(scheme, entity.name, record.id) };
}

export type HomeWidgetSpec = WidgetSpec & { shows: EntityWidget };

// What the home screen shows of a widget now.
export async function home_widget(spec: HomeWidgetSpec, api: object, scheme: string): Promise<HomeWidget> {
  const { entity, empty } = spec.shows;
  const records = await read_widget_records(spec.shows, api);
  if (is_single(entity)) {
    const text = String(records[0]?.[entity.text_field] ?? "");
    const rows = entity.fields[entity.text_field]!.type === "markdown" ? markdown_rows(text) : text.split("\n").filter(Boolean).map((line) => ({ html: escape_html(line) }));
    return { name: spec.name, empty: empty ?? `${entity.label} is empty`, link: item_link(scheme, entity.name, entity.name), rows: rows.slice(0, most_rows) };
  }
  return { name: spec.name, empty: empty ?? entity_words(entity).empty, link: "", rows: records.slice(0, most_rows).map((record) => record_row(spec.shows, entity, record, scheme)) };
}

// ── Edits ────────────────────────────────────────────────────────────────────

// A tick changed on the home screen: the widget and its row's tick, and whether it is done now.
export interface HomeEdit {
  id: number;
  widget: string;
  tick: string;
  done: boolean;
}

// Saves one edit with the entity's own update call; one whose record or task is gone changes nothing.
export async function save_home_edit(spec: HomeWidgetSpec, api: object, edit: HomeEdit): Promise<void> {
  const { entity } = spec.shows;
  const update = (api as Record<string, (...args: unknown[]) => Promise<unknown>>)[entity.call_names.update]!;
  const records = await read_widget_records({ entity }, api);
  if (is_single(entity)) {
    const cut = edit.tick.indexOf(":");
    const text = set_task(String(records[0]?.[entity.text_field] ?? ""), Number(edit.tick.slice(0, cut)), edit.tick.slice(cut + 1), edit.done);
    if (text !== null) await update({ [entity.text_field]: text });
    return;
  }
  const field = tick_field(spec.shows);
  if (field && records.some((record) => record.id === edit.tick)) await update(edit.tick, { [field]: edit.done });
}

// ── Keeping them current ─────────────────────────────────────────────────────

// The Android side, reached by the page's plugin or the daemon's bridge.
export interface HomeScreen {
  // Keeps every widget's rows by the widget's id, forgets the edits up to the one of that id, which are saved, and draws the widgets again.
  set: (shown: { widgets: Record<string, HomeWidget>; saved: number }) => Promise<unknown>;
  // The edits not saved yet, oldest first.
  get_edits: () => Promise<{ edits: HomeEdit[] }>;
}

export interface HomeWidgetsApp {
  id: string;
  link_scheme?: string;
  widgets?: readonly WidgetSpec[];
}

export const home_widget_specs = (app: Pick<HomeWidgetsApp, "widgets">): HomeWidgetSpec[] => (app.widgets ?? []).filter((spec): spec is HomeWidgetSpec => spec.shows !== undefined && spec.places.includes("home_screen"));

// Saves what was ticked on the home screen and hands over the widgets, now and a moment after each change it is told of; null for an app with none.
export function keep_home_widgets(app: HomeWidgetsApp, api: () => object, screen: HomeScreen): Pick<Autosaver<null>, "change" | "flush" | "leave"> | null {
  const specs = home_widget_specs(app);
  if (specs.length === 0) return null;
  const scheme = app.link_scheme ?? app.id;
  let sent = "";
  const send = async (): Promise<void> => {
    const { edits } = await screen.get_edits();
    for (const edit of edits) {
      const spec = specs.find((each) => each.id === edit.widget);
      if (spec) await save_home_edit(spec, api(), edit);
    }
    const widgets = Object.fromEntries(await Promise.all(specs.map(async (spec) => [spec.id, await home_widget(spec, api(), scheme)] as const)));
    const text = JSON.stringify(widgets);
    if (text === sent && edits.length === 0) return;
    await screen.set({ widgets, saved: edits.at(-1)?.id ?? 0 });
    sent = text;
  };
  // A failure, such as a daemon that stopped, leaves the widgets and edits as they were until the next change.
  return create_autosaver<null>({ save: send, on_error: (error) => console.warn("The home screen's widgets were not updated", error) });
}
