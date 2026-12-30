// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PageApi } from "../src/app/protocol.ts";
import { read_density } from "../src/app/web/density.tsx";
import { set_page_api } from "../src/app/web/page.ts";
import { merge_categories, SettingsView, type AppPages } from "../src/app/web/settings_page.tsx";
import type { BackupClient } from "../src/backups.ts";
import { Dialogs } from "../src/web/react/dialog.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";
import { SettingRow } from "../src/web/react/layout.tsx";
import type { SyncDeviceClient } from "../src/sync_protocol.ts";
import { remote_access_defaults, type RemoteAccessStatus } from "../src/remote_access_protocol.ts";
import { device_theme_choice, pinned_theme_choice } from "../src/web/theme.ts";
import { sample_app } from "./app/sample_app.ts";

afterEach(cleanup);

// ============================================================================
// Helpers
// ============================================================================

const pages: AppPages = {
  app: sample_app,
  pages: [
    { id: "notes", label: "Notes", view: () => <p>Every note</p>, settings: () => [{ id: "sorting", heading: "Sorting", content: <SettingRow label="Sort by">Title</SettingRow> }] },
    { id: "trash", label: "Trash", view: () => <p>Thrown away</p> },
  ],
  general_settings: ({ settings, set_setting }) => [
    { id: "money", heading: "Money", content: <button type="button" onClick={() => void set_setting("currency", "JMD")}>Use {String(settings.currency)}</button> },
  ],
};

function fake_calls(saved: Record<string, unknown>): PageApi["calls"] {
  return {
    get_settings: vi.fn(async () => ({ ...saved })),
    set_setting: vi.fn(async (key: string, value: unknown) => void (saved[key] = value)),
  } as unknown as PageApi["calls"];
}

const off = { state: "off", device: "d1", name: "This device", addresses: [], peers: [], last_synced_at: "", pending_changes: 0, error: "" } as const;

function fake_device(): SyncDeviceClient {
  return { get_sync_status: vi.fn(async () => off), create_pairing_code: vi.fn(), pair_device: vi.fn(), remove_device: vi.fn(), sync_now: vi.fn() } as unknown as SyncDeviceClient;
}

// ============================================================================
// Settings
// ============================================================================

