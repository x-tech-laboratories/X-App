// The base app's Settings: the app's own general sections, each page's own settings, the desktop app's own settings,
// sync on a device, backups of a device or the server, the daemon's settings folded near the end, and About last.

// ── Imports ──────────────────────────────────────────────────────────────────

import type { WidgetPlacement } from "../widgets.ts";
import type { LinkAdd } from "./add_links.tsx";
import type { PluginsPageProps } from "../../web/react/plugins.tsx";
import type { PageDashboard } from "./page_dashboards.tsx";
import { useEffect, useState } from "react";

import type { BackupClient } from "../../backups.ts";
import { BackupSettings } from "../../web/react/backup_settings.tsx";
import { DaemonSettings, OtherDaemonNotice } from "../../web/react/daemon_settings.tsx";
import { LocalMcpSettings } from "../../web/react/local_mcp_settings.tsx";
import { CommitInput, FileButton, Switch } from "../../web/react/controls.tsx";
import type { IconGlyph } from "../../web/react/icons.tsx";
import { PageHeading, SettingRow, SettingsPage, type SettingsCategory, type SettingsSection } from "../../web/react/layout.tsx";
import type { ShellSidePane, SidebarWidth } from "../../web/react/shell.tsx";
import { Loaded } from "../../web/react/states.tsx";
import { PeerListeningSettings, SyncSettings } from "../../web/react/sync_settings.tsx";
import type { DevicePermissionsClient, DevicePermissionsOptions } from "../../web/react/device_permissions.tsx";
import { base_permission_scopes, type PermissionScopes } from "../../permissions.ts";
import type { LocalNotificationsLike } from "../../phone_notices.ts";
import { save_text } from "../../web/files.ts";
import { attempt, attempt_value, toast } from "../../web/react/toasts.tsx";
import type { App, CatalogueFormats } from "../define.ts";
import { TransferRows, use_transfer_formats } from "./catalogue_rows.tsx";
import type { StartPhoneServices } from "./android.ts";
import type { BackupFolder, DataPaths, DesktopSettingSpec, DesktopSettings } from "../protocol.ts";
import type { DeviceTheme, ThemeChoice } from "../../web/theme.ts";
import { DensityRow } from "./density.tsx";
import { ThemeRows } from "./theme_rows.tsx";
import { plugins_section_id, PluginsSection } from "./plugins_section.tsx";
import { AboutRows, about_text } from "./about_section.tsx";
import type { About } from "../about.ts";
import { calls, data_watch, page, use_settings } from "./page.ts";

// ── Pages ────────────────────────────────────────────────────────────────────

export interface PageSettingsProps {
  settings: Record<string, unknown>;
  set_setting: (key: string, value: unknown) => Promise<void>;
}

// One section of the app: a sidebar entry, its view and its settings.
export interface AppPage {
  // The route's first part, such as "plan" for #/plan.
  id: string;
  label: string;
  view: (parts: string[]) => React.ReactNode;
  settings?: (props: PageSettingsProps) => SettingsSection[];
  // Its sidebar row's icon; once any page has one, the sidebar shows every row with its icon.
  icon?: IconGlyph;
  // A hook giving what the row shows beside its label, such as how many things wait; nothing while null or 0.
  use_badge?: () => number | string | null;
  // False for a page reached only by its route, such as one item's page, which lights up `active_as` instead.
  in_sidebar?: boolean;
  active_as?: string;
  // What names one view among the route's parts after its id, so moving between parts that name the same view, such as a
  // board and a list of the same items, keeps its state; every part counts unless set.
  view_key?: (parts: string[]) => string;
  // Its own pages, rows folding open under it in the sidebar, such as "log" for #/workouts/log; the view gets the
  // route's parts after its own id, and the first child is shown when none is named.
  children?: readonly AppSubpage[];
  // A hook giving the page's items as rows folding open under it, such as each paired device for #/devices/<id>; the
  // view gets the item's id as the route's first part, as any other.
  use_items?: () => readonly AppSubpage[] | null;
  // The window's title for the route's parts after its id, such as "Job 12", before " · <app>"; the label as the
  // sidebar names the place unless it gives one.
  title?: (parts: string[]) => string | null;
  // A window where only the page scrolls, for a page that fills it; use_chrome's own word wins.
  contained?: boolean;
  // Dashboards each person arranges on the page's main route, from the data and cards it offers, above or below its own view, or in its place.
  dashboard?: PageDashboard;
}

