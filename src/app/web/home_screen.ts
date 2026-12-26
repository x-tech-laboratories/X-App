// The app's widgets on an Android home screen: Android draws them while the app is closed, so the page hands it their
// rows as they stand after each change, made from the entity each widget shows. A tap comes back as the item's link, or
// opens the widget's own page in a sheet over the home screen (HomeSheet), where it is edited; a tick comes back as a
// HomeEdit, which waits on the Android side until a page has saved it.

// ── Imports ──────────────────────────────────────────────────────────────────

import { registerPlugin } from "@capacitor/core";

import { indexed_db_files, open_wasm_database } from "../../web/sqlite_wasm.ts";
import { set_task, task_marks } from "../../web/markdown_text.ts";
import { item_link } from "../../items.ts";
import { create_autosaver, on_page_leave } from "../../web/autosave.ts";
import { entity_columns, entity_words } from "../../web/react/entity_views.tsx";
import { escape_html, render_markdown } from "../../web/react/markdown.tsx";
import { shown_text } from "../../web/react/spec_form.tsx";
import type { App } from "../define.ts";
import { is_single, read_widget_records, shown_entity, type EntityWidget, type ListedEntity, type WidgetRecord } from "../entity_widgets.ts";
import { app_link, route_of_link } from "../links.ts";
import { widget_section, type WidgetSpec } from "../widgets.ts";
import { as_client, hold_page_lock, type PhoneLifecycle } from "./android.ts";
import { calls, data_watch } from "./page.ts";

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
  // The item it opens in the app; the widget's own page unless set.
  link?: string;
}

export interface HomeWidget {
  name: string;
  empty: string;
  // What its name opens in the app, or "" for the app's first page, and its own page, where it is edited.
  link: string;
  sheet: string;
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
  const marks = task_marks(text);
  for (const block of page.body.children) {
    if (block.matches("ul, ol")) add_list(block, 0);
    else if (block.matches("table")) for (const row of block.querySelectorAll("tr")) rows.push({ html: [...row.children].map((cell) => cell.innerHTML).join(" · ") });
    // Android's HTML runs a code block's lines together.
    else if (block.matches("pre")) rows.push({ html: `<tt>${escape_html((block.textContent ?? "").trimEnd()).replaceAll("\n", "<br>")}</tt>` });
    else if (!block.matches("hr")) rows.push({ html: /^H\d$/.test(block.tagName) ? `<b>${block.innerHTML}</b>` : block.innerHTML.trim() });
  }
  // A tick can be changed only where the text's own task lines are the ones drawn, one for one.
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
  return { html: escape_html(entity.title_of(record)), ...(tick ? { done: Boolean(record[tick]), ...(entity.fields[tick]!.writable === false ? {} : { tick: record.id }) } : {}), ...(detail ? { detail } : {}), link: item_link(scheme, entity.name, record.id) };
}

// What the home screen shows of a widget now.
export async function home_widget(spec: EntityWidgetSpec, api: object, scheme: string): Promise<HomeWidget> {
  const { entity, empty } = spec.shows;
  const records = await read_widget_records(spec.shows, api);
  const sheet = app_link(scheme, `${widget_section}/${spec.id}`);
  if (is_single(entity)) {
    const text = String(records[0]?.[entity.text_field] ?? "");
    const rows = entity.fields[entity.text_field]!.type === "markdown" ? markdown_rows(text) : text.split("\n").filter(Boolean).map((line) => ({ html: escape_html(line) }));
    return { name: spec.name, empty: empty ?? `${entity.label} is empty`, link: item_link(scheme, entity.name, entity.name), sheet, rows: rows.slice(0, most_rows) };
  }
  return { name: spec.name, empty: empty ?? entity_words(entity).empty, link: "", sheet, rows: records.slice(0, most_rows).map((record) => record_row(spec.shows, entity, record, scheme)) };
}

// ── Edits ────────────────────────────────────────────────────────────────────

// A tick changed on the home screen: the widget and its row's tick, and whether it is done now.
export interface HomeEdit {
  id: number;
  widget: string;
  tick: string;
  done: boolean;
}

type EntityWidgetSpec = WidgetSpec & { shows: EntityWidget };

// Saves one edit with the entity's own update call; one whose record or task is gone changes nothing.
export async function save_home_edit(spec: EntityWidgetSpec, api: object, edit: HomeEdit): Promise<void> {
  const { entity } = spec.shows;
  const update = (api as Record<string, (...args: unknown[]) => Promise<unknown>>)[entity.call_names.update]!;
  const records = await read_widget_records({ entity }, api);
  if (is_single(entity)) {
    const [place, label] = [edit.tick.slice(0, edit.tick.indexOf(":")), edit.tick.slice(edit.tick.indexOf(":") + 1)];
    const text = set_task(String(records[0]?.[entity.text_field] ?? ""), Number(place), label, edit.done);
    if (text !== null) await update({ [entity.text_field]: text });
    return;
  }
  const field = tick_field(spec.shows);
  if (field && records.some((record) => record.id === edit.tick)) await update(edit.tick, { [field]: edit.done });
}

