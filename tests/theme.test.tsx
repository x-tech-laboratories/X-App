// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Shell, ThemeButton, ThemeRow } from "../src/web/react/shell.tsx";
import { apply_theme_colors, device_theme_choice, follow_host_theme, next_theme, pinned_theme_choice, read_server_theme, theme_choice, without_synced, type DeviceTheme, type Theme } from "../src/web/theme.ts";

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

// ============================================================================
// This device's theme
// ============================================================================

const page_theme = (): string => document.documentElement.dataset.theme ?? "system";

const synced_app = { syncs: true };
const single_copy_app = { syncs: false };

describe("this device's theme", () => {
  afterEach(() => delete document.documentElement.dataset.theme);

  const picks: DeviceTheme[] = ["light", "dark", "system", "synced"];
  const synced_themes: Theme[] = ["light", "dark", "system"];

  for (const picked of picks) for (const synced of synced_themes) {
    // The device's own light or dark is the style sheet's part, reached by a page with no data-theme.
    const expected = picked === "synced" ? synced : picked;
    it(`shows ${expected} for the pick ${picked} with the synced theme ${synced}, also when the page is opened again`, () => {
      const choice = device_theme_choice("x-test", synced_app);
      choice.set(picked);

      choice.take_synced(synced);

      expect(page_theme()).toBe(expected);
      expect(choice.get()).toBe(picked);
      delete document.documentElement.dataset.theme;
      const reopened = device_theme_choice("x-test", synced_app);
      reopened.apply();
      expect(reopened.get()).toBe(picked);
      expect(page_theme()).toBe(expected);
    });
  }

  it("starts a new device on the synced theme, which it still has to read", () => {
    const choice = device_theme_choice("x-test", synced_app);
    choice.apply();

    expect(choice.get()).toBe("synced");
    expect(choice.awaits_synced()).toBe(true);
    expect(page_theme()).toBe("system");
    choice.take_synced("system");
    expect(device_theme_choice("x-test", synced_app).awaits_synced()).toBe(false);
  });

  it("offers light, dark and the device's theme, starting on the last, in an app that does not sync", () => {
    const choice = device_theme_choice("x-test", single_copy_app);

    expect(choice.choices).toEqual(["light", "dark", "system"]);
    expect(choice.get()).toBe("system");
    expect(choice.awaits_synced()).toBe(false);
    localStorage.setItem("x-test-theme-choice", "synced");
    expect(device_theme_choice("x-test", single_copy_app).get()).toBe("system");
  });

  it("offers no synced theme before the page reaches any data, and stays on it until another is picked", () => {
    const choice = device_theme_choice("x-test", synced_app);
    const own = without_synced(choice);

    expect(own.get()).toBe("system");
    expect(own.choices).toBeUndefined();
    expect(localStorage.length).toBe(0);
    own.set("dark");
    expect(own.get()).toBe("dark");
    expect(device_theme_choice("x-test", synced_app).get()).toBe("dark");
  });

  it("takes up what another window of the device picked, and nothing once it stopped", () => {
    const choice = device_theme_choice("x-test", synced_app);
    const stop = choice.follow_other_windows();
    const pick_elsewhere = (theme: DeviceTheme): void => {
      localStorage.setItem("x-test-theme-choice", theme);
      window.dispatchEvent(new StorageEvent("storage", { key: "x-test-theme-choice" }));
    };

    pick_elsewhere("dark");
    expect(choice.get()).toBe("dark");
    expect(page_theme()).toBe("dark");
    stop();
    pick_elsewhere("light");
    expect(choice.get()).toBe("dark");
  });

  it("holds the pick and the synced theme until the page closes where nothing can be kept", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } });
    const choice = device_theme_choice("x-test", synced_app);

    choice.take_synced("dark");
    expect(page_theme()).toBe("dark");
    choice.set("light");
    expect(choice.get()).toBe("light");
    expect(page_theme()).toBe("light");
    vi.unstubAllGlobals();
  });

  it("steps through light, dark, the device's and the synced theme with its row in the sidebar", () => {
    const choice = device_theme_choice("x-test", synced_app);
    choice.take_synced("dark");
    render(<ThemeRow choice={choice} />);
    const row = screen.getByRole("button");

    const seen = ["Synced theme", "Light theme", "Dark theme", "Device theme", "Synced theme"].map((name) => {
      expect(row.textContent).toBe(name);
      const shown = page_theme();
      fireEvent.click(row);
      return shown;
    });

    expect(seen).toEqual(["dark", "light", "dark", "system", "dark"]);
    expect(next_theme("system")).toBe("light");
  });
});

// What an older version of the app left on a device: nothing, light or dark, for the synced theme or its own.
describe("a device's theme from an older version", () => {
  afterEach(() => delete document.documentElement.dataset.theme);

  const left: { was_synced: boolean; syncs: boolean; kept: "light" | "dark" | null; picked: DeviceTheme; shown: Theme }[] = [
    { was_synced: true, syncs: true, kept: "dark", picked: "synced", shown: "dark" },
    { was_synced: true, syncs: true, kept: "light", picked: "synced", shown: "light" },
    { was_synced: true, syncs: true, kept: null, picked: "synced", shown: "system" },
    { was_synced: false, syncs: true, kept: "dark", picked: "dark", shown: "dark" },
    { was_synced: false, syncs: true, kept: "light", picked: "light", shown: "light" },
    { was_synced: false, syncs: true, kept: null, picked: "synced", shown: "system" },
    { was_synced: false, syncs: false, kept: "dark", picked: "dark", shown: "dark" },
    { was_synced: false, syncs: false, kept: "light", picked: "light", shown: "light" },
    { was_synced: false, syncs: false, kept: null, picked: "system", shown: "system" },
    { was_synced: true, syncs: false, kept: "dark", picked: "dark", shown: "dark" },
  ];

  for (const { was_synced, syncs, kept, picked, shown } of left) {
    it(`shows ${shown} as before with ${kept ?? "nothing"} kept, in an app that ${was_synced ? "shared one theme" : "kept each device's own"} and ${syncs ? "syncs" : "does not sync"}`, () => {
      if (kept) localStorage.setItem("x-test-theme", kept);

      const choice = device_theme_choice("x-test", { syncs, was_synced });
      choice.apply();

      expect(page_theme()).toBe(shown);
      expect(choice.get()).toBe(picked);
    });
  }

  it("carries it over once, so a later pick stands", () => {
    localStorage.setItem("x-test-theme", "dark");
    device_theme_choice("x-test", synced_app).set("light");

    expect(device_theme_choice("x-test", synced_app).get()).toBe("light");
  });

  it("goes on following the synced theme once the app no longer says synced_theme", () => {
    localStorage.setItem("x-test-theme", "dark");
    device_theme_choice("x-test", { syncs: true, was_synced: true });

    expect(device_theme_choice("x-test", synced_app).get()).toBe("synced");
    expect(device_theme_choice("x-test", synced_app).shown()).toBe("dark");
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
