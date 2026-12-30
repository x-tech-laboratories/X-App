// The base app's page: the Shell around every section, the router between them, Settings and Your account, and in a
// browser, signing in to the server first. render_app starts it on whichever host it runs.

// ── Imports ──────────────────────────────────────────────────────────────────

import "@x-tech-laboratories/halon/halon-tokens.css";
import "@x-tech-laboratories/halon/halon.css";
import { Fragment, useEffect, useMemo, useState } from "react";

import type { Route } from "../../web/router.ts";
import { create_accounts_client, type Me } from "../../web/accounts.ts";
import { AccountView } from "../../web/react/accounts.tsx";
import type { PermissionScopes } from "../../permissions.ts";
import { SyncCertificatePrompt } from "../../web/react/certificates.tsx";
import { ConnectionSettings } from "../../web/react/connections.tsx";
import { NoDaemon, use_daemon_answering } from "../../web/react/daemon_settings.tsx";
import { PageHeading } from "../../web/react/layout.tsx";
import { Shell, use_route, type ShellSection, type ShellView } from "../../web/react/shell.tsx";
import { DeviceLinkPrompt, keep_link_code } from "../../web/react/link_device.tsx";
import { restore_return_address, SignInForm, use_account } from "../../web/react/sign_in.tsx";
import { Dialogs } from "../../web/react/dialog.tsx";
import { ContextMenus } from "../../web/react/menus.tsx";
import { Toasts } from "../../web/react/toasts.tsx";
import { ShortcutsRow, use_shortcuts_window } from "../../web/react/shortcuts_window.tsx";
import { SyncButton } from "../../web/react/sync_settings.tsx";
import { apply_theme_colors, device_theme_choice, follow_host_theme, pinned_theme_choice, read_server_theme, read_synced_theme, without_synced, type DeviceTheme, type DeviceThemeChoice, type ServerTheme, type ThemeChoice } from "../../web/theme.ts";
import { theme_key, type App } from "../define.ts";
import { widget_of_route, type WidgetPlacement, type WidgetSpec } from "../widgets.ts";
import { phone_outside_fetch, type NativeHttp } from "../outside_fetch.ts";
import type { DaemonStatus, PageApi } from "../protocol.ts";
import type { PhoneDaemonCheck } from "../../phone_daemon_protocol.ts";
import { EntityWidgetView } from "./entity_widget.tsx";
import { AddLinkPrompt } from "./add_links.tsx";
import { PageIconCount, SignedOutIcon } from "./icon_count.tsx";
import { default_plugin_host, start_page_plugins } from "./folder_plugins.ts";
import { draw_app, show_start_failure } from "./start_failed_screen.tsx";
import { desktop_api, is_android, is_desktop, web_api } from "./hosts.ts";
import { apply_density, read_density } from "./density.tsx";
import { calls, data_watch, page, set_page_api, set_page_reach, use_data, use_settings } from "./page.ts";
import { PageDashboardsProvider, PageDashboardsView, type PageDashboard } from "./page_dashboards.tsx";
import type { AccountPrefsClient } from "../../web/react/account_prefs.ts";
import { plugins_section_id } from "./plugins_section.tsx";
import { open_settings_section, SettingsView, type AppPage, type AppPages, type AppSubpage } from "./settings_page.tsx";

export type { AppChrome, AppPage, AppPages, AppSubpage, PageSettingsProps } from "./settings_page.tsx";
export type { PageDashboard } from "./page_dashboards.tsx";
export { PageDashboardsHere } from "./page_dashboards.tsx";

// ── Pages ────────────────────────────────────────────────────────────────────

// Relative, so a server behind a proxy under a folder keeps it.
const accounts = create_accounts_client({ base: "api" });

// Signed in, in a browser: how, and how to sign out.
interface Account {
  me: Me;
  refresh: () => Promise<void>;
  sign_out: () => Promise<void>;
}

function AccountPage({ account, scopes, data_name }: { account: Account; scopes: PermissionScopes | undefined; data_name: string }) {
  return <AccountView client={accounts} on_change={() => void account.refresh()} data_name={data_name} {...(scopes ? { scopes } : {})} />;
}

