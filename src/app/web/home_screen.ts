// The app's widgets on an Android home screen: Android draws them while the app is closed, so the page hands it their
// rows as they stand after each change, made from the entity each widget shows. A tap comes back as the item's link.

// ── Imports ──────────────────────────────────────────────────────────────────

import { registerPlugin } from "@capacitor/core";

import { item_link } from "../../items.ts";
import { create_autosaver, on_page_leave } from "../../web/autosave.ts";
import { entity_columns, entity_words } from "../../web/react/entity_views.tsx";
import { escape_html, render_markdown } from "../../web/react/markdown.tsx";
import { shown_text } from "../../web/react/spec_form.tsx";
import { is_single, read_widget_records, shown_entity, type EntityWidget, type ListedEntity, type WidgetRecord } from "../entity_widgets.ts";
import { route_of_link } from "../links.ts";
import type { WidgetSpec } from "../widgets.ts";
import type { PhoneLifecycle } from "./android.ts";
import { calls, data_watch } from "./page.ts";

// ── Rows ─────────────────────────────────────────────────────────────────────

// One row as Android draws it: simple HTML, a tick for a thing done or not, and a smaller line under it.
export interface HomeRow {
  html: string;
  done?: boolean;
  detail?: string;
  // How deep in a nested list it stands.
  depth?: number;
  // The item it opens; the widget's own link unless set.
  link?: string;
}

export interface HomeWidget {
  name: string;
  empty: string;
  // What the widget opens, or "" for the app's first page.
  link: string;
  rows: HomeRow[];
}

// Android draws every row it is given, and all of them cross to its launcher.
export const most_rows = 200;

// A Markdown text as rows, one for each paragraph, heading and list item, a task's box as its tick.
export function markdown_rows(text: string): HomeRow[] {
  const page = new DOMParser().parseFromString(render_markdown(text), "text/html");
  // Android has no picture to show, so its words stand for it.
  for (const image of page.querySelectorAll("img")) image.replaceWith(image.alt);
  const rows: HomeRow[] = [];
  const add_item = (item: Element, marker: string, depth: number): void => {
    const box = item.querySelector<HTMLInputElement>(":scope > input[type=checkbox], :scope > p > input[type=checkbox]");
    const nested = [...item.children].filter((child) => child.matches("ul, ol"));
    const done = box?.hasAttribute("checked");
    box?.remove();
    for (const list of nested) list.remove();
    rows.push({ html: `${box ? "" : marker}${item.innerHTML.trim()}`, ...(box ? { done: done === true } : {}), ...(depth ? { depth } : {}) });
    for (const list of nested) add_list(list, depth + 1);
  };
  const add_list = (list: Element, depth: number): void => {
    const first = Number(list.getAttribute("start") ?? 1);
    [...list.children].forEach((item, index) => add_item(item, list.matches("ol") ? `${first + index}. ` : "• ", depth));
  };
  for (const block of page.body.children) {
    if (block.matches("ul, ol")) add_list(block, 0);
    else if (block.matches("table")) for (const row of block.querySelectorAll("tr")) rows.push({ html: [...row.children].map((cell) => cell.innerHTML).join(" · ") });
    // Android's HTML runs a code block's lines together.
    else if (block.matches("pre")) rows.push({ html: `<tt>${escape_html((block.textContent ?? "").trimEnd()).replaceAll("\n", "<br>")}</tt>` });
    else if (!block.matches("hr")) rows.push({ html: /^H\d$/.test(block.tagName) ? `<b>${block.innerHTML}</b>` : block.innerHTML.trim() });
  }
  return rows;
}