export interface AppSubpage {
  id: string;
  label: string;
  // Dashboards each person arranges on this page of the page's own, such as #/books/goals, kept apart from the page's
  // as <page>/<subpage>; the page's view draws the subpage, so "inline" suits it best, under the subpage's heading.
  dashboard?: PageDashboard;
}

// What the app shows around its pages, worked out by a hook from the route: content under the sidebar's rows, such as
// a tree of items, tools in the header, and a pane beside the page, such as an assistant.
export interface AppChrome {
  sidebar?: React.ReactNode;
  tools?: React.ReactNode;
  side_pane?: ShellSidePane;
  // A window where only the page scrolls, for app-like pages such as a calendar, and a class for the page's box.
  contained?: boolean;
  main_class?: string;
  // Wraps the page, such as in the app's own context or with dialogs that open over any page.
  around?: (view: React.ReactNode) => React.ReactNode;
  // The page alone, with no sidebar or header, such as a narrow strip embedded in another program.
  bare?: boolean;
  // The sidebar's width held by the app, such as in a setting of its own; otherwise remembered on this device.
  sidebar_width?: SidebarWidth;
}

// What the page side of the base app is given: the app, its pages, and its own sections under General.
export interface AppPages {
  app: Pick<App, "id" | "name" | "data_name" | "server_example" | "bridges"> & Partial<Pick<App, "desktop_settings" | "icon_count" | "sync" | "synced_theme" | "phone" | "desktop" | "link_scheme" | "features" | "history_days" | "permission_scopes" | "widgets">>;
  pages: readonly AppPage[];
  // What draws each widget define_app's widgets names, by its id; X-App draws one that shows an entity and has no view here.
  widget_views?: Readonly<Record<string, (placement: WidgetPlacement) => React.ReactNode>>;
  // What links such as x-tasks://task/add?title=… may add, by the kind they name; the user is asked each time.
  link_adds?: Readonly<Record<string, LinkAdd>>;
  // The app's plugins: given, Settings has a Plugins section, drawn by X-App from the host.
  // oxlint-disable-next-line no-explicit-any -- each app types its host by its own plugin API.
  plugins?: PluginsPageProps<any>;
  general_settings?: (props: PageSettingsProps) => SettingsSection[];
  // Categories of the app's own after General, for settings that belong to no one page, such as an assistant's.
  settings_categories?: (props: PageSettingsProps) => SettingsCategory[];
  // The icon the sidebar and sign-in show, an image URL beside the page; "icon.svg" unless set.
  brand_icon?: string;
  // The page an empty route opens; the first page unless set.
  default_page?: string;
  // A setting naming the page an empty route opens, such as "stream.startup_page", which the user picks; default_page
  // while it names none of the pages.
  default_page_setting?: string;
  // A hook, called on every render with the route's parts, for what the app shows around its pages.
  use_chrome?: (parts: readonly string[]) => AppChrome;
  // The app's own work on the phone, such as reminders handed to Android, loaded only there.
  phone_services?: () => Promise<StartPhoneServices>;
  // Capacitor's local notifications, loaded only on a phone that keeps no data, for the notices its host tells of.
  phone_notifications?: () => Promise<LocalNotificationsLike>;
  // What other devices can do once let connect to this computer's daemon, for the switch's hint.
  remote_access_reach?: string;
  // Offers "Include keys and tokens" on exporting the settings, for an app whose settings hold other services' keys.
  exports_secrets?: boolean;
  // What the History section's hint says is kept, such as "Every change to a task is kept as a version you can restore."
  history_hint?: string;
}

// ── Sections ─────────────────────────────────────────────────────────────────

// The days a history keeps, each item keeping its newest version, set between these.
const history_days_range = { min: 1, max: 3650 };

// Whether any of the app's features keeps versions of its items, so its history has days to keep.
export function keeps_history(app: AppPages["app"]): boolean {
  return (app.features ?? []).some((feature) => (feature.histories ?? []).length > 0);
}