// Sync on a device that syncs, then the keyboard shortcuts, above the Shell's own theme, account and Settings rows.
function SidebarFoot({ on_open_shortcuts }: { on_open_shortcuts: () => void }) {
  const { device, host } = page();
  return <>
    {device && <SyncButton device={device} subscribe={(listener) => data_watch.subscribe(listener)} on_open_settings={() => open_settings_section("sync")} />}
    {host !== "android" && <ShortcutsRow on_open={on_open_shortcuts} />}
  </>;
}

// The sidebar's first width and the range it is dragged within, remembered on this device unless the app holds it.
export const default_sidebar_width = { default_width: 248, min: 180, max: 480 };

// This device's theme, which every page of the app picks and shows alike.
function app_theme(app: AppPages["app"]): DeviceThemeChoice {
  return device_theme_choice(app.id, { syncs: app.sync !== false, was_synced: app.synced_theme === true });
}

// The look a browser's server pins, read once before the page draws.
async function read_theme_of_server(): Promise<ServerTheme> {
  try {
    const reply = await fetch("api/theme", { cache: "no-store" });
    return reply.ok ? read_server_theme(await reply.json()) : read_server_theme(null);
  } catch {
    return read_server_theme(null);
  }
}

// How long the first page of a device that has not seen the synced theme yet waits for it.
const synced_theme_wait_in_milliseconds = 1000;

// Reads the synced theme before the pages draw, on a device that follows it and has not seen it yet.
async function learn_synced_theme(app: AppPages["app"]): Promise<void> {
  const theme = app_theme(app);
  if (page().server_theme?.scheme || !theme.awaits_synced()) return;
  const read = async (): Promise<unknown> => ((await calls().get_settings!()) as Record<string, unknown>)[theme_key];
  const too_late = new Promise<undefined>((resolve) => setTimeout(resolve, synced_theme_wait_in_milliseconds, undefined));
  const synced = read_synced_theme(await Promise.race([read().catch(() => undefined), too_late]));
  if (synced) theme.take_synced(synced);
}

// The theme of the page: the scheme the server pins, which the page offers no way to change, else this device's.
function use_theme(app: AppPages["app"]): ThemeChoice<DeviceTheme> {
  const pinned = page().server_theme?.scheme ?? null;
  const synced = read_synced_theme(use_settings().data?.[theme_key]);
  const device = useMemo(() => app_theme(app), [app.id, app.sync, app.synced_theme]);
  const theme = useMemo(() => (pinned ? pinned_theme_choice(pinned) : device), [pinned, device]);
  // The desktop window's own parts, such as menus, follow the page's theme.
  useEffect(() => {
    const stop = theme.on_change(() => void page().desktop?.set_window_theme(pinned ?? device.shown()).catch(() => undefined));
    theme.apply();
    return stop;
  }, [theme, device, pinned]);
  useEffect(() => {
    if (!pinned && synced) device.take_synced(synced);
  }, [synced, device, pinned]);
  useEffect(() => (pinned ? undefined : device.follow_other_windows()), [device, pinned]);
  return theme;
}

// The page an empty route opens: the one the app's setting names, once read, or its default; null while still reading.
function use_default_page(pages: AppPages): string | null {
  const key = pages.default_page_setting;
  const chosen = use_data(async (api) => (key ? ((await api.get_settings!()) as Record<string, unknown>)[key] : null), [key]);
  const fallback = pages.default_page ?? pages.pages[0]?.id ?? "settings";
  if (!key) return fallback;
  if (chosen.status === "loading" && chosen.data === null) return null;
  return pages.pages.some((each) => each.id === chosen.data) ? String(chosen.data) : fallback;
}
// Whose dashboards a route shows and the id they are kept under: the page's own on its main route, or those of the
// subpage the route names, or of its first subpage when the page has none of its own.
function dashboard_owner(shown: AppPage, rest: string[]): { id: string; dashboard: PageDashboard } | null {
  if (rest.length === 0 && shown.dashboard) return { id: shown.id, dashboard: shown.dashboard };
  if (rest.length > 1 || !shown.children || shown.children.length < 2) return null;
  const child = rest.length === 0 ? shown.children[0] : shown.children.find((each) => each.id === rest[0]);
  return child?.dashboard ? { id: `${shown.id}/${child.id}`, dashboard: child.dashboard } : null;
}

