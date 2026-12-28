// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sample_app } from "./app/sample_app.ts";
import type * as PhoneDaemonModule from "../src/phone_daemon.ts";
import { render_app, type AppPages } from "../src/app/web/app_page.tsx";
import { daemon_failed_text } from "../src/app/web/phone_runtime_screen.tsx";
import { start_failed_text } from "../src/app/web/start_failed_screen.tsx";

// The phone's plugin with a usable runtime and a daemon that never listens.
vi.mock("../src/phone_daemon.ts", async (original) => {
  const { check_phone_daemon, ...rest } = await original<typeof PhoneDaemonModule>();
  const phone_daemon_plugin = {
    runtime_state: async () => ({ state: "ok", detail: "", version_code: 14, min_version_code: 14, node_version: "v24", declared: true }),
    start: async () => undefined,
    get_state: async () => ({ running: false, start_at_boot: true }),
    get_daemon: async () => Promise.reject(new Error("the daemon is not listening")),
  };
  return { ...rest, check_phone_daemon, phone_daemon_plugin };
});
vi.mock("@capacitor/app", () => ({ App: { addListener: () => undefined } }));

const app = sample_app;
const pages: AppPages = { app, pages: [{ id: "notes", label: "Notes", view: () => <p>Every note</p> }] };
const exposed = window as unknown as Record<string, unknown>;
let root: HTMLElement;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  exposed[app.bridges.calls.api_name] = { get_settings: async () => ({}) };
  exposed[app.bridges.connections.api_name] = { list_connections: async () => ({ connections: [], current: "local" }) };
  exposed[app.bridges.events.api_name] = { on: () => () => undefined };
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  delete exposed[app.bridges.calls.api_name];
  delete exposed[app.bridges.connections.api_name];
  delete exposed[app.bridges.events.api_name];
  delete exposed.Capacitor;
  root.remove();
  vi.restoreAllMocks();
});

describe("a start that fails", () => {
  it("draws the reason and Try again instead of an empty page", async () => {
    const host = { start: () => { throw new Error("the plugins folder is gone"); } };
    await act(() => render_app({ ...pages, app, plugins: { host } as never }, root));
    expect(screen.getByRole("heading").textContent).toBe(start_failed_text.title(app.name));
    expect(screen.getByText("the plugins folder is gone")).toBeTruthy();
    expect(screen.getByRole("button").textContent).toBe(start_failed_text.try_again);
  });

  it("draws them too when drawing the app failed", async () => {
    const view = () => { throw new Error("no such widget"); };
    // Outside act, which would throw the error itself before React hands it on.
    void render_app({ ...pages, app, pages: [{ id: "notes", label: "Notes", view }] }, root);
    expect(await screen.findByText("no such widget")).toBeTruthy();
    expect(screen.getByRole("heading").textContent).toBe(start_failed_text.stopped(app.name));
  });

  it("says on the phone that the app's daemon did not start", async () => {
    delete exposed[app.bridges.calls.api_name];
    exposed.Capacitor = { getPlatform: () => "android" };
    void render_app({ ...pages, app: { ...app, phone: "daemon" } }, root);
    expect(await screen.findByText(daemon_failed_text.title(app.name))).toBeTruthy();
    expect(screen.getByText("the daemon is not listening")).toBeTruthy();
  });
});

describe("the Plugins section of Settings", () => {
  afterEach(() => {
    window.location.hash = "";
  });

  it("is in every app with nothing declared, and is no row of the sidebar", async () => {
    window.location.hash = "#/plugins";
    await act(() => render_app({ ...pages, app }, root));
    expect(await screen.findByText("No plugins yet")).toBeTruthy();
    expect(document.title).toBe(`Settings · ${app.name}`);
    expect(screen.getByRole("link", { name: "Plugins" }).closest(".settings-outline")).toBeTruthy();
  });

  it("is left to an app that has plugins of its own", async () => {
    window.location.hash = "#/settings";
    await act(() => render_app({ ...pages, app: { ...app, has_own_plugins: true } }, root));
    expect(await screen.findByRole("link", { name: "Appearance" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Plugins" })).toBeNull();
  });
});