// History's "Delete old history" switch, off keeping every version (0), and the days kept while it is on.
function HistoryRows({ days, default_days, set_setting }: { days: number; default_days: number; set_setting: PageSettingsProps["set_setting"] }) {
  const on_days = default_days > 0 ? default_days : 365;
  const keep = (value: number): number => Math.min(history_days_range.max, Math.max(history_days_range.min, Math.round(value) || history_days_range.min));
  return (
    <>
      <SettingRow label="Delete old history" hint="Deletes versions older than the days below, on every device." as_label>
        <Switch label="Delete old history" checked={days > 0} on_change={(on) => void set_setting("history_days", on ? on_days : 0)} />
      </SettingRow>
      <SettingRow label="Days of history to keep" hint="A deleted item can be restored while its last version is kept." as_label>
        <CommitInput type="number" aria-label="Days of history to keep" min={history_days_range.min} max={history_days_range.max} step="1" className="input-xs" value={days > 0 ? days : on_days} disabled={days === 0} on_commit={(event) => void set_setting("history_days", keep(Number(event.currentTarget.value)))} />
      </SettingRow>
    </>
  );
}

// A phone's backups go in a folder picked once in its storage, where file managers and sync apps reach them.
function FolderBackups({ backups, folder, data_name }: { backups: BackupClient; folder: BackupFolder; data_name: string }) {
  const [name, set_name] = useState<string | null>(null);
  useEffect(() => void folder.name().then(set_name), [folder]);

  const folder_row = (
    <SettingRow label="Backup folder" hint={name ? undefined : "Pick a folder in the phone's storage; backups start once one is picked."}>
      {name && <span>{name}</span>}
      <button type="button" onClick={() => attempt(folder.choose().then(set_name))}>{name ? "Change folder…" : "Choose folder…"}</button>
    </SettingRow>
  );
  // Drawn afresh for a new folder, so its backups are listed.
  return <BackupSettings key={name ?? ""} device={backups} data_name={data_name} on_restored={() => location.reload()} folder_row={folder_row} can_back_up={Boolean(name)} />;
}

// The desktop app's own settings, which belong to this computer and do not sync.
function Desktop({ app_name, own }: { app_name: string; own: Readonly<Record<string, DesktopSettingSpec>> }) {
  const { desktop } = page();
  const [settings, set_settings] = useState<DesktopSettings | null>(null);
  useEffect(() => void desktop?.get_desktop_settings().then(set_settings, () => undefined), [desktop]);
  if (!desktop || !settings) return null;

  const change = (key: keyof DesktopSettings, on: boolean): void => {
    set_settings({ ...settings, [key]: on });
    attempt(desktop.set_desktop_setting(key, on));
  };
  return (
    <>
      <SettingRow label="Show the tray icon" hint={`Keeps ${app_name} in the tray when the window is closed.`} as_label>
        <Switch label="Show the tray icon" checked={settings.show_tray_icon} on_change={(on) => change("show_tray_icon", on)} />
      </SettingRow>
      <SettingRow label="Keep running in the background" hint="Sync and backups carry on with the window closed." as_label>
        <Switch label="Keep running in the background" checked={settings.keep_running_in_background} on_change={(on) => change("keep_running_in_background", on)} />
      </SettingRow>
      <SettingRow label="Start at login" hint={`Starts ${app_name} in the background when you log in.`} as_label>
        <Switch label="Start at login" checked={settings.start_at_login} disabled={!settings.keep_running_in_background} on_change={(on) => change("start_at_login", on)} />
      </SettingRow>
      <SettingRow label="Start in the tray" hint={`At login, also shows ${app_name}'s tray icon, so its window opens at once.`} as_label>
        <Switch label="Start in the tray" checked={settings.start_in_tray === true} disabled={!settings.keep_running_in_background || !settings.start_at_login || !settings.show_tray_icon} on_change={(on) => change("start_in_tray", on)} />
      </SettingRow>
      {Object.entries(own).map(([key, spec]) => (
        <SettingRow key={key} label={spec.label} {...(spec.hint ? { hint: spec.hint } : {})} as_label>
          <Switch label={spec.label} checked={settings[key] ?? spec.default} on_change={(on) => change(key, on)} />
        </SettingRow>
      ))}
      <SettingRow label="Quit completely" hint={`Closes the window and stops ${app_name} in the background too.`}>
        <button type="button" onClick={() => attempt(desktop.quit_completely())}>Quit completely</button>
      </SettingRow>
    </>
  );
}