describe("app settings", () => {
  it("shows the app's general sections and each page's own, and saves through the page's calls", async () => {
    const calls = fake_calls({ currency: "USD" });
    set_page_api({ host: "web", calls, device: null, backups: null, on_change: () => () => undefined });
    render(<SettingsView pages={pages} />);

    fireEvent.click(await screen.findByRole("button", { name: "Use USD" }));

    await waitFor(() => expect(calls.set_setting).toHaveBeenCalledWith("currency", "JMD"));
    expect(screen.getAllByText("Sorting").length).toBeGreaterThan(0);
    expect(screen.queryByText("Trash")).toBeNull();
    expect(screen.queryByText("Sync")).toBeNull();
  });

  it("offers this device's density under Appearance, applies it at once and keeps it", async () => {
    set_page_api({ host: "web", calls: fake_calls({}), device: null, backups: null, on_change: () => () => undefined });
    render(<SettingsView pages={pages} />);

    fireEvent.click(await screen.findByRole("radio", { name: "Compact" }));

    expect(document.documentElement.getAttribute("data-density")).toBe("compact");
    expect(read_density(pages.app.id)).toBe("compact");
    localStorage.removeItem(`${pages.app.id}-density`);
    expect(read_density(pages.app.id)).toBe("normal");
  });

  it("offers no theme when the server pins one", async () => {
    set_page_api({ host: "web", calls: fake_calls({ theme: "light" }), device: null, backups: null, on_change: () => () => undefined });
    const { rerender } = render(<SettingsView pages={pages} theme={device_theme_choice(pages.app.id, { syncs: true })} />);
    expect(await screen.findByRole("combobox", { name: "Theme on this device" })).toBeTruthy();

    rerender(<SettingsView pages={pages} theme={pinned_theme_choice("dark")} />);

    expect(screen.getByRole("radiogroup", { name: "Density" })).toBeTruthy();
    expect(screen.queryByText("Theme on this device")).toBeNull();
    expect(screen.queryByText("Synced theme")).toBeNull();
  });

  it("offers sync on a device, in the app's words", async () => {
    const device = fake_device();
    set_page_api({ host: "desktop", calls: fake_calls({}), device, backups: null, on_change: () => () => undefined });
    render(<><SettingsView pages={pages} /><Dialogs /></>);

    expect(await screen.findByText("Keep your notes the same on every device you use.")).toBeTruthy();
    await waitFor(() => expect(device.get_sync_status).toHaveBeenCalled());
  });

  it("keeps History beside Sync: the switch off keeps every version, on keeps the app's default days", async () => {
    const saved: Record<string, unknown> = { history_days: 0 };
    const calls = fake_calls(saved);
    set_page_api({ host: "desktop", calls, device: fake_device(), backups: null, on_change: () => () => undefined });
    render(<><SettingsView pages={{ ...pages, app: { ...sample_app, history_days: 180 } }} /><Dialogs /></>);

    const days = await screen.findByRole("spinbutton", { name: "Days of history to keep" });
    expect((days as HTMLInputElement).disabled).toBe(true);
    const headings = screen.getAllByRole("heading", { level: 3 }).map((node) => node.textContent);
    expect(headings.indexOf("History")).toBe(headings.indexOf("Sync") + 1);

    fireEvent.click(screen.getByRole("switch", { name: "Delete old history" }));
    await waitFor(() => expect(calls.set_setting).toHaveBeenCalledWith("history_days", 180));
  });

  it("saves the days kept within one and 3650, in the app's own hint", async () => {
    const calls = fake_calls({ history_days: 30 });
    set_page_api({ host: "desktop", calls, device: fake_device(), backups: null, on_change: () => () => undefined });
    render(<><SettingsView pages={{ ...pages, history_hint: "Every change to a note is kept." }} /><Dialogs /></>);

    const days = await screen.findByRole("spinbutton", { name: "Days of history to keep" });
    expect(screen.getByText("Every change to a note is kept.")).toBeTruthy();
    fireEvent.change(days, { target: { value: "99999" } });
    fireEvent.blur(days);
    await waitFor(() => expect(calls.set_setting).toHaveBeenCalledWith("history_days", 3650));
  });

  it("shows no History for an app that keeps none, or that draws its own", async () => {
    set_page_api({ host: "desktop", calls: fake_calls({}), device: fake_device(), backups: null, on_change: () => () => undefined });
    const no_history = { ...sample_app, features: sample_app.features.map((feature) => ({ ...feature, histories: [] })) };
    const { unmount } = render(<><SettingsView pages={{ ...pages, app: no_history }} /><Dialogs /></>);
    await screen.findByText("Keep your notes the same on every device you use.");
    expect(screen.queryByRole("switch", { name: "Delete old history" })).toBeNull();
    unmount();

    render(<><SettingsView pages={{ ...pages, general_settings: () => [{ id: "history", heading: "History", content: <p>The app's own</p> }] }} /><Dialogs /></>);
    expect(await screen.findByText("The app's own")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Delete old history" })).toBeNull();
  });

  it("shows the server's sync and backups to the owner in a browser", async () => {
    const backups = { list_backups: vi.fn(async () => []), get_backup_schedule: vi.fn(async () => ({ automatic: true, to_keep: 14 })) } as unknown as BackupClient;
    set_page_api({ host: "web", calls: fake_calls({}), device: fake_device(), backups, on_change: () => () => undefined });

    render(<SettingsView pages={pages} />);

    expect(await screen.findByText("Keep your notes the same on every device you use.")).toBeTruthy();
    expect(screen.getByText("The server's notes, kept in its data folder.")).toBeTruthy();
  });

  it("lists the daemons a desktop window can work on, and its own settings", async () => {
    const view = { connections: [{ id: "local", name: "This computer", kind: "local" as const, address: "", user: "" }], current: "local" };
    const connections = { list_connections: vi.fn(async () => view), add_connection: vi.fn(), rename_connection: vi.fn(), remove_connection: vi.fn(), choose_connection: vi.fn() };
    const desktop = {
      get_desktop_settings: vi.fn(async () => ({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true })),
      set_desktop_setting: vi.fn(async () => undefined),
      quit_completely: vi.fn(async () => undefined),
      get_idle_seconds: vi.fn(async () => 0),
      save_text_file: vi.fn(async () => true),
      set_window_theme: vi.fn(async () => undefined),
      get_data_paths: vi.fn(async () => ({ database: "/home/me/.config/x-sample/sample.db", backups: "/home/me/.config/x-sample/backups" })),
      show_data_path: vi.fn(async () => undefined),
      pick_folder: vi.fn(async () => null),
      pick_file: vi.fn(async () => null),
      pick_save_path: vi.fn(async () => null),
      show_in_folder: vi.fn(async () => undefined),
      read_plugin_file: vi.fn(async () => ""),
      put_file: vi.fn(async () => ""),
      get_daemon_status: vi.fn(async () => ({ kind: "local" as const, name: "This computer", where: "/run/user/1000/x-sample.sock", answering: true, error: "" })),
      start_own_daemon: vi.fn(async () => ({ kind: "local" as const, name: "This computer", where: "/run/user/1000/x-sample.sock", answering: true, error: "" })),
    };
    set_page_api({ host: "desktop", calls: fake_calls({}), device: null, backups: null, connections, desktop, on_change: () => () => undefined });
    render(<><SettingsView pages={pages} /><Dialogs /></>);

    // Which daemon the window works on is a daemon setting, folded shut at the end of the category.
    const talks_to = await screen.findByText("X-Sample's daemon on this computer, at /run/user/1000/x-sample.sock. It starts with the app.");
    const folded = screen.getByRole("heading", { name: "Daemon settings" }).closest("details")!;
    expect(folded.open).toBe(false);
    expect(folded.contains(talks_to)).toBe(true);
    expect(folded.textContent).toContain("This window talks to");
    expect(folded.textContent).toContain("Running");
    expect(await screen.findByRole("button", { name: "Use another daemon…" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("switch", { name: "Keep running in the background" }));
    fireEvent.click(screen.getByRole("button", { name: "Quit completely" }));

    await waitFor(() => expect(desktop.set_desktop_setting).toHaveBeenCalledWith("keep_running_in_background", false));
    expect(desktop.quit_completely).toHaveBeenCalledOnce();
    expect(screen.getByText("Starts X-Sample in the background when you log in.")).toBeTruthy();
  });

  it("shows where this computer keeps its data and backups, and opens either in the file manager", async () => {
    const desktop = {
      get_desktop_settings: vi.fn(async () => ({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true })),
      set_desktop_setting: vi.fn(async () => undefined),
      quit_completely: vi.fn(async () => undefined),
      get_idle_seconds: vi.fn(async () => 0),
      save_text_file: vi.fn(async () => true),
      set_window_theme: vi.fn(async () => undefined),
      get_data_paths: vi.fn(async () => ({ database: "/home/me/.config/x-sample/sample.db", backups: "/home/me/.config/x-sample/backups" })),
      show_data_path: vi.fn(async () => undefined),
      pick_folder: vi.fn(async () => null),
      pick_file: vi.fn(async () => null),
      pick_save_path: vi.fn(async () => null),
      show_in_folder: vi.fn(async () => undefined),
      read_plugin_file: vi.fn(async () => ""),
      put_file: vi.fn(async () => ""),
      get_daemon_status: vi.fn(async () => ({ kind: "local" as const, name: "This computer", where: "/run/user/1000/x-sample.sock", answering: true, error: "" })),
      start_own_daemon: vi.fn(async () => ({ kind: "local" as const, name: "This computer", where: "/run/user/1000/x-sample.sock", answering: true, error: "" })),
    };
    const backups = { list_backups: vi.fn(async () => []), get_backup_schedule: vi.fn(async () => ({ automatic: true, to_keep: 14 })) } as unknown as BackupClient;
    set_page_api({ host: "desktop", calls: fake_calls({}), device: fake_device(), backups, desktop, on_change: () => () => undefined });
    render(<><SettingsView pages={pages} /><Dialogs /></>);

    expect(await screen.findByText("/home/me/.config/x-sample/sample.db")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show in folder" }));
    fireEvent.click(await screen.findByRole("button", { name: "Show folder" }));

    await waitFor(() => expect(desktop.show_data_path).toHaveBeenCalledWith("backups"));
    expect(desktop.show_data_path).toHaveBeenCalledWith("database");
  });

  it("shows the app's own categories after General, leaving out an empty one", async () => {
    set_page_api({ host: "web", calls: fake_calls({}), device: null, backups: null, on_change: () => () => undefined });
    const own: AppPages = { ...pages, settings_categories: () => [{ heading: "Assistant", sections: [{ id: "engine", heading: "Engine", content: <p>Which engine answers</p> }] }, { heading: "Empty", sections: [] }] };
    render(<><SettingsView pages={own} /><Dialogs /></>);

    expect(await screen.findByText("Which engine answers")).toBeTruthy();
    expect(screen.getAllByText("Assistant").length).toBeGreaterThan(0);
    expect(screen.queryByText("Empty")).toBeNull();
  });

  it("shows the app's own MCP endpoint where the desktop app serves one", async () => {
    const local_mcp = {
      get_local_mcp_settings: vi.fn(async () => ({ enabled: false, port: 7792, require_token: false })),
      set_local_mcp_settings: vi.fn(async () => undefined),
      get_local_mcp_status: vi.fn(async () => ({ listening: false, port: 7792, error: null })),
    };
    set_page_api({ host: "desktop", calls: fake_calls({}), device: null, backups: null, local_mcp, on_change: () => () => undefined } as never);
    render(<><SettingsView pages={pages} /><Dialogs /></>);

    expect((await screen.findAllByText("MCP server")).length).toBeGreaterThan(0);
    await waitFor(() => expect(local_mcp.get_local_mcp_settings).toHaveBeenCalled());
  });

  it("shows the tray switch and the app's own desktop switches, saving each on this computer", async () => {
    const desktop = {
      get_desktop_settings: vi.fn(async () => ({ show_tray_icon: true, keep_running_in_background: true, start_at_login: true, notify_inbox: true })),
      set_desktop_setting: vi.fn(async () => undefined),
      quit_completely: vi.fn(async () => undefined),
      get_idle_seconds: vi.fn(async () => 0),
      save_text_file: vi.fn(async () => true),
      set_window_theme: vi.fn(async () => undefined),
      get_data_paths: vi.fn(async () => ({ database: "/home/me/.config/x-sample/sample.db", backups: "/home/me/.config/x-sample/backups" })),
      show_data_path: vi.fn(async () => undefined),
      pick_folder: vi.fn(async () => null),
      pick_file: vi.fn(async () => null),
      pick_save_path: vi.fn(async () => null),
      show_in_folder: vi.fn(async () => undefined),
      read_plugin_file: vi.fn(async () => ""),
      put_file: vi.fn(async () => ""),
      get_daemon_status: vi.fn(async () => ({ kind: "local" as const, name: "This computer", where: "/run/user/1000/x-sample.sock", answering: true, error: "" })),
      start_own_daemon: vi.fn(async () => ({ kind: "local" as const, name: "This computer", where: "/run/user/1000/x-sample.sock", answering: true, error: "" })),
    };
    set_page_api({ host: "desktop", calls: fake_calls({}), device: null, backups: null, desktop, on_change: () => () => undefined });
    const own: AppPages = { ...pages, app: { ...pages.app, desktop_settings: { notify_inbox: { default: true, label: "Inbox notifications", hint: "Says when something waits." } } } };
    render(<><SettingsView pages={own} /><Dialogs /></>);

    fireEvent.click(await screen.findByRole("switch", { name: "Show the tray icon" }));
    fireEvent.click(screen.getByRole("switch", { name: "Inbox notifications" }));

    await waitFor(() => expect(desktop.set_desktop_setting).toHaveBeenCalledWith("notify_inbox", false));
    expect(desktop.set_desktop_setting).toHaveBeenCalledWith("show_tray_icon", false);
    expect(screen.getByText("Says when something waits.")).toBeTruthy();
  });

  it("asks a phone for a backup folder before it backs up, and lists backups once one is picked", async () => {
    const backups = {
      list_backups: vi.fn(async () => []),
      create_backup: vi.fn(),
      restore_backup: vi.fn(),
      remove_backup: vi.fn(),
      get_backup_schedule: vi.fn(async () => ({ automatic: true, to_keep: 14 })),
      set_backup_schedule: vi.fn(),
    } as unknown as BackupClient;
    let folder = "";
    const backup_folder = { name: vi.fn(async () => folder), choose: vi.fn(async () => (folder = "Documents")) };
    set_page_api({ host: "android", calls: fake_calls({}), device: fake_device(), backups, backup_folder, on_change: () => () => undefined });
    render(<><SettingsView pages={pages} /><Dialogs /></>);

    fireEvent.click(await screen.findByRole("button", { name: "Choose folder…" }));

    expect(await screen.findByText("Documents")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change folder…" })).toBeTruthy();
    await waitFor(() => expect(backups.list_backups).toHaveBeenCalled());
  });

  // A picker that could take focus sat where a contained page's scrolling pane no longer moved it, so focusing it after a pick scrolled the whole page away.
  it("imports a settings file through an Import button whose picker never takes focus, and keeps every section shown", async () => {
    const saved: Record<string, unknown> = { currency: "USD" };
    const calls = { ...fake_calls(saved), import_settings: vi.fn(async () => ((saved.currency = "JMD"), { changed: 1 })) } as unknown as PageApi["calls"];
    set_page_api({ host: "web", calls, device: null, backups: null, on_change: () => () => undefined });
    render(<><SettingsView pages={pages} /><Toasts /></>);
    const picker = await screen.findByLabelText<HTMLInputElement>("Import settings");
    const open_picker = vi.spyOn(picker, "click").mockImplementation(() => undefined);

    fireEvent.click(screen.getByRole("button", { name: "Import…" }));
    expect(open_picker).toHaveBeenCalled();
    expect(picker.hidden).toBe(true);
    fireEvent.change(picker, { target: { files: [new File(['{"app":"x-sample","kind":"settings"}'], "settings.json", { type: "application/json" })] } });

    expect(await screen.findByText("1 setting set.")).toBeTruthy();
    expect(calls.import_settings).toHaveBeenCalledWith('{"app":"x-sample","kind":"settings"}');
    expect(await screen.findByRole("button", { name: "Use JMD" })).toBeTruthy();
    expect(screen.getAllByText("Import and export").length).toBeGreaterThan(0);
  });
});

// ============================================================================
// Other devices and a phone's notices
// ============================================================================

describe("settings for other devices", () => {
  function fake_remote() {
    let status: RemoteAccessStatus = { settings: remote_access_defaults(7790), has_password: false, listening: "", problem: "" };
    return {
      get_remote_access: vi.fn(async () => status),
      set_remote_access: vi.fn(async (settings: RemoteAccessStatus["settings"]) => (status = { ...status, settings, listening: settings.enabled ? "https://0.0.0.0:7790" : "", fingerprint: settings.enabled ? "3F:9A:C2" : "" })),
      set_remote_password: vi.fn(async () => (status = { ...status, has_password: true })),
    };
  }

  it("let this computer's daemon serve its web UI to other devices over https, with its certificate's fingerprint and the owner password", async () => {
    const remote = fake_remote();
    set_page_api({ host: "desktop", calls: fake_calls({}), device: null, backups: null, remote_access: remote, on_change: () => () => undefined });
    render(<><SettingsView pages={{ ...pages, remote_access_reach: "Other devices can start jobs here." }} /><Dialogs /></>);

    expect((await screen.findAllByText("Let other web UIs reach this daemon")).length).toBeGreaterThan(0);
    expect(await screen.findByText(/Other devices can start jobs here\./)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Daemon settings" }).closest("details")!.contains(screen.getByText(/Other devices can start jobs here\./))).toBe(true);
    expect(screen.queryByText(/plain http/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Owner password/), { target: { value: "a long enough password" } });
    fireEvent.click(screen.getByRole("button", { name: "Set" }));
    await waitFor(() => expect(remote.set_remote_password).toHaveBeenCalledWith("a long enough password"));
    expect(await screen.findByRole("button", { name: "Change" })).toBeTruthy();

    fireEvent.click(screen.getByRole("switch", { name: "Let other web UIs reach this daemon" }));
    expect(await screen.findByText("Listening on https://0.0.0.0:7790")).toBeTruthy();
    expect(screen.getByText("3F:9A:C2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use your own…" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Port"), { target: { value: "7800" } });
    fireEvent.blur(screen.getByLabelText("Port"));
    await waitFor(() => expect(remote.set_remote_access).toHaveBeenLastCalledWith(expect.objectContaining({ port: 7800, enabled: true })));
  });

  it("let a phone that keeps no data choose which notices it shows", async () => {
    const saved: Record<string, boolean> = { notify_done: true };
    const notice_switches = { get: vi.fn(async () => ({ ...saved })), set: vi.fn(async (key: string, on: boolean) => void (saved[key] = on)) };
    set_page_api({ host: "android", calls: fake_calls({}), device: null, backups: null, notice_switches, on_change: () => () => undefined });
    render(<><SettingsView pages={{ ...pages, app: { ...pages.app, desktop_settings: { notify_done: { default: true, label: "Tell when a job is done" }, show_badge: { default: true, label: "Show a badge" } } } }} /><Dialogs /></>);

    fireEvent.click(await screen.findByRole("switch", { name: "Tell when a job is done" }));
    await waitFor(() => expect(notice_switches.set).toHaveBeenCalledWith("notify_done", false));
    expect(screen.queryByRole("switch", { name: "Show a badge" })).toBeNull();
  });
});

describe("merge_categories", () => {
  it("makes categories of the same heading one, where the first stands, keeping every section in order", () => {
    const section = (id: string) => ({ id, heading: id, content: null });
    const merged = merge_categories([
      { heading: "General", sections: [section("appearance")] },
      { heading: "Tasks", sections: [section("adding")] },
      { heading: "general", sections: [section("startup")] },
    ]);
    expect(merged.map((category) => [category.heading, category.sections.map((each) => each.id)])).toEqual([
      ["General", ["appearance", "startup"]],
      ["Tasks", ["adding"]],
    ]);
  });
});
