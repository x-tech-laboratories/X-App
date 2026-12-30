// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppView, render_app } from "../src/app/web/app_page.tsx";
import type { AppPages } from "../src/app/web/settings_page.tsx";
import { data_watch, page, set_page_api } from "../src/app/web/page.ts";
import type { PageApi } from "../src/app/protocol.ts";
import { LoginNeeded } from "../src/web/states.ts";
import { HomeIcon } from "../src/web/react/icons.tsx";
import { define_app } from "../src/app/define.ts";
import { sample_app, sample_app_options, sample_app_with_count, sample_app_with_tables } from "./app/sample_app.ts";

// The page's accounts client takes fetch as its module loads, so it is given one that calls whatever a test stubs later.
vi.hoisted(() => {
  const own = globalThis.fetch;
  const through: typeof fetch = (...given) => (globalThis.fetch === through ? own : globalThis.fetch)(...given);
  globalThis.fetch = through;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

// ============================================================================
// Helpers
// ============================================================================

const pages: AppPages = {
  app: sample_app,
  pages: [
    { id: "notes", label: "Notes", view: (parts) => <p>Every note {parts.join("/")}</p> },
    { id: "trash", label: "Trash", view: () => <p>Thrown away</p> },
  ],
};

const calls = { get_settings: vi.fn(async () => ({})) } as unknown as PageApi["calls"];

function device_page(): void {
  set_page_api({ host: "desktop", calls, device: null, backups: null, on_change: () => () => undefined });
}

// A browser whose server answers who is signed in, or that nobody is.
function browser_page(me: object | null): void {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/me")) return me ? new Response(JSON.stringify(me), { status: 200 }) : new Response("", { status: 401 });
    if (path.endsWith("/auth/info")) return new Response(JSON.stringify({ methods: ["password"] }), { status: 200 });
    return new Response("[]", { status: 200 });
  }));
  set_page_api({ host: "web", calls, device: null, backups: null, on_change: () => () => undefined });
}

const counted_pages: AppPages = { ...pages, app: sample_app_with_count };

// A browser that can put a count on an icon, in an installed page's window or an ordinary tab.
function badge_page(is_installed: boolean) {
  const set_badge = vi.fn(async (_count: number) => undefined);
  const clear_badge = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { setAppBadge: set_badge, clearAppBadge: clear_badge }));
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: is_installed && query.includes("display-mode: standalone"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  return { set_badge, clear_badge };
}

const admin = { via: "session", read_only: false, totp_enabled: false, source: "declared", has_password: true };

// ============================================================================
// Pages
// ============================================================================

