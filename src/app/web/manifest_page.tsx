// The page side of a manifest: its pages, each drawn from the record it shows, X-App's history or one of the app's own
// views, and its shortcuts. The page's entry (app_build) hands what this gives to render_app.

// ── Imports ──────────────────────────────────────────────────────────────────

import { entity_data_source } from "../../dashboard.ts";
import { use_shortcuts, type Shortcut } from "../../web/react/shortcuts.ts";
import { is_single, type ListedEntity } from "../entity_widgets.ts";
import { names_of_entity, type Manifest, type PageSpec, type PageTools, type WebPart } from "../manifest.ts";
import { call_tools, type ManifestApp } from "../manifest_app.ts";
import { entity_link_add, type LinkAdd } from "./add_links.tsx";
import { HistoryView } from "./item_history.tsx";
import { calls } from "./page.ts";
import type { PageDashboard } from "./page_dashboards.tsx";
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

const offers_list = (manifest: Manifest, { name }: ListedEntity): boolean => manifest.entities![name]!.calls?.includes("list") !== false;

// What the page shows, and how it sits in the window where that is not as any page does.
function shown_by(manifest: Manifest, app: ManifestApp, id: string, page: PageSpec<string>, tools: Tools): Pick<AppPage, "view" | "view_key" | "contained"> {
  const own = (manifest.web as AnyWeb | undefined)?.views?.[page.shows];
  if (own) return { view: (parts) => own(tools, parts) };
  if (page.shows === "history") return { view: () => <HistoryView {...(page.label === "History" ? {} : { title: page.label })} {...(page.subtitle ? { subtitle: page.subtitle } : {})} /> };
  const entity = app.entities[page.shows];
  if (!entity) throw new Error(`${manifest.name}'s page ${id} shows ${page.shows}, which is none of its entities or views.`);
  const spec = manifest.entities![page.shows]!;
  if (is_single(entity)) {
    const placeholder = spec.fields[entity.text_field]!.placeholder;
    return text_page({ name: entity.name, label: page.label, field: entity.text_field, ...(placeholder ? { placeholder } : {}) });
  }
  // A link is picked from the records it points at, where the app lists them.
  const links = Object.fromEntries(Object.entries(spec.fields).flatMap(([key, field]) => Object.values(app.entities).flatMap((each) => (field.type === "link" && !is_single(each) && each.table === field.to && offers_list(manifest, each) ? [[key, each]] : []))));
  return { view: () => <RecordsPage links={links} entity={entity as ListedEntity} add_with={spec.add_with ?? []} {...(spec.calls ? { calls: spec.calls } : {})} has_history={!spec.part_of} title={page.label} subtitle={page.subtitle} /> };
}

// Links may add to each record a page shows, as the app's own Add button may.
function link_adds_of(manifest: Manifest, app: ManifestApp): Record<string, LinkAdd> {
  return Object.fromEntries(
    Object.entries(manifest.pages).flatMap(([id, page]) => {
      const entity = Object.hasOwn(app.entities, page.shows) ? app.entities[page.shows] : undefined;
      const add_with = manifest.entities?.[page.shows]?.add_with ?? [];
      return entity && (is_single(entity) || (add_with.length > 0 && !entity.given_id && !entity.key)) ? [[page.shows, entity_link_add(entity, id, add_with)]] : [];
    }),
  );
}

// Expands declarative dashboard.entities entries into DataSources backed by each entity's list call.
function resolve_dashboard(manifest: Manifest, dashboard: PageDashboard | undefined): PageDashboard | undefined {
  if (!dashboard?.entities?.length) return dashboard;
  const from_entities = dashboard.entities.map((entry) => {
    const spec_entry = typeof entry === "string" ? { entity: entry } : entry;
    const spec = manifest.entities?.[spec_entry.entity];
    if (!spec) throw new Error(`${manifest.name}'s dashboard names entity ${spec_entry.entity}, which is not in entities.`);
    const { plural } = names_of_entity(spec_entry.entity, spec);
    const { entity: _name, load, ...options } = spec_entry;
    const loader = load ?? (async () => {
      const fn = (calls() as unknown as Record<string, (() => Promise<readonly Readonly<Record<string, unknown>>[]>) | undefined>)[`list_${plural}`];
      if (!fn) throw new Error(`${manifest.name}'s dashboard needs list_${plural} (add "list" to ${spec_entry.entity}.calls or pass a custom load).`);
      return fn();
    });
    return entity_data_source(spec_entry.entity, spec, loader, options);
  });
  return { ...dashboard, data_sources: [...from_entities, ...(dashboard.data_sources ?? [])] };
}

export function manifest_pages(manifest: Manifest, app: ManifestApp): AppPages & { app: ManifestApp } {
  const tools = page_tools(manifest);
  const { views: _views, page_parts = {}, shortcuts = {}, use_chrome, ...web } = (manifest.web ?? {}) as AnyWeb;
  const keys = Object.entries(shortcuts).map(([combination, shortcut]): Shortcut => {
    const { run, ...how } = typeof shortcut === "function" ? { run: shortcut } : shortcut;
    return { ...how, keys: combination, run: () => void run(tools) };
  });
  const unknown = Object.keys(page_parts).find((id) => !Object.hasOwn(manifest.pages, id));
  if (unknown !== undefined) throw new Error(`${manifest.name}'s web.page_parts names ${unknown}, which is none of its pages.`);
  return {
    link_adds: link_adds_of(manifest, app),
    ...web,
    app,
    // What the page says of itself wins over how what it shows usually sits.
    pages: Object.entries(manifest.pages).map(([id, { shows: _shows, subtitle: _subtitle, ...page }]): AppPage => {
      const part = page_parts[id];
      const dashboard = resolve_dashboard(manifest, part?.dashboard);
      return { ...shown_by(manifest, app, id, manifest.pages[id]!, tools), ...page, ...part, ...(dashboard ? { dashboard } : {}), id };
    }),
    use_chrome: (parts): AppChrome => {
      use_shortcuts(keys);
      return use_chrome?.(parts) ?? {};
    },
  };
}