// Where this computer keeps the data, with a button that shows it in the file manager.
function DataFolder({ desktop }: { desktop: NonNullable<ReturnType<typeof page>["desktop"]> }) {
  const [paths, set_paths] = useState<DataPaths | null>(null);
  useEffect(() => void desktop.get_data_paths().then(set_paths, () => undefined), [desktop]);
  if (!paths) return null;
  return (
    <SettingRow label="Database" hint={<span className="path">{paths.database}</span>}>
      <button type="button" onClick={() => attempt(desktop.show_data_path("database"))}>Show in folder</button>
    </SettingRow>
  );
}

// Which kinds of notice this phone shows, of those the host it works on tells of.
function NoticeSwitches({ app, switches }: { app: AppPages["app"]; switches: NonNullable<ReturnType<typeof page>["notice_switches"]> }) {
  const [values, set_values] = useState<Record<string, boolean> | null>(null);
  useEffect(() => void switches.get().then(set_values, () => undefined), [switches]);
  if (!values) return null;
  const notice_specs = Object.entries(app.desktop_settings ?? {}).filter(([key]) => key.startsWith("notify_"));
  return (
    <>
      {notice_specs.map(([key, spec]) => (
        <SettingRow key={key} label={spec.label} {...(spec.hint ? { hint: spec.hint } : {})} as_label>
          <Switch label={spec.label} checked={values[key] ?? spec.default} on_change={(on) => {
            set_values({ ...values, [key]: on });
            attempt(switches.set(key, on));
          }} />
        </SettingRow>
      ))}
    </>
  );
}

