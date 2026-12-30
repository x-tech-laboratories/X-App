// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PageApi } from "../src/app/protocol.ts";
import { AppView } from "../src/app/web/app_page.tsx";
import { set_page_api } from "../src/app/web/page.ts";
import type { AppPages } from "../src/app/web/settings_page.tsx";
import { create_plugin_host, type PluginHost } from "../src/plugins.ts";
import type { SyncDeviceClient } from "../src/sync_protocol.ts";
import { sample_app } from "./app/sample_app.ts";

// ============================================================================
// Helpers
// ============================================================================

interface Api {
  slots: { panel: ComponentType<{ settings: Record<string, unknown> }> };
}

const pages: AppPages = { app: sample_app, pages: [{ id: "notes", label: "Notes", view: () => <p>Every note</p> }] };

const off = { state: "off", device: "d1", name: "This device", addresses: [], peers: [], last_synced_at: "", pending_changes: 0, error: "" };
const device = { get_sync_status: async () => off } as unknown as SyncDeviceClient;

// Every section brought into view, by its element's id, in order.
let shown: string[];
// Tells the page its sections changed size, as a browser does while they load.
let resize: () => void;

function use_page(parts: Partial<PageApi> = {}): void {
  const calls = { get_settings: async () => ({ currency: "USD" }), list_transfer_formats: async () => [] } as unknown as PageApi["calls"];
  set_page_api({ host: "desktop", calls, device, backups: null, on_change: () => () => undefined, ...parts });
}

// The address the page is first opened at, which tells of no change.
function open_at(address: string): void {
  history.replaceState(null, "", address);
}

