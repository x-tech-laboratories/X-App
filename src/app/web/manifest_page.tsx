// The page side of a manifest: its pages, each drawn from the record it shows, X-App's history or one of the app's own
// views, and its shortcuts. The page's entry (app_build) hands what this gives to render_app.

// ── Imports ──────────────────────────────────────────────────────────────────

import { use_shortcuts, type Shortcut } from "../../web/react/shortcuts.ts";
import { is_single, type ListedEntity } from "../entity_widgets.ts";
import type { Manifest, PageSpec, PageTools, WebPart } from "../manifest.ts";
import { call_tools, type ManifestApp } from "../manifest_app.ts";
import { HistoryView } from "./item_history.tsx";
import { calls } from "./page.ts";
import { RecordsPage } from "./records_page.tsx";
import type { AppChrome, AppPage, AppPages } from "./settings_page.tsx";
import { text_page } from "./text_page.tsx";

// oxlint-disable-next-line typescript/no-explicit-any -- each app's own records and calls
type Tools = PageTools<any, any>;
type AnyWeb = WebPart<string, Tools>;

// ── Tools ────────────────────────────────────────────────────────────────────

export function page_tools(manifest: Manifest): Tools {
  // The page's calls are set once it has started, so each is looked up as it is made.
  const each = new Proxy({} as Record<string, (...args: unknown[]) => unknown>, { get: (_target, name) => (calls() as unknown as Record<string, unknown>)[name as string] });
  return { ...call_tools(manifest, each), open: (route: string) => void (location.hash = `#/${route.replace(/^#?\//, "")}`) } as unknown as Tools;
}

// ── Pages ────────────────────────────────────────────────────────────────────

// What the page shows, and how it sits in the window where that is not as any page does.
function shown_by(manifest: Manifest, app: ManifestApp, id: string, page: PageSpec<string>, tools: Tools): Pick<AppPage, "view" | "view_key" | "contained"> {
  const own = (manifest.web as AnyWeb | undefined)?.views?.[page.shows];
  if (own) return { view: (parts) => own(tools, parts) };
  if (page.shows === "history") return { view: () => <HistoryView {...(page.label === "History" ? {} : { title: page.label })} {...(page.subtitle ? { subtitle: page.subtitle } : {})} /> };
  const entity = app.entities[page.shows];
  if (!entity) throw new Error(`${manifest.name}'s page ${id} shows ${page.shows}, which is none of its records or views.`);
  const spec = manifest.records![page.shows]!;
  if (is_single(entity)) {
    const placeholder = spec.fields[entity.text_field]!.placeholder;
    return text_page({ name: entity.name, label: page.label, field: entity.text_field, ...(placeholder ? { placeholder } : {}) });
  }
  return { view: () => <RecordsPage entity={entity as ListedEntity} add_with={spec.add_with ?? []} title={page.label} subtitle={page.subtitle} /> };
}

export function manifest_pages(manifest: Manifest, app: ManifestApp): AppPages & { app: ManifestApp } {
  const tools = page_tools(manifest);
  const { views: _views, shortcuts = {}, use_chrome, ...web } = (manifest.web ?? {}) as AnyWeb;
  const keys = Object.entries(shortcuts).map(([combination, shortcut]): Shortcut => {
    const { run, ...how } = typeof shortcut === "function" ? { run: shortcut } : shortcut;
    return { ...how, keys: combination, run: () => void run(tools) };
  });
  return {
    ...web,
    app,
    pages: Object.entries(manifest.pages).map(([id, page]): AppPage => ({ ...shown_by(manifest, app, id, page, tools), id, label: page.label, ...(page.icon ? { icon: page.icon } : {}), ...(page.in_sidebar === undefined ? {} : { in_sidebar: page.in_sidebar }) })),
    use_chrome: (parts): AppChrome => {
      use_shortcuts(keys);
      return use_chrome?.(parts) ?? {};
    },
  };
}