// A page's view with its dashboards above it, below it, where it puts them or in its place, on its main route or a
// subpage's.
export function with_dashboards(shown: AppPage, rest: string[], app_id: string, client: AccountPrefsClient | null): React.ReactNode {
  const owner = dashboard_owner(shown, rest);
  if (!owner) return shown.view(rest);
  const view = <PageDashboardsView app_id={app_id} page_id={owner.id} dashboard={owner.dashboard} client={client} />;
  const dashboards = <div className="page">{view}</div>;
  if (owner.dashboard.place === "inline") return <PageDashboardsProvider dashboards={view}>{shown.view(rest)}</PageDashboardsProvider>;
  if (owner.dashboard.place === "only") return dashboards;
  if (owner.dashboard.place === "below") return <>{shown.view(rest)}{dashboards}</>;
  return <>{dashboards}{shown.view(rest)}</>;
}

// A widget has its whole window, with only a narrow margin, since whatever places it draws the frame around it.
const widget_box = { height: "100dvh", padding: "var(--space-4)" };

// One widget by itself, at the height its place gives it, with the dialogs and toasts its view may open.
function WidgetFrame({ pages, placed }: { pages: AppPages; placed: WidgetPlacement & { widget: WidgetSpec } }) {
  const { widget, place, size } = placed;
  useEffect(() => {
    document.title = `${widget.name} · ${pages.app.name}`;
  }, [widget.name, pages.app.name]);
  // The widget is the whole of its window, which stays still while a view that fills it scrolls.
  useEffect(() => {
    document.body.classList.add("contained");
    return () => document.body.classList.remove("contained");
  }, []);
  return (
    <>
      <main className={`widget widget-${size} widget-${place}`} style={widget_box} aria-label={widget.name}>{pages.widget_views?.[widget.id]?.({ place, size }) ?? (widget.shows && <EntityWidgetView widget={widget.shows} />)}</main>
      <Toasts />
      <Dialogs />
      <ContextMenus />
    </>
  );
}

function Pages({ pages, account }: { pages: AppPages; account: Account | null }) {
  const default_page = use_default_page(pages);
  const theme = use_theme(pages.app);
  const route = use_route();
  const placed = widget_of_route(pages.app.widgets ?? [], route);
  if (placed) return <WidgetFrame pages={pages} placed={placed} />;
  // An empty route waits for the page the setting names, rather than showing another first.
  if (default_page === null && route.parts.length === 0) return null;
  return <>
    {pages.app.icon_count !== undefined && page().host === "web" && <PageIconCount call={pages.app.icon_count} />}
    {pages.link_adds && <AddLinkPrompt adds={pages.link_adds} />}
    <RoutedPages pages={pages} account={account} theme={theme} default_page={default_page ?? pages.default_page ?? pages.pages[0]?.id ?? "settings"} />
  </>;
}

// The route's parts, "#/plugins" read as Settings' Plugins section unless the app has a page of its own by that id.
function parts_shown(pages: AppPages, { parts }: Route): string[] {
  const is_plugins = parts[0] === plugins_section_id && !pages.pages.some((each) => each.id === plugins_section_id);
  return is_plugins ? ["settings", plugins_section_id] : parts;
}