describe("app page", () => {
  it("puts the app's count on an installed web page's icon, again after a change, and on no other host", async () => {
    const { set_badge, clear_badge } = badge_page(true);
    let due = 2;
    const get_note_count = vi.fn(async () => due);
    const with_count = { ...calls, get_note_count, add_note: async () => undefined } as unknown as PageApi["calls"];
    set_page_api({ host: "desktop", calls: with_count, device: null, backups: null, on_change: () => () => undefined });
    render(<AppView pages={counted_pages} />);
    await screen.findByText("Every note");
    expect(get_note_count).not.toHaveBeenCalled();
    cleanup();

    browser_page(admin);
    set_page_api({ host: "web", calls: with_count, device: null, backups: null, on_change: () => () => undefined });
    render(<AppView pages={counted_pages} />);
    await waitFor(() => expect(set_badge).toHaveBeenLastCalledWith(2));
    due = 0;
    await act(async () => void (await (page().calls as unknown as { add_note: () => Promise<void> }).add_note()));
    await waitFor(() => expect(clear_badge).toHaveBeenCalled());
  });

  it("asks for no count in an ordinary browser tab", async () => {
    const { set_badge, clear_badge } = badge_page(false);
    const get_note_count = vi.fn(async () => 2);
    browser_page(admin);
    set_page_api({ host: "web", calls: { ...calls, get_note_count } as unknown as PageApi["calls"], device: null, backups: null, on_change: () => () => undefined });
    render(<AppView pages={counted_pages} />);
    await screen.findByText("Every note");
    expect(get_note_count).not.toHaveBeenCalled();
    cleanup();

    browser_page(null);
    render(<AppView pages={counted_pages} />);
    await screen.findByRole("button", { name: "Sign in" });
    expect(set_badge).not.toHaveBeenCalled();
    expect(clear_badge).not.toHaveBeenCalled();
  });

  it("takes an earlier visit's count off an installed page's icon while signed out, only for an app with a count", async () => {
    const { clear_badge } = badge_page(true);
    browser_page(null);
    render(<AppView pages={pages} />);
    await screen.findByRole("button", { name: "Sign in" });
    expect(clear_badge).not.toHaveBeenCalled();
    cleanup();

    render(<AppView pages={counted_pages} />);
    await screen.findByRole("button", { name: "Sign in" });
    await waitFor(() => expect(clear_badge).toHaveBeenCalledOnce());
  });

  it("opens on the first page in the Shell, its sections in the sidebar and its name in the title", async () => {
    device_page();

    render(<AppView pages={pages} />);

    expect(await screen.findByText("Every note")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Trash" }).length).toBeGreaterThan(0);
    await waitFor(() => expect(document.title).toBe("Notes · X-Sample"));
  });

  it("lists the keyboard shortcuts from the sidebar, but not on a phone", async () => {
    device_page();
    const { unmount } = render(<AppView pages={pages} />);
    act(() => (screen.getByRole("button", { name: "Keyboard shortcuts" })).click());
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeTruthy();
    unmount();

    set_page_api({ host: "android", calls, device: null, backups: null, on_change: () => () => undefined });
    render(<AppView pages={pages} />);
    expect(await screen.findByText("Every note")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Keyboard shortcuts" })).toBeNull();
  });

  it("draws a widget by itself, told where and how tall it is", async () => {
    device_page();
    window.location.hash = "#/widget/latest?place=glass&size=fill";
    const app = { ...sample_app, widgets: [{ id: "latest", name: "Latest note", sizes: ["small", "fill"], places: ["sidebar", "glass"] }] } as const;

    render(<AppView pages={{ ...pages, app, widget_views: { latest: ({ place, size }) => <p>{`Latest on ${place}, ${size}`}</p> } }} />);

    expect(await screen.findByText("Latest on glass, fill")).toBeTruthy();
    expect(screen.getByRole("main", { name: "Latest note" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Trash" })).toBeNull();
    window.location.hash = "";
  });

  it("keeps the pages' rows above a sidebar of the app's own, such as a tree", async () => {
    device_page();

    render(<AppView pages={{ ...pages, use_chrome: () => ({ sidebar: <p>Tree of notes</p> }) }} />);

    expect(await screen.findByText("Tree of notes")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Trash" }).length).toBeGreaterThan(0);
  });

  it("goes to a page, passing it the rest of the route, and to Settings", async () => {
    device_page();
    render(<AppView pages={pages} />);

    act(() => void (window.location.hash = "/notes/note-1"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(await screen.findByText("Every note note-1")).toBeTruthy();

    act(() => void (window.location.hash = "/settings"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
  });

  it("shows rows with icons and badges, opens the default page, lights a hidden page's row and draws the app's chrome", async () => {
    device_page();
    const own: AppPages = {
      ...pages,
      default_page: "inbox",
      pages: [
        { id: "notes", label: "Notes", icon: HomeIcon, view: () => <p>Every note</p> },
        { id: "inbox", label: "Inbox", icon: HomeIcon, use_badge: () => 3, view: () => <p>Waiting</p> },
        { id: "note", label: "Note", in_sidebar: false, active_as: "notes", view: (parts) => <p>One note {parts[0]}</p> },
      ],
      use_chrome: (parts) => ({ sidebar: <p>Tree at {parts.join("/") || "home"}</p>, tools: <button type="button">Assistant</button>, side_pane: { title: "Assistant", open: true, on_open_change: () => undefined, content: <p>Pane</p> } }),
    };
    render(<AppView pages={own} />);

    expect(await screen.findByText("Waiting")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Inbox · 3/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Note$/ })).toBeNull();
    expect(screen.getByText("Tree at home")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Assistant" })).toBeTruthy();
    expect(screen.getByText("Pane")).toBeTruthy();

    act(() => void (window.location.hash = "#/note/n1"));
    expect(await screen.findByText("One note n1")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("link", { name: /Notes/ }).getAttribute("aria-current")).toBe("page"));
  });

  it("opens on the page a setting names, and on the default when it names none", async () => {
    const chosen = { get_settings: vi.fn(async () => ({ "notes.start": "trash" })) } as unknown as PageApi["calls"];
    set_page_api({ host: "desktop", calls: chosen, device: null, backups: null, on_change: () => () => undefined });
    render(<AppView pages={{ ...pages, default_page_setting: "notes.start" }} />);

    expect(await screen.findByText("Thrown away")).toBeTruthy();
    cleanup();

    device_page();
    render(<AppView pages={{ ...pages, default_page_setting: "notes.start" }} />);

    expect(await screen.findByText("Every note")).toBeTruthy();
  });

  it("wraps the page as the app asks, in a window where only the page scrolls", async () => {
    device_page();
    const own: AppPages = { ...pages, use_chrome: () => ({ contained: true, main_class: "tasks-main", around: (view) => <section aria-label="Around">{view}<p>Dialog over the page</p></section> }) };
    render(<AppView pages={own} />);

    expect(await screen.findByText("Dialog over the page")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Around" }).closest(".tasks-main")).toBeTruthy();
    expect(document.body.classList.contains("contained")).toBe(true);
  });

  it("shows the page alone, with no sidebar or header, when the app asks", async () => {
    device_page();
    const own: AppPages = { ...pages, use_chrome: () => ({ bare: true, around: () => <p>Only the strip</p> }) };
    render(<AppView pages={own} />);

    expect(await screen.findByText("Only the strip")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Settings/ })).toBeNull();
  });

  it("folds a page's own pages under its row, showing the one the route names, or its first", async () => {
    device_page();
    const own: AppPages = {
      ...pages,
      pages: [
        { id: "diet", label: "Diet", view: (parts) => <p>Diet {parts[0] ?? "first"}</p>, children: [{ id: "diary", label: "Diary" }, { id: "foods", label: "Foods" }] },
        { id: "goals", label: "Goals", view: () => <p>Goals</p>, children: [{ id: "only", label: "Only" }] },
      ],
    };
    render(<AppView pages={own} />);

    expect(await screen.findByText("Diet first")).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Diary · Diet · X-Sample"));
    expect(screen.getAllByRole("treeitem", { name: /Foods/ }).length).toBeGreaterThan(0);

    act(() => void (window.location.hash = "/diet/foods"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(await screen.findByText("Diet foods")).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Foods · Diet · X-Sample"));

    act(() => void (window.location.hash = "/goals"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => expect(document.title).toBe("Goals · X-Sample"));
    expect(screen.queryByRole("treeitem", { name: /Only/ })).toBeNull();
  });

  it("folds a page's items under its row, each opening the page on its id", async () => {
    device_page();
    const own: AppPages = {
      ...pages,
      pages: [
        { id: "devices", label: "Devices", view: (parts) => <p>{parts[0] ? `Device ${parts[0]}` : "Every device"}</p>, use_items: () => [{ id: "phone", label: "Pixel" }, { id: "tablet", label: "Tab" }] },
        { id: "computer", label: "This computer", view: () => <p>Readings</p>, use_items: () => null },
      ],
    };
    render(<AppView pages={own} />);

    expect(await screen.findByText("Every device")).toBeTruthy();
    expect(screen.getAllByRole("treeitem", { name: /Pixel/ }).length).toBeGreaterThan(0);

    act(() => void (window.location.hash = "/devices/phone"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(await screen.findByText("Device phone")).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Pixel · Devices · X-Sample"));
    window.location.hash = "";
  });

  it("titles the window as a page names the place its route opens", async () => {
    device_page();
    const own: AppPages = { ...pages, pages: [{ id: "jobs", label: "Jobs", view: (parts) => <p>Job {parts[0]}</p>, title: (parts) => (parts[0] ? `Job ${parts[0]}` : null) }] };
    render(<AppView pages={own} />);

    act(() => void (window.location.hash = "/jobs/12"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(await screen.findByText("Job 12")).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Job 12 · X-Sample"));
    act(() => void (window.location.hash = "/jobs"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => expect(document.title).toBe("Jobs · X-Sample"));
    window.location.hash = "";
  });

  it("exports the settings as a file and imports one back", async () => {
    const exported = { app: "x-sample", kind: "settings", version: 1, settings: { theme: "dark" } };
    const import_settings = vi.fn(async () => ({ changed: 2, unchanged: 0 }));
    const own_calls = { ...calls, export_settings: vi.fn(async () => exported), import_settings } as unknown as PageApi["calls"];
    set_page_api({ host: "desktop", calls: own_calls, device: null, backups: null, on_change: () => () => undefined });
    const saved: Blob[] = [];
    vi.stubGlobal("URL", Object.assign(Object.create(URL) as typeof URL, { createObjectURL: (blob: Blob) => (saved.push(blob), "blob:settings"), revokeObjectURL: () => undefined }));
    render(<AppView pages={pages} />);
    act(() => void (window.location.hash = "/settings"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    const export_button = await screen.findByRole("button", { name: "Export" });
    act(() => export_button.click());
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(JSON.parse(await saved[0]!.text())).toEqual(exported);

    const picker = screen.getByLabelText("Import settings") as HTMLInputElement;
    const file = new File([JSON.stringify(exported)], "settings.json", { type: "application/json" });
    Object.defineProperty(picker, "files", { value: [file], configurable: true });
    act(() => void picker.dispatchEvent(new Event("change", { bubbles: true })));
    await waitFor(() => expect(import_settings).toHaveBeenCalledWith(JSON.stringify(exported)));
    expect(await screen.findByText("2 settings set.")).toBeTruthy();
    vi.unstubAllGlobals();
    window.location.hash = "";
  });

  it("offers the keys and tokens in an export only for an app whose settings hold them", async () => {
    const export_settings = vi.fn(async () => ({ app: "x-sample", kind: "settings", version: 1, settings: {} }));
    const own_calls = { ...calls, export_settings } as unknown as PageApi["calls"];
    set_page_api({ host: "desktop", calls: own_calls, device: null, backups: null, on_change: () => () => undefined });
    vi.stubGlobal("URL", Object.assign(Object.create(URL) as typeof URL, { createObjectURL: () => "blob:settings", revokeObjectURL: () => undefined }));
    const view = render(<AppView pages={{ ...pages, exports_secrets: true }} />);
    act(() => void (window.location.hash = "/settings"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    const secrets = await screen.findByRole("switch", { name: "Include keys and tokens" });
    act(() => secrets.click());
    act(() => screen.getByRole("button", { name: "Export" }).click());
    await waitFor(() => expect(export_settings).toHaveBeenCalledWith(true));
    view.unmount();

    render(<AppView pages={pages} />);
    await screen.findByRole("button", { name: "Export" });
    expect(screen.queryByRole("switch", { name: "Include keys and tokens" })).toBeNull();
    vi.unstubAllGlobals();
    window.location.hash = "";
  });

  it("asks a browser to sign in to the server first", async () => {
    browser_page(null);

    render(<AppView pages={pages} />);

    expect(await screen.findByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.queryByText("Every note")?.outerHTML ?? null).toBeNull();
  });

  it("shows a signed-in browser its pages and its account", async () => {
    browser_page(admin);
    render(<AppView pages={pages} />);
    expect(await screen.findByText("Every note")).toBeTruthy();

    act(() => void (window.location.hash = "/account"));
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    expect((await screen.findAllByRole("heading", { name: "Your account" })).length).toBeGreaterThan(0);
  });

  it("shows no Users in Settings, as an install has one owner", async () => {
    browser_page(admin);
    window.location.hash = "/settings";
    render(<AppView pages={pages} />);
    expect(await screen.findByRole("heading", { name: "Settings" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Users" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add user" })).toBeNull();
    window.location.hash = "";
  });

  it("starts on the desktop host when the preload put its calls on the window", async () => {
    const exposed = window as unknown as Record<string, unknown>;
    const { bridges } = sample_app;
    exposed[bridges.calls.api_name] = calls;
    exposed[bridges.connections.api_name] = { list_connections: async () => ({ connections: [], current: "local" }) };
    const listeners = new Map<string, (payload: unknown) => void>();
    exposed[bridges.events.api_name] = { on: (name: string, listener: (payload: unknown) => void) => (listeners.set(name, listener), () => undefined) };
    const root = document.createElement("div");
    document.body.append(root);

    await act(() => render_app({ ...pages, app: sample_app }, root));
    listeners.get("app_event")?.({ event: "open", data: "#/settings" });

    expect(await screen.findByText("Every note")).toBeTruthy();
    expect(location.hash).toBe("#/settings");
    for (const name of [bridges.calls.api_name, bridges.connections.api_name, bridges.events.api_name]) delete exposed[name];
  });

  it("takes the look a browser's server pins before drawing, and offers no theme switch then", async () => {
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      if (path.endsWith("api/theme")) return new Response(JSON.stringify({ scheme: "dark", colors: { accent: "#7c3aed" } }), { status: 200 });
      if (path.endsWith("/me")) return new Response(JSON.stringify(admin), { status: 200 });
      if (path.endsWith("get_host_abilities")) return new Response(JSON.stringify({ admin: true, tables: [] }), { status: 200 });
      return new Response("[]", { status: 200 });
    }));
    // The page follows the server's changes; nothing changes here.
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} onerror = null; onmessage = null; });
    const root = document.createElement("div");
    document.body.append(root);

    localStorage.setItem("x-sample-theme-choice", "light");

    // An app whose server is the only copy, so the browser shows no sync button either.
    await act(() => render_app({ ...pages, app: define_app({ ...sample_app_options, sync: false }) as unknown as typeof sample_app }, root));

    const page_root = within(root);
    expect(await page_root.findByText("Every note")).toBeTruthy();
    expect(page_root.queryByText(/Sync not set up|Synced/)).toBeNull();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#7c3aed");
    expect(page_root.queryByTitle("Click to change the theme")).toBeNull();
    localStorage.clear();
    root.remove();
    document.documentElement.removeAttribute("style");
    delete document.documentElement.dataset.theme;
  });
});

// ============================================================================
// Address after signing in
// ============================================================================

describe("the address a browser's page starts at", () => {
  const kept_address = "#/trash?from=sidebar";
  let root: HTMLElement;

  // Starts the signed-out page at an address, in a tab that kept another one for its single sign-on.
  async function start_at(address: string) {
    history.replaceState(null, "", address);
    sessionStorage.setItem("x-app-sign-in-return", JSON.stringify({ address: kept_address, kept_at: Date.now() }));
    vi.stubGlobal("fetch", vi.fn(async (path: string) => new Response("{}", { status: path.endsWith("/me") ? 401 : 200 })));
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} onerror = null; onmessage = null; });
    root = document.createElement("div");
    document.body.append(root);
    await act(() => render_app({ ...pages, app: define_app({ ...sample_app_options, sync: false }) as unknown as typeof sample_app }, root));
    expect(await within(root).findByLabelText("Password")).toBeTruthy();
  }

  afterEach(() => {
    root.remove();
    sessionStorage.clear();
    history.replaceState(null, "", "/");
  });

  it("reads what the server lets the viewer reach again for a second sign-in in the same tab, which opens a refused event stream too", async () => {
    let is_signed_in = true;
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      if (path.endsWith("/login")) is_signed_in = true;
      if (path.endsWith("/me")) return new Response(JSON.stringify(admin), { status: is_signed_in ? 200 : 401 });
      if (path.endsWith("get_host_abilities")) return new Response(JSON.stringify({ admin: true, tables: [] }), { status: 200 });
      return new Response("[]", { status: 200 });
    }));
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
    root = document.createElement("div");
    document.body.append(root);
    await act(() => render_app({ ...pages, app: define_app({ ...sample_app_options, sync: false }) as unknown as typeof sample_app }, root));
    expect(await within(root).findByText("Every note")).toBeTruthy();
    const reads = () => vi.mocked(fetch).mock.calls.filter(([path]) => String(path).endsWith("get_host_abilities")).length;
    const before = reads();

    is_signed_in = false;
    await act(async () => void window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: new LoginNeeded() })));
    fireEvent.change(await within(root).findByLabelText("Password"), { target: { value: "dummy" } });
    await act(async () => void fireEvent.submit(within(root).getByLabelText("Password").closest("form")!));

    expect(await within(root).findByText("Every note")).toBeTruthy();
    expect(reads()).toBe(before + 1);
  });

  it("is the one single sign-on started from", async () => {
    await start_at("/");

    expect(location.hash).toBe(kept_address);
  });

  it("is the first page for a device's link, whatever an earlier single sign-on kept", async () => {
    await start_at("/#/link-device?code=K7QM-4XPD");

    expect(location.hash).toBe("#/");
    expect(sessionStorage.getItem("x-app-link-device")).toBe("K7QM-4XPD");
  });
});

// ============================================================================
// Theme and sidebar width
// ============================================================================

describe("app page theme and sidebar", () => {
  afterEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  const theme_of_page = (): string => document.documentElement.dataset.theme ?? "system";

  // A device whose synced theme another device can change, telling the page as sync does.
  function synced_page(theme: string) {
    const settings = { theme };
    const set_setting = vi.fn(async (key: string, value: string) => void Object.assign(settings, { [key]: value }));
    const set_window_theme = vi.fn(async () => undefined);
    const change_elsewhere = (next: string): void => {
      settings.theme = next;
      data_watch.bump();
    };
    set_page_api({
      host: "desktop", calls: { get_settings: vi.fn(async () => ({ ...settings })), set_setting } as unknown as PageApi["calls"], device: null, backups: null,
      desktop: { set_window_theme, get_desktop_settings: async () => Promise.reject(new Error("none")) } as unknown as PageApi["desktop"], on_change: () => () => undefined,
    });
    return { set_setting, set_window_theme, change_elsewhere };
  }

  it("shows the synced theme on a new device, and takes up a change from another", async () => {
    const { set_window_theme, change_elsewhere } = synced_page("dark");
    const { container } = render(<AppView pages={pages} />);

    await waitFor(() => expect(theme_of_page()).toBe("dark"));
    expect(await within(container).findByRole("button", { name: "Synced theme" })).toBeTruthy();
    expect(set_window_theme).toHaveBeenLastCalledWith("dark");

    act(() => change_elsewhere("light"));
    await waitFor(() => expect(theme_of_page()).toBe("light"));
    expect(set_window_theme).toHaveBeenLastCalledWith("light");
  });

  it("changes only this device with the sidebar's button, which a change elsewhere then leaves alone", async () => {
    const { set_setting, set_window_theme, change_elsewhere } = synced_page("dark");
    const { container } = render(<AppView pages={pages} />);
    await waitFor(() => expect(theme_of_page()).toBe("dark"));

    act(() => within(container).getByRole("button", { name: "Synced theme" }).click());
    expect(theme_of_page()).toBe("light");
    expect(set_window_theme).toHaveBeenLastCalledWith("light");
    act(() => within(container).getByRole("button", { name: "Light theme" }).click());
    expect(theme_of_page()).toBe("dark");

    act(() => change_elsewhere("light"));
    await waitFor(() => expect(localStorage.getItem("x-sample-theme-synced")).toBe("light"));
    expect(theme_of_page()).toBe("dark");
    expect(set_setting).not.toHaveBeenCalled();
    // Its next two picks: the device's own, then the synced one as it is by now.
    act(() => within(container).getByRole("button", { name: "Dark theme" }).click());
    expect(theme_of_page()).toBe("system");
    act(() => within(container).getByRole("button", { name: "Device theme" }).click());
    expect(theme_of_page()).toBe("light");
  });

  it("draws the first page of a new device in the synced theme, read before it draws", async () => {
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      if (path.endsWith("/me")) return new Response(JSON.stringify(admin), { status: 200 });
      if (path.endsWith("get_host_abilities")) return new Response(JSON.stringify({ admin: true, tables: [] }), { status: 200 });
      if (path.endsWith("get_sync_status")) return new Response(JSON.stringify({ state: "off", device: "d1", name: "Server", addresses: [], peers: [], last_synced_at: "", pending_changes: 0, error: "" }), { status: 200 });
      if (path.endsWith("get_settings")) return new Response(JSON.stringify({ theme: "dark" }), { status: 200 });
      return new Response("[]", { status: 200 });
    }));
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} onerror = null; onmessage = null; });
    const drawn_in: string[] = [];
    const View = () => {
      drawn_in.push(theme_of_page());
      return <p>Every note</p>;
    };
    const root = document.createElement("div");
    document.body.append(root);

    await act(() => render_app({ ...pages, app: sample_app, pages: [{ id: "notes", label: "Notes", view: () => <View /> }] }, root));

    expect(await within(root).findByText("Every note")).toBeTruthy();
    expect(new Set(drawn_in)).toEqual(new Set(["dark"]));
    root.remove();
  });

  it("draws the sign-in page in the theme this device last saw", async () => {
    localStorage.setItem("x-sample-theme-synced", "dark");
    vi.stubGlobal("fetch", vi.fn(async (path: string) => new Response("{}", { status: path.endsWith("/me") ? 401 : 200 })));
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} onerror = null; onmessage = null; });
    const root = document.createElement("div");
    document.body.append(root);

    await act(() => render_app({ ...pages, app: sample_app }, root));

    expect(await within(root).findByLabelText("Password")).toBeTruthy();
    expect(theme_of_page()).toBe("dark");
    root.remove();
  });

  it("goes on following the synced theme on a device of an app that had synced_theme", async () => {
    localStorage.setItem("x-sample-theme", "dark");
    const { change_elsewhere } = synced_page("dark");
    const { container } = render(<AppView pages={{ ...pages, app: { ...sample_app, synced_theme: true } }} />);
    expect(theme_of_page()).toBe("dark");
    expect(await within(container).findByRole("button", { name: "Synced theme" })).toBeTruthy();

    act(() => change_elsewhere("light"));
    await waitFor(() => expect(theme_of_page()).toBe("light"));
  });

  it("offers no synced theme in an app whose server is the only copy", async () => {
    const single_copy = define_app({ ...sample_app_options, sync: false }) as unknown as typeof sample_app;
    synced_page("dark");
    const { container } = render(<AppView pages={{ ...pages, app: single_copy }} />);
    const row = await within(container).findByRole("button", { name: "Device theme" });

    for (const name of ["Light theme", "Dark theme", "Device theme"]) {
      act(() => row.click());
      expect(row.textContent).toBe(name);
    }
    act(() => void (window.location.hash = "#/settings"));
    expect(await within(container).findByRole("radio", { name: "Follow device" })).toBeTruthy();
    expect(within(container).queryByText("Synced theme")).toBeNull();
    expect(within(container).queryByText("Follow synced")).toBeNull();
  });

  it("sets this device's theme and the synced one in Settings", async () => {
    const { set_setting } = synced_page("dark");
    window.location.hash = "#/settings";
    const { container } = render(<AppView pages={pages} />);
    const here = await within(container).findByRole<HTMLSelectElement>("combobox", { name: "Theme on this device" });
    expect([...here.options].map((option) => option.text)).toEqual(["Light", "Dark", "Follow device", "Follow synced"]);
    expect(here.value).toBe("synced");
    const synced = within(container).getByRole("radiogroup", { name: "Synced theme" });
    expect(within(synced).getAllByRole("radio").map((each) => each.textContent)).toEqual(["Light", "Dark", "Follow device"]);
    expect(within(synced).getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(within(synced).getByRole("radio", { name: "Light" }));
    await waitFor(() => expect(theme_of_page()).toBe("light"));
    expect(set_setting).toHaveBeenCalledExactlyOnceWith("theme", "light");

    fireEvent.change(here, { target: { value: "dark" } });
    await waitFor(() => expect(theme_of_page()).toBe("dark"));
    expect(within(container).getByRole("button", { name: "Dark theme" })).toBeTruthy();
    expect(set_setting).toHaveBeenCalledTimes(1);

    // The sidebar's button and the row show the same pick.
    act(() => within(container).getByRole("button", { name: "Dark theme" }).click());
    expect(here.value).toBe("system");
  });

  it("takes a synced value that is no theme as Follow device, on the page and in Settings", async () => {
    const { change_elsewhere } = synced_page("dark");
    window.location.hash = "#/settings";
    const { container } = render(<AppView pages={pages} />);
    await waitFor(() => expect(theme_of_page()).toBe("dark"));

    act(() => change_elsewhere("pink"));

    await waitFor(() => expect(theme_of_page()).toBe("system"));
    const synced = within(container).getByRole("radiogroup", { name: "Synced theme" });
    await waitFor(() => expect(within(synced).getByRole("radio", { name: "Follow device" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("shows a widget in this device's theme", async () => {
    localStorage.setItem("x-sample-theme-choice", "dark");
    synced_page("light");
    window.location.hash = "#/widget/clock?place=sidebar&size=small";
    const widgets = [{ id: "clock", name: "Clock", places: ["sidebar"], sizes: ["small"] }] as unknown as NonNullable<AppPages["app"]["widgets"]>;
    render(<AppView pages={{ ...pages, app: { ...sample_app, widgets }, widget_views: { clock: () => <p>Noon</p> } }} />);

    expect(await screen.findByText("Noon")).toBeTruthy();
    expect(theme_of_page()).toBe("dark");
  });

  it("remembers the sidebar's dragged width on this device", async () => {
    device_page();
    const { container } = render(<AppView pages={pages} />);
    const [handle] = await within(container).findAllByRole("separator", { name: /sidebar/i });
    expect(handle!.getAttribute("aria-valuemax")).toBe("480");
  });

  it("leaves the sidebar's width to the app when it holds it", async () => {
    device_page();
    const on_change = vi.fn();
    const { container } = render(<AppView pages={{ ...pages, use_chrome: () => ({ sidebar_width: { default_width: 300, min: 200, max: 400, width: 320, on_change } }) }} />);
    await waitFor(() => expect(within(container).getAllByRole("separator", { name: /sidebar/i }).map((each) => each.getAttribute("aria-valuenow"))).toEqual(["320"]));
  });
});

// ============================================================================
// A phone that keeps no data
// ============================================================================

describe("app page on a phone that keeps no data", () => {
  const portal_pages: AppPages = { ...pages, app: sample_app_with_tables };
  const connections = (current: string | null) => ({ list_connections: vi.fn(async () => ({ connections: [], current })), add_connection: vi.fn(), rename_connection: vi.fn(), remove_connection: vi.fn(), choose_connection: vi.fn() });

  it("asks for the computer it works on before anything else", async () => {
    set_page_api({ host: "android", calls, device: null, backups: null, connections: connections(null), on_change: () => () => undefined });
    const { container } = render(<AppView pages={portal_pages} />);

    expect(await within(container).findByText("Connect to X-Sample")).toBeTruthy();
    expect(within(container).queryByText("Every note")).toBeNull();
  });

  // The setting is on the computer: a phone that keeps no data has no Daemon settings of its own to turn it on in.
  it("says the setting to turn on is on the computer, not the phone", async () => {
    set_page_api({ host: "android", calls, device: null, backups: null, connections: connections(null), on_change: () => () => undefined });
    const { container } = render(<AppView pages={portal_pages} />);

    expect(await within(container).findByText(/On that computer, open X-Sample's Settings, then Daemon settings/)).toBeTruthy();
  });

  it("opens on its pages once a computer is chosen", async () => {
    set_page_api({ host: "android", calls, device: null, backups: null, connections: connections("home"), on_change: () => () => undefined });
    render(<AppView pages={portal_pages} />);

    expect(await screen.findByText("Every note")).toBeTruthy();
  });
});

describe("app page views", () => {
  it("keep a view's state between route parts its view_key names alike", async () => {
    device_page();
    let mounts = 0;
    function Counted({ parts }: { parts: string[] }) {
      const [mounted] = useState(() => ++mounts);
      return <p>Mounted {mounted} at {parts.join("/") || "start"}</p>;
    }
    const keyed: AppPages = { ...pages, pages: [{ id: "notes", label: "Notes", view: (parts) => <Counted parts={parts} />, view_key: (parts) => (parts[0] === "board" || parts[0] === "list" ? "" : parts.join("/")) }] };
    window.location.hash = "#/notes/board";
    const { container } = render(<AppView pages={keyed} />);
    expect(await within(container).findByText("Mounted 1 at board")).toBeTruthy();

    act(() => void (window.location.hash = "#/notes/list"));
    expect(await within(container).findByText("Mounted 1 at list")).toBeTruthy();
    act(() => void (window.location.hash = "#/notes/n1"));
    expect(await within(container).findByText("Mounted 2 at n1")).toBeTruthy();
  });
});