// A record as a row: its title, its first yes-or-no field as the tick, and its other shown fields as the line under it.
function record_row(widget: EntityWidget, entity: ListedEntity, record: WidgetRecord, scheme: string): HomeRow {
  const shown = shown_entity(widget);
  const title = shown.keys.find((key) => entity.fields[key]!.title);
  const tick = shown.keys.find((key) => entity.fields[key]!.type === "boolean");
  const columns = entity_columns<WidgetRecord>({ ...shown, keys: shown.keys.filter((key) => key !== title && key !== tick) });
  const detail = columns.map((column) => shown_text(column, record)).filter(Boolean).join(" · ");
  return { html: escape_html(entity.title_of(record)), ...(tick ? { done: Boolean(record[tick]) } : {}), ...(detail ? { detail } : {}), link: item_link(scheme, entity.name, record.id) };
}

// What the home screen shows of a widget now.
export async function home_widget(spec: WidgetSpec & { shows: EntityWidget }, api: object, scheme: string): Promise<HomeWidget> {
  const { entity, empty } = spec.shows;
  const records = await read_widget_records(spec.shows, api);
  if (is_single(entity)) {
    const text = String(records[0]?.[entity.text_field] ?? "");
    const rows = entity.fields[entity.text_field]!.type === "markdown" ? markdown_rows(text) : text.split("\n").filter(Boolean).map((line) => ({ html: escape_html(line) }));
    return { name: spec.name, empty: empty ?? `${entity.label} is empty`, link: item_link(scheme, entity.name, entity.name), rows: rows.slice(0, most_rows) };
  }
  return { name: spec.name, empty: empty ?? entity_words(entity).empty, link: "", rows: records.slice(0, most_rows).map((record) => record_row(spec.shows, entity, record, scheme)) };
}

// ── Plugin ───────────────────────────────────────────────────────────────────

export interface HomeWidgetsPlugin {
  // Keeps every widget's rows by the widget's id, and draws those on the home screen again.
  set: (options: { widgets: Record<string, HomeWidget> }) => Promise<void>;
}

export const home_widgets_plugin = registerPlugin<HomeWidgetsPlugin>("XLibsHomeWidgets");

export interface HomeScreenOptions {
  lifecycle: Pick<PhoneLifecycle, "addListener" | "getLaunchUrl">;
  plugin?: HomeWidgetsPlugin;
}

// ── Start ────────────────────────────────────────────────────────────────────

// Hands Android the widgets now and a moment after each change, or at once as the app goes to the background.
function keep_home_widgets(specs: (WidgetSpec & { shows: EntityWidget })[], scheme: string, plugin: HomeWidgetsPlugin): void {
  let sent = "";
  const send = async (): Promise<void> => {
    const widgets = Object.fromEntries(await Promise.all(specs.map(async (spec) => [spec.id, await home_widget(spec, calls(), scheme)] as const)));
    const text = JSON.stringify(widgets);
    if (text === sent) return;
    await plugin.set({ widgets });
    sent = text;
  };
  // A failure, such as a daemon that stopped, leaves the widgets as they were until the next change.
  const sender = create_autosaver<null>({ save: send, on_error: (error) => console.warn("The home screen's widgets were not updated", error) });
  data_watch.subscribe(() => sender.change(null));
  on_page_leave(sender.leave);
  sender.change(null);
  void sender.flush();
}

// Follows links to the app's items, as a widget's tap and a notice open them, and keeps the home screen's widgets current.
export async function start_home_screen(app: { id: string; link_scheme?: string; widgets?: readonly WidgetSpec[] }, { lifecycle, plugin = home_widgets_plugin }: HomeScreenOptions): Promise<void> {
  const scheme = app.link_scheme ?? app.id;
  const follow = (url: string): void => {
    const route = route_of_link(scheme, url);
    if (route) location.hash = route;
  };
  lifecycle.addListener("appUrlOpen", (event) => follow(event.url));
  // The page loaded again by itself is already somewhere, and the link that first started the app is old by then.
  const launch = location.hash === "" ? await lifecycle.getLaunchUrl?.().catch(() => undefined) : undefined;
  if (launch?.url) follow(launch.url);

  const specs = (app.widgets ?? []).filter((spec): spec is WidgetSpec & { shows: EntityWidget } => spec.shows !== undefined && spec.places.includes("home_screen"));
  if (specs.length > 0) keep_home_widgets(specs, scheme, plugin);
}
