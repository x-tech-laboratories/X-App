// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { create_plugin_host, type Plugin } from "../src/plugins.ts";
import { plugin_menu_items, PluginSettings, PluginSlot, PluginsPage } from "../src/web/react/plugins.tsx";
import { setting_plugin_storage } from "../src/plugins.ts";

interface Api {
  slots: { sidebar: ComponentType<{ title: string }> };
}

const app = { id: "x-tasks", version: "1.0.0" };

function plugin(id: string, extra: Partial<Plugin<Api>> = {}): Plugin<Api> {
  return { id, name: `Plugin ${id}`, version: "1.0.0", start: () => {}, ...extra };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("PluginSlot", () => {
  it("draws what running plugins put in the slot, and leaves out one that fails to draw", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const on_error = vi.fn();
    const host = create_plugin_host<Api>({ app });
    await host.add(plugin("good", { start: (context) => context.fill_slot("sidebar", ({ title }) => <p>Good for {title}</p>) }));
    await host.add(plugin("bad", { start: (context) => context.fill_slot("sidebar", () => { throw new Error("broken"); }) }));
    await host.start();

    render(<PluginSlot host={host} name="sidebar" props={{ title: "today" }} on_error={on_error} />);
    expect(screen.getByText("Good for today")).toBeTruthy();
    expect(on_error).toHaveBeenCalledWith("bad", expect.any(Error));

    await act(() => host.disable("good"));
    expect(screen.queryByText("Good for today")).toBeNull();
  });

  it("draws the empty slot's stand-in when nothing fills it", async () => {
    const host = create_plugin_host<Api>({ app });
    await host.start();
    render(<PluginSlot host={host} name="sidebar" props={{ title: "x" }} empty={<p>Nothing here</p>} />);
    expect(screen.getByText("Nothing here")).toBeTruthy();
  });
});

describe("PluginSettings", () => {
  it("turns a plugin off and on and edits its settings", async () => {
    const host = create_plugin_host<Api>({ app });
    await host.add(plugin("a", {
      description: "Does things",
      settings: [
        { key: "loud", label: "Loud", type: "switch", default: false },
        { key: "name", label: "Name", type: "text", default: "x" },
      ],
    }));
    await host.start();
    render(<PluginSettings host={host} />);

    expect(screen.getByRole("heading", { name: "Plugins" })).toBeTruthy();
    expect(screen.getByText("Does things")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByLabelText("Turn Plugin a on")); });
    expect(host.list()[0]?.state).toBe("off");
    expect(screen.getByText("Off", { selector: ".badge" })).toBeTruthy();

    await act(async () => { fireEvent.click(screen.getByLabelText("Loud")); });
    const name = screen.getByDisplayValue("x");
    fireEvent.change(name, { target: { value: "y" } });
    await act(async () => { fireEvent.blur(name); });
    expect(host.settings("a")).toEqual({ loud: true, name: "y" });
  });

  it("draws a secret field hidden", async () => {
    const host = create_plugin_host<Api>({ app });
    await host.add(plugin("a", { settings: [{ key: "api_key", label: "Key", type: "text", default: "abc", secret: true }] }));
    await host.start();
    render(<PluginSettings host={host} />);

    expect((screen.getByDisplayValue("abc") as HTMLInputElement).type).toBe("password");
  });

  it("leaves its heading to the settings section around it when given null", async () => {
    const host = create_plugin_host<Api>({ app });
    await host.add(plugin("a", { description: "Does things" }));
    await host.start();
    render(<PluginSettings host={host} heading={null} />);

    expect(screen.queryByRole("heading", { name: "Plugins" })).toBeNull();
    expect(screen.getByText("Does things")).toBeTruthy();
  });

  it("shows why a plugin cannot run", async () => {
    const host = create_plugin_host<Api>({ app });
    await host.add(plugin("needy", { requires: { ghost: "*" } }));
    await host.start();
    render(<PluginSettings host={host} />);

    expect(screen.getByText("Waiting")).toBeTruthy();
    expect(screen.getByText("It needs ghost *, which is not installed.")).toBeTruthy();
  });
});

describe("PluginSettings with nothing installed", () => {
  it("still shows the Plugins section, saying so", async () => {
    const host = create_plugin_host<Api>({ app });
    await host.start();
    render(<PluginSettings host={host} heading="Extensions" />);

    expect(screen.getByRole("heading", { name: "Extensions" })).toBeTruthy();
    expect(screen.getByText("No plugins are installed.")).toBeTruthy();
  });
});

describe("plugin_menu_items", () => {
  it("lists the commands with their keys as the hint", async () => {
    const run = vi.fn();
    const host = create_plugin_host<Api>({ app });
    await host.add(plugin("a", { start: (context) => context.add_command({ id: "go", label: "Go", keys: "ctrl+g", run }) }));
    await host.start();

    const [item] = plugin_menu_items(host);
    expect([item?.label, item?.hint]).toEqual(["Go", "Ctrl+G"]);
    item?.run();
    expect(run).toHaveBeenCalledOnce();
  });
});

