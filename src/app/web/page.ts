// The page's one way to the data, whichever host it runs on, and a watch every view reloads on when anything changed,
// here or on another page or device. An app gets its own typed calls through page_hooks.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { Client } from "../../electron/bridge.ts";
import { use_resource, type Resource } from "../../web/react/states.tsx";
import { create_watch } from "../../web/watch.ts";
import { is_read_only } from "../define.ts";
import type { PageApi } from "../protocol.ts";
import { setting_plugin_storage, type PluginStorage } from "../../plugins.ts";
import { plugins_key } from "../plugin_installs_table.ts";

// ── Api ──────────────────────────────────────────────────────────────────────

type AnyMethods = Record<string, (...args: never[]) => unknown>;

// Bumped after each write this page makes and each change from elsewhere.
export const data_watch = create_watch();

let page_api: PageApi | null = null;

// Each call of a table, a write telling this page's views too, since the host only tells the other pages.
function watched(table: object): Client<AnyMethods> {
  return Object.fromEntries(
    Object.entries(table).map(([name, call]) => [
      name,
      async (...args: unknown[]) => {
        const result: unknown = await (call as (...args: unknown[]) => Promise<unknown>)(...args);
        if (!is_read_only(name)) data_watch.bump();
        return result;
      },
    ]),
  ) as Client<AnyMethods>;
}

let following_changes = false;

export function set_page_api<Methods extends Record<keyof Methods, (...args: never[]) => unknown>>(api: PageApi<Methods>): void {
  const tables = api.tables ? Object.fromEntries(Object.entries(api.tables).map(([name, table]) => [name, watched(table)])) : undefined;
  page_api = { ...(api as unknown as PageApi), calls: watched(api.calls), ...(tables ? { tables } : {}) };
  // Set again when what the host lets the page reach changed, such as after signing in, but followed once.
  if (following_changes) return;
  following_changes = true;
  api.on_change(() => data_watch.bump());
}

// What the host lets the page reach, read again, such as once a browser signed in.
export function set_page_reach(reach: Pick<PageApi, "admin" | "tables">): void {
  const api = page();
  const tables = reach.tables ? Object.fromEntries(Object.entries(reach.tables).map(([name, table]) => [name, watched(table)])) : api.tables;
  page_api = { ...api, ...(reach.admin === undefined ? {} : { admin: reach.admin }), ...(tables ? { tables } : {}) };
}

export function page(): PageApi {
  if (!page_api) throw new Error("the page's api has not been set up");
  return page_api;
}

// Every data call, such as calls().get_settings().
export function calls(): Client<AnyMethods> {
  return page().calls;
}

// The settings calls every app has.
interface SettingCalls {
  get_settings: () => Promise<unknown>;
  set_setting: (key: string, value: unknown) => Promise<void>;
}

// The page's plugin host keeps on/off and each plugin's settings in the app's synced plugins setting, so every device
// agrees; render_app starts a host given as the Plugins section's once these calls can be made.
export function page_plugin_storage(): PluginStorage {
  return setting_plugin_storage(
    async () => ((await (calls() as unknown as SettingCalls).get_settings()) as Record<string, unknown>)[plugins_key],
    async (records) => void (await (calls() as unknown as SettingCalls).set_setting(plugins_key, records)),
  );
}

// One of the app's host tables, such as host_table("stages"), or null where the host does not answer it or does not
// let this viewer reach it.
export function host_table<Methods extends Record<keyof Methods, (...args: never[]) => unknown> = AnyMethods>(name: string): Client<Methods> | null {
  return (page().tables?.[name] as Client<Methods> | undefined) ?? null;
}

// ── Hooks ────────────────────────────────────────────────────────────────────

// Loads with the page's calls and loads again quietly whenever the data changed.
export function use_data<Data>(load: (api: Client<AnyMethods>) => Promise<Data>, dependencies: unknown[] = []): Resource<Data> {
  return use_resource(() => load(calls()), dependencies, { watch: data_watch });
}

// Every setting, the ones never set at their defaults.
export function use_settings(): Resource<Record<string, unknown>> {
  return use_data((api) => api.get_settings!() as Promise<Record<string, unknown>>);
}

// The page's calls typed with the app's own, such as page_hooks<AppMethodsOf<typeof app>>().
export function page_hooks<Methods extends Record<keyof Methods, (...args: never[]) => unknown>>() {
  return {
    page: page as () => PageApi<Methods>,
    calls: calls as unknown as () => Client<Methods>,
    use_data: use_data as unknown as <Data>(load: (api: Client<Methods>) => Promise<Data>, dependencies?: unknown[]) => Resource<Data>,
    use_settings,
    host_table,
  };
}
