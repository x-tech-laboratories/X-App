// @vitest-environment jsdom
import "../src/web/react/test_stubs.ts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hidden_secret } from "../src/plugins.ts";
import { shown, type SettingSpec } from "../src/settings.ts";
import { SettingRows } from "../src/web/react/setting_rows.tsx";
import { Toasts } from "../src/web/react/toasts.tsx";

afterEach(cleanup);

const specs: Record<string, SettingSpec> = {
  clear_daily: { default: true, ...shown("Clear My Day each day", { kind: "switch" }, "My Day starts empty every morning.") },
  launch_view: { default: "last", ...shown("Open on launch", { kind: "select", choices: [{ value: "last", label: "Last view used" }, { value: "my_day", label: "My Day" }] }) },
  grid_size: { default: "medium", ...shown("Grid size", { kind: "segmented", choices: [{ value: "small", label: "Small" }, { value: "medium", label: "Medium" }] }) },
  lead: { default: 10, ...shown("Remind me before", { kind: "number", min: 0, max: 60, unit: "minutes" }) },
  user_agent: { default: "", ...shown("User agent", { kind: "text", placeholder: "X-App" }) },
  api_key: { default: "", secret: true, ...shown("API key", { kind: "secret", placeholder: "Paste the key" }) },
  hidden: { default: 1 },
  tone: { default: false, ...shown("Tone", { kind: "switch" }, undefined, { enabled_when: { key: "clear_daily" } }) },
};

function draw(settings: Record<string, unknown>, keys: string[], set_setting = vi.fn(async () => {})) {
  render(
    <>
      <SettingRows specs={specs} keys={keys} settings={settings} set_setting={set_setting} />
      <Toasts />
    </>,
  );
  return set_setting;
}

describe("SettingRows", () => {
  it("draws each key's row in order with its label and hint, and leaves out keys with no show", () => {
    draw({}, ["launch_view", "hidden", "clear_daily"]);
    const labels = [...document.querySelectorAll(".setting-label")].map((label) => label.textContent);
    expect(labels).toEqual(["Open on launch", "Clear My Day each day"]);
    expect(screen.getByText("My Day starts empty every morning.")).toBeTruthy();
  });

  it("shows the default where nothing is stored, and saves a switch's change", async () => {
    const set_setting = draw({}, ["clear_daily"]);
    const box = screen.getByRole("switch", { name: "Clear My Day each day" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("clear_daily", false));
  });

  it("disables a row while the setting it is enabled by is off, its default counting", () => {
    draw({}, ["tone"]);
    expect(screen.getByRole("switch", { name: "Tone" }).matches(":disabled")).toBe(false);
    cleanup();
    draw({ clear_daily: false }, ["tone"]);
    expect(screen.getByRole("switch", { name: "Tone" }).matches(":disabled")).toBe(true);
  });

  it("saves a select's and a segmented control's choice", async () => {
    const set_setting = draw({ launch_view: "last", grid_size: "medium" }, ["launch_view", "grid_size"]);
    fireEvent.change(screen.getByRole("combobox", { name: "Open on launch" }), { target: { value: "my_day" } });
    fireEvent.click(screen.getByRole("radio", { name: "Small" }));
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("launch_view", "my_day"));
    expect(set_setting).toHaveBeenCalledWith("grid_size", "small");
  });

  it("saves text trimmed once the field is left", async () => {
    const set_setting = draw({ user_agent: "" }, ["user_agent"]);
    const field = screen.getByRole("textbox", { name: "User agent" }) as HTMLInputElement;
    field.value = "  X-Tasks  ";
    fireEvent.blur(field);
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("user_agent", "X-Tasks"));
  });

  it("runs a key's on_change at once with the new value, before saving it", () => {
    const order: string[] = [];
    const set_setting = vi.fn(async () => void order.push("saved"));
    render(<SettingRows specs={specs} keys={["clear_daily"]} settings={{ clear_daily: false }} set_setting={set_setting} on_change={{ clear_daily: (value) => order.push(`changed to ${String(value)}`) }} />);
    fireEvent.click(screen.getByRole("switch", { name: "Clear My Day each day" }));
    expect(order).toEqual(["changed to true", "saved"]);
  });

  it("puts an emptied number back to its default", async () => {
    const set_setting = draw({ lead: 25 }, ["lead"]);
    const field = screen.getByRole("textbox", { name: "Remind me before" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("lead", 10));
  });

  it("shows a failed save as a bad toast", async () => {
    draw({ launch_view: "last" }, ["launch_view"], vi.fn(async () => { throw new Error("The server refused it."); }));
    fireEvent.change(screen.getByRole("combobox", { name: "Open on launch" }), { target: { value: "my_day" } });
    expect(await screen.findByText("The server refused it.")).toBeTruthy();
  });

  it("never shows a secret once set, saves a new one and removes it", async () => {
    const set_setting = draw({ api_key: hidden_secret }, ["api_key"]);
    expect(screen.getByText("One is set.", { exact: false })).toBeTruthy();
    const field = screen.getByLabelText("API key") as HTMLInputElement;
    expect(field.value).toBe("");
    expect(field.placeholder).toBe("Enter a new one to replace it");
    fireEvent.change(field, { target: { value: " new-key " } });
    fireEvent.click(screen.getByRole("button", { name: "Save the api key" }));
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("api_key", "new-key"));
    expect(await screen.findByText("Saved the api key.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove the api key" }));
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("api_key", ""));
  });

  it("offers no Remove while no secret is set", () => {
    draw({ api_key: "" }, ["api_key"]);
    expect(screen.getByText("None is set yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove the api key" })).toBeNull();
    expect((screen.getByRole("button", { name: "Save the api key" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