describe("one plugin alone", () => {
  it("draws only the named plugin's settings and slot part", async () => {
    const host = create_plugin_host<Api>({ app });
    await host.add(plugin("one", { start: (context) => context.fill_slot("sidebar", () => <p>From one</p>) }));
    await host.add(plugin("two", { start: (context) => context.fill_slot("sidebar", () => <p>From two</p>) }));
    await host.start();

    render(
      <>
        <PluginSettings host={host} plugin_id="two" />
        <PluginSlot host={host} name="sidebar" props={{ title: "x" }} plugin_id="two" />
      </>,
    );
    expect(screen.getByText("Plugin two")).toBeTruthy();
    expect(screen.queryByText("Plugin one")).toBeNull();
    expect(screen.getByText("From two")).toBeTruthy();
    expect(screen.queryByText("From one")).toBeNull();
  });
});

describe("PluginsPage", () => {
  it("lists every plugin grouped by kind with its source, version and state, and opens one in a dialog with its settings", async () => {
    const host = create_plugin_host<Api>({ app, kinds: [{ id: "catalog", label: "Catalogues" }, { id: "importer", label: "Importers" }] });
    await host.add(plugin("tmdb", { name: "TMDB", kind: "catalog", description: "Film details", settings: [{ key: "key", label: "API key", type: "text", default: "", secret: true }] }));
    await host.add(plugin("trakt", { name: "Trakt", kind: "importer", enabled_by_default: false }));
    await host.add(plugin("letterboxd", { name: "Letterboxd", kind: "importer" }), "added");
    await host.start();
    const removed = vi.fn();
    render(<PluginsPage host={host} on_remove={removed} />);

    const rows = [...document.querySelectorAll("tbody tr")].map((row) => row.textContent);
    expect(rows[0]).toContain("Catalogues");
    expect(rows.some((row) => row?.includes("Letterboxd") && row.includes("Added"))).toBe(true);
    expect(rows.some((row) => row?.includes("Trakt") && row.includes("Off"))).toBe(true);

    fireEvent.click(screen.getByText("TMDB"));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Catalogues · Built in · 1.0.0 · tmdb");
    expect(screen.getByLabelText("API key")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    fireEvent.click(screen.getByText("Letterboxd"));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await act(async () => {});
    expect(removed).toHaveBeenCalledWith(expect.objectContaining({ source: "added", manifest: expect.objectContaining({ id: "letterboxd" }) }));
  });

  it("draws a plugin's own controls from the panel slot in its dialog, and no other plugin's", async () => {
    const host = create_plugin_host<Api>({ app });
    await host.add(plugin("trakt", { name: "Trakt", start: (context) => context.fill_slot("sidebar", ({ title }) => <button type="button">Sign in to {title}</button>) }));
    await host.add(plugin("tmdb", { name: "TMDB", start: (context) => context.fill_slot("sidebar", () => <button type="button">TMDB part</button>) }));
    await host.start();
    render(<PluginsPage host={host} panel={{ slot: "sidebar", props: { title: "Trakt" } }} />);
    fireEvent.click(screen.getByText("Trakt"));
    expect(screen.getByRole("button", { name: "Sign in to Trakt" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "TMDB part" })).toBeNull();
  });

  it("keeps on/off and settings in a synced setting through setting_plugin_storage", async () => {
    let stored: unknown = { trakt: { enabled: true } };
    const host = create_plugin_host<Api>({ app, storage: setting_plugin_storage(() => stored, (records) => { stored = records; }) });
    await host.add(plugin("trakt", { enabled_by_default: false }));
    await host.start();
    expect(host.list()[0]!.state).toBe("running");
    await host.disable("trakt");
    expect(stored).toEqual({ trakt: { enabled: false } });
  });
});

describe("adding and removing plugins", () => {
  it("Add plugin… takes a web address, shows why adding failed, and closes once it worked", async () => {
    const host = create_plugin_host<Api>({ app });
    await host.start();
    const url = vi.fn().mockRejectedValueOnce(new Error("The zip has no package.json at its top.")).mockResolvedValueOnce(undefined);
    render(<PluginsPage host={host} on_add={{ url }} />);
    fireEvent.click(screen.getByRole("button", { name: "Add plugin…" }));
    fireEvent.change(screen.getByLabelText("Plugin web address"), { target: { value: "https://example.org/p.zip" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toContain("no package.json");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await act(async () => {});
    expect(url).toHaveBeenLastCalledWith("https://example.org/p.zip");
    expect(screen.queryByLabelText("Plugin web address")).toBeNull();
  });

  it("host.remove stops a plugin and takes it out of the list", async () => {
    const stopped = vi.fn();
    const host = create_plugin_host<Api>({ app });
    await host.add(plugin("added", { stop: stopped }), "added");
    await host.start();
    await host.remove("added");
    expect(stopped).toHaveBeenCalled();
    expect(host.list()).toEqual([]);
  });
});