// Every setting but this device's own, as a file to take to another device or install, and read back.
function SettingsFile({ app_id, secrets }: { app_id: string; secrets: boolean }) {
  const settings_calls = calls() as unknown as { export_settings: (include_secrets?: boolean) => Promise<unknown>; import_settings: (file: string) => Promise<{ changed: number }> };
  const [with_secrets, set_with_secrets] = useState(false);
  const export_file = async (): Promise<void> => {
    const file = await attempt_value(() => settings_calls.export_settings(secrets && with_secrets));
    if (file) save_text(`${app_id}-settings-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(file, null, 2));
  };
  const import_file = async (text: string | null): Promise<void> => {
    if (text === null) return;
    const result = await attempt_value(() => settings_calls.import_settings(text));
    if (result) toast(result.changed === 1 ? "1 setting set." : `${result.changed} settings set.`, { tone: "good" });
  };
  return (
    <SettingRow label="Settings file" hint={with_secrets ? "Every setting but this device's own, with your keys and tokens for other services; keep the file private." : "Every setting but this device's own, such as its notifications."}>
      <div className="setting-actions">
        {secrets && <Switch label="Include keys and tokens" show_label checked={with_secrets} on_change={set_with_secrets} />}
        <button type="button" onClick={() => void export_file()}>Export</button>
        <FileButton label="Import…" picker_label="Import settings" accept=".json,application/json" on_text={(text) => void import_file(text)} />
      </div>
    </SettingRow>
  );
}

// What this device allows each other device, through the page's own calls, made once per set of calls so the rows keep it.
const permission_options = new WeakMap<object, DevicePermissionsOptions>();

function permissions_of(scopes: PermissionScopes | undefined): DevicePermissionsOptions {
  const client = calls() as unknown as DevicePermissionsClient;
  let options = permission_options.get(client);
  if (!options) permission_options.set(client, (options = { client, scopes: scopes ?? base_permission_scopes }));
  return options;
}

// The answering build, asked of the daemon or server the page works on.
const read_about = (): Promise<About> => (calls() as unknown as { get_about: () => Promise<About> }).get_about();

// A desktop window on a server's daemon, or a phone that keeps no data, works on the host's data, as a browser does.
function storage_category(pages: AppPages, is_admin: boolean, catalogues: readonly CatalogueFormats[], props: PageSettingsProps, taken: ReadonlySet<string>): SettingsCategory[] {
  const { app } = pages;
  const { backups, backup_folder, certificates, connections, desktop, device, host, local_mcp, notice_switches, peer_listening, remote_access } = page();
  const { data_name, name } = app;
  const on_server = host === "web" || !device;
  const sections: SettingsSection[] = [];
  if (desktop) sections.push({ id: "desktop", heading: "Desktop app", content: <Desktop app_name={name} own={app.desktop_settings ?? {}} /> });
  if (notice_switches) sections.push({ id: "notices", heading: "Notifications", hint: `What this phone tells you of from the ${name} it works on.`, content: <NoticeSwitches app={app} switches={notice_switches} /> });
  if (local_mcp) sections.push({ id: "mcp", heading: "MCP server", hint: `Let AI assistants such as Claude Code reach this computer's ${data_name} without the server.`, content: <LocalMcpSettings device={local_mcp} name={name} /> });
  if (device && (!on_server || is_admin)) {
    sections.push({ id: "sync", heading: "Sync", hint: `Keep your ${data_name} the same on every device you use.`, content: <SyncSettings device={device} subscribe={(listener) => data_watch.subscribe(listener)} data_name={data_name} link_scheme={app.link_scheme ?? app.id} {...(certificates ? { certificates } : {})} extra={peer_listening && <PeerListeningSettings listening={peer_listening} />} permissions={permissions_of(app.permission_scopes)} /> });
  }
  // Beside Sync, as the days kept reach every device; an app that still draws its own History section keeps it.
  if (keeps_history(app) && !taken.has("history") && (!on_server || is_admin)) {
    const days = Math.floor(Number(props.settings.history_days ?? app.history_days ?? 365));
    sections.push({ id: "history", heading: "History", hint: pages.history_hint ?? `Every change to your ${data_name} is kept as a version you can compare and restore.`, content: <HistoryRows days={days} default_days={app.history_days ?? 365} set_setting={props.set_setting} /> });
  }
  if (desktop && !on_server) sections.push({ id: "storage", heading: "Storage", hint: `Where this computer keeps its ${data_name}.`, content: <DataFolder desktop={desktop} /> });
  // A row per format, JSON, CSV and then each plugin's, and the settings file last.
  const transfer_hint = catalogues.length > 0 ? `Take ${name}'s ${data_name} and settings anywhere as files, or bring them back.` : `Take ${name}'s settings to another device, or bring them back.`;
  sections.push({ id: "settings-file", heading: "Import and export", hint: transfer_hint, content: (
    <>
      <TransferRows catalogues={catalogues} />
      <SettingsFile app_id={app.id} secrets={pages.exports_secrets === true} />
    </>
  ) });
  // Left out while the app draws its plugins itself, as a page or a settings section.
  if (pages.plugins && !taken.has(plugins_section_id) && !pages.pages.some((each) => each.id === plugins_section_id)) {
    sections.push({ id: plugins_section_id, heading: "Plugins", hint: `Extend ${name}, such as with more import and export formats; the same on every device you use.`, content: <PluginsSection plugins={pages.plugins} settings={props} /> });
  }
  if (backups && (!on_server || is_admin)) {
    const hint = backup_folder ? `This device's ${data_name}, kept in a folder of the phone's storage.` : on_server ? `The server's ${data_name}, kept in its data folder.` : `This device's ${data_name}, kept beside its database.`;
    // This computer's backups folder opens in the file manager.
    const show_folder = !on_server && desktop && (
      <SettingRow label="Backup folder">
        <button type="button" onClick={() => attempt(desktop.show_data_path("backups"))}>Show folder</button>
      </SettingRow>
    );
    const content = backup_folder ? <FolderBackups backups={backups} folder={backup_folder} data_name={data_name} /> : <BackupSettings device={backups} data_name={data_name} on_restored={() => location.reload()} {...(show_folder ? { folder_row: show_folder } : {})} />;
    sections.push({ id: "backups", heading: "Backups", hint, content });
  }
  // Which daemon this window or app talks to, and which web UIs may reach this one, are settings most people never need:
  // they sit folded at the end, apart from sync between devices.
  if (host === "desktop" || host === "android") {
    const hint = host === "android"
      ? `Which ${name} daemon this app talks to. Most people never need this.`
      : `Which ${name} daemon this window talks to, and which web UIs may reach this one. Most people never need these.`;
    sections.push({ id: "daemon", heading: "Daemon settings", folded: true, hint, content: (
      <DaemonSettings
        host={host}
        app_name={name}
        data_name={data_name}
        has_own={has_own_daemon(pages)}
        {...(typeof desktop?.get_daemon_status === "function" ? { read_status: desktop.get_daemon_status } : {})}
        {...(connections ? { connections } : {})}
        {...(remote_access ? { remote_access } : {})}
        {...(certificates ? { certificates } : {})}
        {...(app.server_example ? { placeholder: app.server_example } : {})}
        {...(pages.remote_access_reach ? { reach: pages.remote_access_reach } : {})}
      />
    ) });
  }
  // Which build answers, last, the same in every app.
  sections.push({ id: "about", heading: about_text.heading, hint: about_text.hint, content: <AboutRows read={read_about} phone_daemon={page().phone_daemon} /> });
  return [{ heading: host === "web" ? "Server" : "This device", sections }];
}

// Whether the app runs a daemon of its own here, which a portal app does not: it keeps no data and works on another's.
export function has_own_daemon(pages: AppPages): boolean {
  const { host, device } = page();
  if (host === "android") return device !== null && device !== undefined;
  return pages.app.desktop !== "portal";
}

// ── Page ─────────────────────────────────────────────────────────────────────

// Categories of the same heading made one, where the first of them stands, its sections first, so an app's own
// "General" joins the base app's instead of showing twice.
export function merge_categories(categories: SettingsCategory[]): SettingsCategory[] {
  const merged = new Map<string, SettingsCategory>();
  for (const category of categories) {
    const key = category.heading.trim().toLowerCase();
    const held = merged.get(key);
    if (held) held.sections = [...held.sections, ...category.sections];
    else merged.set(key, { ...category, sections: [...category.sections] });
  }
  return [...merged.values()];
}

// Opens Settings with one of its sections in view, such as "sync", also when its address is the one already shown.
export function open_settings_section(id: string): void {
  const address = `#/settings/${encodeURIComponent(id)}`;
  if (location.hash === address) window.dispatchEvent(new HashChangeEvent("hashchange"));
  else location.hash = address;
}

// opened_at names the section the address asks for, by its id; one that is not there leaves the page at its top.
export function SettingsView({ pages, opened_at, theme }: { pages: AppPages; opened_at?: { section: string } | undefined; theme?: ThemeChoice<DeviceTheme> | undefined }) {
  const settings = use_settings();
  const catalogues = use_transfer_formats();
  const set_setting = async (key: string, value: unknown): Promise<void> => void (await calls().set_setting!(key as never, value as never));

  return (
    <>
      <PageHeading title="Settings" />
      {page().connections && <OtherDaemonNotice connections={page().connections!} has_own={has_own_daemon(pages)} here={page().host === "android" ? "phone" : "computer"} />}
      <Loaded resource={settings}>
        {(values) => {
          const props = { settings: values, set_setting };
          const general = [
            { id: "appearance", heading: "Appearance", content: <>{theme && !theme.pinned && <ThemeRows theme={theme} {...props} />}<DensityRow app_id={pages.app.id} /></> },
            ...(pages.general_settings?.(props) ?? []),
          ];
          const own = [
            ...(general.length > 0 ? [{ heading: "General", sections: general }] : []),
            ...(pages.settings_categories?.(props) ?? []).filter((category) => category.sections.length > 0),
            ...pages.pages
              .map((each) => ({ heading: each.label, sections: each.settings?.(props) ?? [] }))
              .filter((category) => category.sections.length > 0),
          ];
          const taken = new Set(own.flatMap((category) => category.sections.map((section) => section.id)));
          return <SettingsPage categories={merge_categories([...own, ...storage_category(pages, page().admin !== false, catalogues, props, taken)])} opened_at={opened_at} />;
        }}
      </Loaded>
    </>
  );
}
