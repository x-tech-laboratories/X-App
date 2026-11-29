// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Shell, ThemeButton } from "../src/web/react/shell.tsx";
import { apply_theme_colors, follow_host_theme, pinned_theme_choice, read_server_theme, theme_choice, type Theme } from "../src/web/theme.ts";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

// ============================================================================
// Theme
// ============================================================================

describe("theme choice", () => {
  it("keeps the choice in this browser by default", () => {
    const choice = theme_choice("x-test-theme");

    choice.set("dark");

    expect(localStorage.getItem("x-test-theme")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(choice.get()).toBe("dark");
  });

  it("keeps the choice in the app's own settings when given a storage", () => {
    const settings: { theme?: Theme } = { theme: "light" };
    const choice = theme_choice({ read: () => settings.theme, write: (theme) => { settings.theme = theme; } });
    render(<ThemeButton choice={choice} />);

    fireEvent.click(screen.getByRole("button"));

    expect(settings.theme).toBe("dark");
    expect(localStorage.length).toBe(0);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByRole("button").getAttribute("aria-label")).toBe("Theme: dark, click to change");
  });

  it("follows the system when the storage holds nothing", () => {
    const choice = theme_choice({ read: () => undefined, write: () => {} });

    choice.apply();

    expect(choice.get()).toBe("system");
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});

describe("host theme", () => {
  afterEach(() => document.documentElement.style.removeProperty("--sidebar-bg"));

  it("follows the host's colours when it hands them over", () => {
    document.documentElement.style.setProperty("--sidebar-bg", "#101010");

    expect(follow_host_theme()).toBe(true);
    expect(document.documentElement.classList.contains("follows-host-theme")).toBe(true);
  });

  it("keeps its own colours outside a host", () => {
    expect(follow_host_theme()).toBe(false);
    expect(document.documentElement.classList.contains("follows-host-theme")).toBe(false);
  });
});

// ============================================================================
// Server theme
// ============================================================================

describe("server theme", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("style");
    delete document.documentElement.dataset.theme;
  });

  it("reads a pinned scheme and token colours, leaving out what is neither", () => {
    expect(read_server_theme({ scheme: "dark", colors: { accent: "#7c3aed", "status-danger": "rgb(200, 0, 0)", "Bad Name": "#fff", text: "url(x);}" } })).toEqual({
      scheme: "dark",
      colors: { accent: "#7c3aed", "status-danger": "rgb(200, 0, 0)" },
    });
    expect(read_server_theme({ scheme: "sepia" })).toEqual({ scheme: null, colors: {} });
    expect(read_server_theme(null)).toEqual({ scheme: null, colors: {} });
  });

  it("pins the scheme so a pick does not change it", () => {
    const choice = pinned_theme_choice("dark");

    choice.set("light");

    expect(choice.pinned).toBe(true);
    expect(choice.get()).toBe("dark");
    expect(localStorage.length).toBe(0);
  });

  it("sets the colours on the page's root over both schemes", () => {
    apply_theme_colors({ accent: "#7c3aed" });

    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#7c3aed");
  });

  it("leaves the theme row out of the sidebar when the scheme is pinned", () => {
    render(<Shell brand="X-Test" theme={pinned_theme_choice("dark")} user="ada">Page</Shell>);

    expect(screen.queryByTitle("Click to change the theme")).toBeNull();
  });
});