function RoutedPages({ pages, account, theme, default_page }: { pages: AppPages; account: Account | null; theme: ThemeChoice<DeviceTheme>; default_page: string }) {
  const { app } = pages;
  const route = use_route();
  // Made anew for every change of the address, so naming the same settings section again shows it again.
  const parts = useMemo(() => parts_shown(pages, route), [pages, route]);
  const [section = default_page, ...rest] = parts;
  const shown = pages.pages.find((candidate) => candidate.id === section);
  const is_account = account !== null && section === "account";
  // A page with pages of its own shows the one the route names, or its first; with only one it is the page itself.
  const children = shown?.children && shown.children.length > 1 ? shown.children : [];
  const subpage = children.find((child) => child.id === rest[0]) ?? children[0];
  // Each listed page's items, such as paired devices, from its hook, called in the same order every time.
  const listed = pages.pages.filter((each) => each.in_sidebar !== false);
  const items = listed.map((each) => each.use_items?.() ?? null);
  const shown_items = shown ? (items[listed.indexOf(shown)] ?? []) : [];
  const item = subpage ? undefined : shown_items.find((each) => each.id === rest[0]);
  const named = subpage ?? item;
  const own_title = shown?.title?.(rest) ?? null;
  const label = own_title ?? (shown ? (named ? `${named.label} · ${shown.label}` : shown.label) : is_account ? "Your account" : "Settings");
  const is_settings = !shown && section === "settings";
  const view_key = shown?.view_key ? [section, shown.view_key(rest)].join("/") : parts.join("/");
  const opened_at = useMemo(() => (is_settings && parts[1] ? { section: parts[1] } : undefined), [parts, is_settings]);
  const chrome = pages.use_chrome?.(parts) ?? {};
  const shortcuts = use_shortcuts_window();

  useEffect(() => {
    document.title = `${label} · ${app.name}`;
  }, [label, app.name]);

  // Each listed page's badge, such as how many things wait, from its hook, called in the same order every time.
  const badges = listed.map((each) => each.use_badge?.() ?? null);
  const row_label = (index: number): string => (badges[index] ? `${listed[index]!.label} · ${badges[index]}` : listed[index]!.label);
  const with_icons = listed.some((each) => each.icon);
  // An app's own sidebar content, such as a tree, takes the place of plain sections, so the pages show as rows above it.
  const rows_under = (each: AppPage, index: number): readonly AppSubpage[] => (each.children && each.children.length > 1 ? each.children : (items[index] ?? []));
  const folding = listed.some((each, index) => rows_under(each, index).length > 0);
  const sections: ShellSection[] = listed.map((each, index) => {
    const under = rows_under(each, index);
    return { id: each.id, label: row_label(index), href: `#/${each.id}`, ...(under.length ? { children: under.map((child) => ({ id: child.id, label: child.label, href: `#/${each.id}/${child.id}` })) } : {}) };
  });
  const views: ShellView[] = listed.map((each, index) => ({ id: each.id, label: row_label(index), href: `#/${each.id}`, ...(each.icon ? { icon: each.icon } : {}) }));
  const own_view = shown ? with_dashboards(shown, rest, app.id, account ? accounts : null) : null;
  const view = shown ? own_view : is_account ? <AccountPage account={account} scopes={app.permission_scopes} data_name={app.data_name} /> : <SettingsView pages={pages} opened_at={opened_at} theme={theme} />;
  // Settings stays drawn while its address goes from one of its sections to another or to its top.
  const framed = <Fragment key={is_settings ? section : view_key}>{view}</Fragment>;
  if (chrome.bare) return <>{chrome.around ? chrome.around(framed) : framed}{shortcuts.window}</>;
  return <>
    <Shell
      brand={app.name}
      brand_icon={pages.brand_icon ?? "icon.svg"}
      {...(with_icons || (chrome.sidebar && !folding) ? { views } : { sections })}
      active={shown?.active_as ?? section}
      active_item={named?.id ?? null}
      sections_pref={`${app.id}-sidebar-collapsed`}
      {...(chrome.sidebar ? { sidebar: chrome.sidebar } : {})}
      {...(chrome.tools ? { tools: chrome.tools } : {})}
      {...(chrome.side_pane ? { side_pane: chrome.side_pane } : {})}
      {...((chrome.contained ?? shown?.contained) ? { contained: true } : {})}
      {...(chrome.main_class ? { main_class: chrome.main_class } : {})}
      theme={theme}
      sidebar_width={chrome.sidebar_width ?? { ...default_sidebar_width, storage_key: `${app.id}-sidebar-width` }}
      view_key={view_key}
      user={account ? "Your account" : undefined}
      user_href={account ? "#/account" : undefined}
      on_logout={account ? () => void account.sign_out() : undefined}
      sidebar_foot={<SidebarFoot on_open_shortcuts={shortcuts.open} />}
      settings={{ href: "#/settings" }}
    >
      {chrome.around ? chrome.around(framed) : framed}
    </Shell>
    {shortcuts.window}
  </>;
}