// Saves the edits waiting on the Android side and hands over the widgets as they then stand; saved runs before the edits are forgotten.
async function answer_edits(specs: EntityWidgetSpec[], api: object, scheme: string, plugin: Pick<HomeWidgetsPlugin, "set" | "get_edits" | "forget_edits">, hand_over: (widgets: Record<string, HomeWidget>) => Promise<void>, saved = async (): Promise<void> => {}): Promise<void> {
  const { edits } = await plugin.get_edits();
  for (const edit of edits) {
    const spec = specs.find((each) => each.id === edit.widget);
    if (spec) await save_home_edit(spec, api, edit);
  }
  await saved();
  await hand_over(Object.fromEntries(await Promise.all(specs.map(async (spec) => [spec.id, await home_widget(spec, api, scheme)] as const))));
  if (edits.length > 0) await plugin.forget_edits({ up_to: edits.at(-1)!.id });
}

const home_specs = (app: { widgets?: readonly WidgetSpec[] }): EntityWidgetSpec[] => (app.widgets ?? []).filter((spec): spec is EntityWidgetSpec => spec.shows !== undefined && spec.places.includes("home_screen"));

// ── Plugin ───────────────────────────────────────────────────────────────────

export interface HomeWidgetsPlugin {
  // Keeps every widget's rows by the widget's id, and draws those on the home screen again.
  set: (options: { widgets: Record<string, HomeWidget> }) => Promise<void>;
  // The edits made on the home screen that no page has saved yet, oldest first, and the last one saved, to forget it and those before.
  get_edits: () => Promise<{ edits: HomeEdit[] }>;
  forget_edits: (options: { up_to: number }) => Promise<void>;
  // An edit was made while this page is open.
  addListener: (event: "edited", listener: () => void) => unknown;
}

export const home_widgets_plugin = registerPlugin<HomeWidgetsPlugin>("XLibsHomeWidgets");

export interface HomeScreenOptions {
  lifecycle: Pick<PhoneLifecycle, "addListener" | "getLaunchUrl">;
  plugin?: HomeWidgetsPlugin;
}

// ── Start ────────────────────────────────────────────────────────────────────

// Hands Android the widgets now and a moment after each change, or at once as the app goes to the background.
function keep_home_widgets(specs: EntityWidgetSpec[], scheme: string, plugin: HomeWidgetsPlugin): void {
  let sent = "";
  const send = (): Promise<void> =>
    answer_edits(specs, calls(), scheme, plugin, async (widgets) => {
      const text = JSON.stringify(widgets);
      if (text === sent) return;
      await plugin.set({ widgets });
      sent = text;
    });
  // A failure, such as a daemon that stopped, leaves the widgets as they were until the next change.
  const sender = create_autosaver<null>({ save: send, on_error: (error) => console.warn("The home screen's widgets were not updated", error) });
  data_watch.subscribe(() => sender.change(null));
  on_page_leave(sender.leave);
  const send_now = (): void => {
    // Android ticked the row itself, so what it was sent last no longer says what it shows.
    sent = "";
    sender.change(null);
    void sender.flush();
  };
  plugin.addListener("edited", send_now);
  send_now();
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

  const specs = home_specs(app);
  if (specs.length > 0) keep_home_widgets(specs, scheme, plugin);
}

// ── While the app is closed ──────────────────────────────────────────────────

// What HomeEdits' own WebView, which shows nothing and has no Capacitor, offers the page it loads.
export interface HomeHost {
  edits: () => string;
  forget: (up_to: number) => void;
  set: (widgets: string) => void;
  // Closes the WebView.
  finished: () => void;
}

// Saves the edits made on the home screen into the phone's own copy, with no page of the app open. An open page, which
// holds the copy, saves them itself; so does the next one to open where a daemon or server keeps the data, or where the
// copy waits for an upgrade, which is backed up first.
export async function answer_home_host(app: App, host: HomeHost, files = indexed_db_files(app.id)): Promise<void> {
  try {
    if (app.phone === "portal" || app.phone === "daemon" || !(await hold_page_lock(app.id, true))) return;
    if (!(await files.read(app.database_file))) return;
    const database = await open_wasm_database({ files, file_name: app.database_file });
    if (app.needs_upgrade(database.connection)) return;
    app.open_store(database.connection);
    const plugin = {
      set: async ({ widgets }: { widgets: Record<string, HomeWidget> }) => host.set(JSON.stringify(widgets)),
      get_edits: async () => ({ edits: JSON.parse(host.edits()) as HomeEdit[] }),
      forget_edits: async ({ up_to }: { up_to: number }) => host.forget(up_to),
    };
    const api = as_client(app.bind_methods(() => database.connection, () => undefined));
    await answer_edits(home_specs(app), api, app.link_scheme ?? app.id, plugin, (widgets) => plugin.set({ widgets }), database.save_now);
  } catch (error) {
    console.error("The home screen's edits wait for the app to open", error);
  } finally {
    host.finished();
  }
}