async function go(address: string): Promise<void> {
  await act(async () => {
    window.location.hash = address;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

function outline_link(name: string): HTMLElement {
  return within(screen.getByRole("navigation", { name: "Settings sections" })).getByRole("link", { name });
}

beforeEach(() => {
  shown = [];
  const observers = new Set<() => void>();
  resize = () => observers.forEach((tell) => tell());
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    shown.push(this.id);
  };
  vi.stubGlobal("ResizeObserver", class {
    readonly tell: () => void;
    constructor(tell: () => void) {
      this.tell = tell;
    }
    observe(element: Element): void {
      if (element.className === "settings-layout") observers.add(this.tell);
    }
    unobserve(): void {}
    disconnect(): void {
      observers.delete(this.tell);
    }
  });
  use_page();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  open_at("#");
});

// ============================================================================
// Addresses
// ============================================================================

describe("a settings section's address", () => {
  it("is where the sidebar's sync button goes, once the settings have loaded", async () => {
    let load: (settings: Record<string, unknown>) => void = () => undefined;
    // One promise for every caller, since the page may first ask for the settings after they are loaded here.
    const settings = new Promise((resolve) => { load = resolve; });
    const get_settings = () => settings;
    use_page({ calls: { get_settings } as unknown as PageApi["calls"] });
    render(<AppView pages={pages} />);

    fireEvent.click(await screen.findByRole("button", { name: "Sync not set up" }));
    await waitFor(() => expect(window.location.hash).toBe("#/settings/sync"));
    expect(shown).toEqual([]);

    await act(async () => load({}));
    await screen.findByRole("navigation", { name: "Settings sections" });
    await waitFor(() => expect(shown).toEqual(["settings-sync"]));
    await waitFor(() => expect(outline_link("Sync").getAttribute("aria-current")).toBe("location"));
  });

  it("shows the section again on another click, with Settings open and left as it is", async () => {
    render(<AppView pages={pages} />);
    await go("#/settings");
    const outline = await screen.findByRole("navigation", { name: "Settings sections" });
    expect(shown).toEqual([]);

    const button = await screen.findByRole("button", { name: "Sync not set up" });
    fireEvent.click(button);
    await waitFor(() => expect(shown).toEqual(["settings-sync"]));

    fireEvent.click(button);
    await waitFor(() => expect(shown).toEqual(["settings-sync", "settings-sync"]));
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBe(outline);
  });

  it("keeps the section in view while the page around it loads, until the reader scrolls", async () => {
    open_at("#/settings/sync");
    render(<AppView pages={pages} />);
    await screen.findByRole("navigation", { name: "Settings sections" });
    await waitFor(() => expect(shown).toEqual(["settings-sync"]));

    act(() => resize());
    expect(shown).toEqual(["settings-sync", "settings-sync"]);

    fireEvent.wheel(window);
    act(() => resize());
    expect(shown).toHaveLength(2);
  });

  it("closes the phone menu on the sync button, also when Sync is the section already open", async () => {
    render(<AppView pages={pages} />);
    await go("#/settings");
    const outline = await screen.findByRole("navigation", { name: "Settings sections" });
    const menu_button = screen.getByRole("button", { name: "Open the menu" });
    const sync_button = await screen.findByRole("button", { name: "Sync not set up" });

    for (const _press of ["from the top", "again"]) {
      fireEvent.click(menu_button);
      expect(menu_button.getAttribute("aria-expanded")).toBe("true");
      const jumps = shown.length;
      fireEvent.click(sync_button);
      await waitFor(() => expect(menu_button.getAttribute("aria-expanded")).toBe("false"));
      await waitFor(() => expect(shown.length).toBeGreaterThan(jumps));
    }
    expect(window.location.hash).toBe("#/settings/sync");
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBe(outline);
  });

  it("gives way to the top of the page on the Settings row, which closes the phone menu", async () => {
    open_at("#/settings/sync");
    render(<AppView pages={pages} />);
    const outline = await screen.findByRole("navigation", { name: "Settings sections" });
    const menu_button = screen.getByRole("button", { name: "Open the menu" });
    fireEvent.click(menu_button);
    const scroll_to = vi.spyOn(window, "scrollTo");
    const jumps = shown.length;

    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(scroll_to).toHaveBeenCalledWith(0, 0));

    expect(window.location.hash).toBe("#/settings");
    expect(menu_button.getAttribute("aria-expanded")).toBe("false");
    // Nothing brings Sync back into view.
    act(() => resize());
    expect(shown).toHaveLength(jumps);
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBe(outline);
    scroll_to.mockRestore();
  });

  it("opens a section that is folded", async () => {
    open_at("#/settings/daemon");
    render(<AppView pages={pages} />);
    await screen.findByRole("navigation", { name: "Settings sections" });
    await waitFor(() => expect(document.querySelector<HTMLDetailsElement>("#settings-daemon > details")!.open).toBe(true));
  });

  it("just opens Settings when it names no section there is", async () => {
    open_at("#/settings/nothing");
    render(<AppView pages={pages} />);
    await screen.findByRole("navigation", { name: "Settings sections" });
    expect(shown).toEqual([]);
    expect(outline_link("Appearance").getAttribute("aria-current")).toBe("location");

    await go("#/settings/daemon");
    expect(outline_link("Daemon settings").getAttribute("aria-current")).toBe("location");
    await go("#/settings/nothing");
    expect(outline_link("Appearance").getAttribute("aria-current")).toBe("location");
  });
});

// ============================================================================
// Plugins
// ============================================================================

describe("the Plugins section", () => {
  async function plugin_host(): Promise<PluginHost<Api>> {
    const host = create_plugin_host<Api>({ app: { id: sample_app.id, version: "1.0.0" }, kinds: [{ id: "importer", label: "Importers" }] });
    await host.add({ id: "trakt", name: "Trakt", version: "1.0.0", kind: "importer", start: (context) => context.fill_slot("panel", ({ settings }) => <p>Pays in {String(settings.currency)}</p>) }, "added");
    await host.start();
    return host;
  }

  it("holds an app's own host, its table, each plugin's dialog, Add plugin… and Remove, at the address #/plugins too", async () => {
    const remove_added_plugin = vi.fn(() => new Promise(() => undefined));
    const installs = { add_plugin_file: vi.fn(), add_plugin_from_url: vi.fn(), remove_added_plugin };
    use_page({ tables: { plugin_installs: installs } as unknown as NonNullable<PageApi["tables"]> });
    open_at("#/plugins");
    render(<AppView pages={{ ...pages, plugins: { host: await plugin_host(), panel: { slot: "panel" } } }} />);

    fireEvent.click(await screen.findByText("Trakt", { selector: "strong" }));
    expect(shown).toEqual(["settings-plugins"]);
    const section = document.getElementById("settings-plugins")!;
    expect(within(section).getByRole("searchbox", { name: "Search plugins" })).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Group: Kind" })).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Add plugin…" })).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Plugins" })).toEqual([outline_link("Plugins")]);

    const dialog = screen.getByRole("dialog", { name: "Trakt" });
    expect(within(dialog).getByText("Pays in USD")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(remove_added_plugin).toHaveBeenCalledWith("trakt");
    // The page loads again at the section.
    expect(window.location.hash).toBe("#/settings/plugins");
  });

  it("adds a plugin from its file or web address through the host's table, then loads the page again at the section", async () => {
    // jsdom loads no page: it reports a reload as navigation it does not implement.
    const reports: string[] = [];
    const report = (error: Error): void => void reports.push(error.message);
    const { virtualConsole } = (globalThis as unknown as { jsdom: { virtualConsole: { on: (name: string, listener: typeof report) => void; off: (name: string, listener: typeof report) => void } } }).jsdom;
    virtualConsole.on("jsdomError", report);
    const reloads = (): number => reports.filter((message) => message.includes("navigation")).length;
    const installs = { add_plugin_file: vi.fn(async () => undefined), add_plugin_from_url: vi.fn(async () => undefined), remove_added_plugin: vi.fn() };
    use_page({ tables: { plugin_installs: installs } as unknown as NonNullable<PageApi["tables"]> });
    open_at("#/settings");
    render(<AppView pages={{ ...pages, plugins: { host: await plugin_host() } }} />);

    fireEvent.click(await screen.findByRole("button", { name: "Add plugin…" }));
    const zip = Object.assign(new File(["zip"], "shelf.zip"), { arrayBuffer: async () => new TextEncoder().encode("zip").buffer });
    fireEvent.change(screen.getByLabelText("Plugin file"), { target: { files: [zip] } });
    await waitFor(() => expect(reloads()).toBe(1));
    expect(installs.add_plugin_file).toHaveBeenCalledWith("shelf.zip", btoa("zip"));
    expect(window.location.hash).toBe("#/settings/plugins");

    open_at("#/settings");
    fireEvent.click(screen.getByRole("button", { name: "Add plugin…" }));
    fireEvent.change(screen.getByLabelText("Plugin web address"), { target: { value: "https://example.org/shelf.zip" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(reloads()).toBe(2));
    expect(installs.add_plugin_from_url).toHaveBeenCalledWith("https://example.org/shelf.zip");
    expect(window.location.hash).toBe("#/settings/plugins");
    virtualConsole.off("jsdomError", report);
  });

  it("is left to an app that draws its plugins on a page or in a section of its own", async () => {
    const plugins = { host: await plugin_host() };
    open_at("#/plugins");
    render(<AppView pages={{ ...pages, plugins, pages: [...pages.pages, { id: "plugins", label: "Plugins", view: () => <p>The app's plugins</p> }] }} />);
    expect(await screen.findByText("The app's plugins")).toBeTruthy();
    await go("#/settings");
    await screen.findByRole("navigation", { name: "Settings sections" });
    expect(document.getElementById("settings-plugins")).toBeNull();
    cleanup();

    open_at("#/plugins");
    const own_section = { heading: "Plugins", sections: [{ id: "plugins", heading: "Plugins", content: <p>The app's rows</p> }] };
    render(<AppView pages={{ ...pages, plugins, settings_categories: () => [own_section] }} />);
    expect(await screen.findByText("The app's rows")).toBeTruthy();
    await waitFor(() => expect(shown).toEqual(["settings-plugins"]));
    expect(document.querySelectorAll("#settings-plugins")).toHaveLength(1);
  });
});