// ── App ──────────────────────────────────────────────────────────────────────

// A browser reaches the server's data, so it signs in; the desktop and phone apps keep their own and sign in only to sync.
// Whether the daemon serving this page still answers, asked by the cheapest route it has.
const ping_own_daemon = (): Promise<boolean> => fetch("api/theme", { cache: "no-store" }).then((reply) => reply.ok, () => false);

function BrowserApp({ pages }: { pages: AppPages }) {
  const { answering, retry } = use_daemon_answering(ping_own_daemon);
  if (!answering) {
    return (
      <NoDaemon
        title={`${location.hostname} isn't answering`}
        text={`This page comes from the ${pages.app.name} daemon at this address, and it stopped answering. It may be restarting. Trying again every 10 seconds.`}
        where={location.origin}
        buttons={<button type="button" className="accent solid" onClick={retry}>Try again</button>}
      />
    );
  }
  return <SignedInBrowserApp pages={pages} />;
}

function SignedInBrowserApp({ pages }: { pages: AppPages }) {
  const { account, refresh, sign_out } = use_account(accounts);
  // What the server lets this viewer reach is read again once they are signed in, as it was read before.
  const [reach_read, set_reach_read] = useState<string | null>(null);
  const signed_in_as = account.state === "signed_in" ? "owner" : null;
  // Read again for each sign-in, which also opens the event stream the server refused meanwhile.
  if (account.state === "signed_out" && reach_read !== null) set_reach_read(null);
  useEffect(() => {
    if (signed_in_as === null || reach_read === signed_in_as) return;
    void (page().reread_abilities?.() ?? Promise.resolve({})).then(async (reach) => {
      set_page_reach(reach);
      // The server gives the plugins and their settings only once signed in.
      if (pages.plugins) await start_page_plugins(pages.plugins.host, page()).catch((error: unknown) => console.error("The plugins could not start", error));
      await learn_synced_theme(pages.app);
      set_reach_read(signed_in_as);
    });
  }, [signed_in_as, reach_read, pages.plugins, pages.app]);
  if (account.state === "checking") return null;
  if (signed_in_as !== null && reach_read !== signed_in_as && page().reread_abilities) return null;
  if (account.state === "signed_out") return <>
    {pages.app.icon_count !== undefined && <SignedOutIcon />}
    <SignInForm client={accounts} title={pages.app.name} icon={pages.brand_icon ?? "icon.svg"} on_signed_in={refresh} />
  </>;
  return <>
    <DeviceLinkPrompt />
    <Pages pages={pages} account={{ me: account.me, refresh, sign_out }} />
  </>;
}

// A phone that keeps no data and has no host yet adds one before anything else.
function FirstConnection({ pages }: { pages: AppPages }) {
  const { connections, certificates } = page();
  const { app } = pages;
  const theme = useMemo(() => app_theme(app), [app]);
  return (
    <Shell brand={app.name} brand_icon={pages.brand_icon ?? "icon.svg"} theme={without_synced(theme)}>
      <PageHeading title={`Connect to ${app.name}`} subtitle={`This phone shows the ${app.data_name} of ${app.name} on a computer. On that computer, open ${app.name}'s Settings, then Daemon settings, and turn on Let other web UIs reach this daemon: it shows the https address and sets the owner password to enter here.`} />
      <ConnectionSettings client={connections!} certificates={certificates} placeholder={app.server_example} data_name={app.data_name} here="app" />
    </Shell>
  );
}

// A device that syncs asks to trust its server's certificate whenever sync fails over it.
// The desktop window's daemon, read once as the window opens; a window whose own daemon does not answer shows Daemon
// settings by itself, with Start it and Try again.
function DesktopDaemonGate({ pages, children }: { pages: AppPages; children: React.ReactNode }) {
  const { desktop, connections, certificates } = page();
  const [status, set_status] = useState<DaemonStatus | null>(null);
  const [busy, set_busy] = useState(false);
  const read = (): Promise<void> => desktop!.get_daemon_status().then(set_status, () => undefined);
  useEffect(() => void read(), []);
  if (!status || status.kind !== "local" || status.answering) return <>{children}</>;
  const start = (): void => {
    set_busy(true);
    void desktop!.start_own_daemon().then((next) => (set_status(next), next.answering && location.reload()), () => undefined).finally(() => set_busy(false));
  };
  const again = (): void => void desktop!.get_daemon_status().then((next) => (set_status(next), next.answering && location.reload()));
  return (
    <NoDaemon
      title={`${pages.app.name}'s daemon isn't running`}
      text={`This window shows your ${pages.app.data_name} through the daemon on this computer. It may have stopped, or failed to start.`}
      where={status.where}
      error={status.error}
      buttons={<><button type="button" className="accent solid" disabled={busy} onClick={start}>{busy ? "Starting…" : "Start it"}</button><button type="button" disabled={busy} onClick={again}>Try again</button></>}
      {...(connections ? { connections } : {})}
      {...(certificates ? { certificates } : {})}
      data_name={pages.app.data_name}
    />
  );
}

function DeviceApp({ pages }: { pages: AppPages }) {
  const { certificates, connections, device, host } = page();
  const portal = host === "android" && pages.app.phone === "portal" && connections !== undefined;
  const [has_host, set_has_host] = useState<boolean | null>(portal ? null : true);
  useEffect(() => {
    if (portal) void connections!.list_connections().then((view) => set_has_host(view.current !== null), () => set_has_host(true));
  }, [portal, connections]);
  if (has_host === null) return null;
  if (!has_host) return <FirstConnection pages={pages} />;
  const shown = <>
    {device && certificates && <SyncCertificatePrompt device={device} certificates={certificates} subscribe={(listener) => data_watch.subscribe(listener)} />}
    <Pages pages={pages} account={null} />
  </>;
  // A desktop app built before Daemon settings answers no status, so its window opens as before.
  return host === "desktop" && typeof page().desktop?.get_daemon_status === "function" ? <DesktopDaemonGate pages={pages}>{shown}</DesktopDaemonGate> : shown;
}

export function AppView({ pages }: { pages: AppPages }) {
  return page().host === "web" ? <BrowserApp pages={pages} /> : <DeviceApp pages={pages} />;
}

// ── Start ────────────────────────────────────────────────────────────────────

// The phone's code loads only on the phone, so a browser never fetches SQLite.
async function host_api(app: App, pages: AppPages): Promise<PageApi> {
  if (is_desktop(app)) return desktop_api(app);
  if (is_android() && app.phone === "portal") {
    const [{ portal_api }, { App: CapacitorApp }] = await Promise.all([import("./portal.ts"), import("@capacitor/app")]);
    const api = await portal_api(app, { lifecycle: CapacitorApp, ...(pages.phone_notifications ? { notifications: await pages.phone_notifications() } : {}) });
    return { ...api, ...(await phone_outside(app)) };
  }
  // The app's own daemon on the phone, on 127.0.0.1 with its start's token; a refused token reloads to get the new one.
  if (is_android() && app.phone === "daemon") {
    const { connect_phone_daemon } = await import("../../phone_daemon.ts");
    const connection = await connect_phone_daemon({ title: app.name });
    const api = web_api(app, { base_url: connection.base_url, token: connection.handshake.token, on_refused: () => location.reload() });
    return { ...api, host: "android", ...(await phone_outside(app)) };
  }
  const phone_services = pages.phone_services;
  if (is_android()) {
    const { android_api } = await import("./android.ts");
    const api = await android_api(app, phone_services ? { services: await phone_services() } : {});
    return { ...api, ...(await phone_outside(app)) };
  }
  return web_api(app);
}

// Waits on the runtime screen, then on the daemon's failure screen until the daemon answers.
async function start_phone_daemon(app: App, root: HTMLElement): Promise<PhoneDaemonCheck> {
  const [{ start_phone_daemon_answered }, { App: CapacitorApp }] = await Promise.all([import("./phone_runtime_screen.tsx"), import("@capacitor/app")]);
  return start_phone_daemon_answered({ name: app.name, root, foreground: CapacitorApp });
}

// An older version of the app may have kept its data in this page, which the daemon takes over before anything is read.
async function take_page_data(app: App) {
  const [{ take_over_page_data }, { connect_phone_daemon, restart_phone_daemon }] = await Promise.all([import("./page_data_move.ts"), import("../../phone_daemon.ts")]);
  return take_over_page_data(app, { connection: await connect_phone_daemon({ title: app.name }), restart: () => restart_phone_daemon({ title: app.name }) });
}

// A phone reaches the app's outside sites with Android's own HTTP, whether it keeps its own copy or works elsewhere.
async function phone_outside(app: App): Promise<Pick<PageApi, "outside_fetch">> {
  if (!app.outside) return {};
  const { CapacitorHttp } = await import("@capacitor/core");
  return { outside_fetch: phone_outside_fetch(CapacitorHttp as unknown as NativeHttp, app.outside) };
}

// Starts the page on whichever host it runs: the desktop app, the phone app or a browser. A start that fails draws StartFailedScreen, never an empty page.
export async function render_app(pages: AppPages & { app: App }, root: HTMLElement = document.getElementById("app")!): Promise<void> {
  try {
    await start_app(pages, root);
  } catch (error) {
    show_start_failure(root, pages.app.name, error);
  }
}

async function start_app(given: AppPages & { app: App }, root: HTMLElement): Promise<void> {
  const pages = given.plugins || given.app.has_own_plugins ? given : { ...given, plugins: { host: await default_plugin_host(given.app) } };
  // The rows' height this device keeps, set before anything draws.
  apply_density(read_density(pages.app.id));
  // The theme this device shows, set before anything draws, the sign-in and start pages included.
  app_theme(pages.app).apply();
  // Embedded in a host that hands over its colours, such as the Linux sidebar, the page takes them.
  follow_host_theme();
  // An app whose daemon runs on the phone needs the Node runtime before anything else, then starts the daemon.
  const phone_daemon = is_android() && pages.app.phone === "daemon" ? await start_phone_daemon(pages.app, root) : undefined;
  const after_drawing = phone_daemon ? await take_page_data(pages.app) : undefined;
  const api = await host_api(pages.app, pages);
  if (phone_daemon) api.phone_daemon = phone_daemon;
  // A browser takes the look its server pins before anything draws, the sign-in page included.
  if (api.host === "web") {
    // Before the link code, which leaves the address looking like a return from single sign-on.
    restore_return_address();
    // A device signing in from the browser sends the user here with its code, which waits through the sign-in.
    keep_link_code();
    const server_theme = await read_theme_of_server();
    api.server_theme = server_theme;
    apply_theme_colors(server_theme.colors);
    if (server_theme.scheme) pinned_theme_choice(server_theme.scheme).apply();
  }
  if (api.reread_abilities) Object.assign(api, await api.reread_abilities());
  set_page_api(api);
  // The app's plugins start before its pages draw, since pages ask for what they provide; a browser starts them once signed in.
  if (pages.plugins && api.host !== "web") await start_page_plugins(pages.plugins.host, api);
  // A browser reads the synced theme once signed in.
  if (api.host !== "web") await learn_synced_theme(pages.app);
  // A link the desktop app was opened with, or a tray row, opens its page.
  api.on_event?.("open", (route) => {
    if (typeof route === "string" && route.startsWith("#/")) location.hash = route;
  });
  if (is_android()) {
    const [{ start_home_screen }, { App: CapacitorApp }] = await Promise.all([import("./home_screen.ts"), import("@capacitor/app")]);
    await start_home_screen(pages.app, { lifecycle: CapacitorApp });
  }
  draw_app(root, pages.app.name, <AppView pages={pages} />);
  await after_drawing?.(api.put_file);
}
