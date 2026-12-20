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
  launch_view: { default: "last", ...shown("Open on launch", { kind: "select", choices: [{ value: "last", label: "Last view used" }, { value: "my_day", label: "My Day" }, { value: "upcoming", label: "Upcoming" }, { value: "all", label: "All tasks" }] }) },
  slot: { default: 30, ...shown("Time slots", { kind: "select", choices: [{ value: 15, label: "15 minutes" }, { value: 30, label: "30 minutes" }] }) },
  sort: { default: "name", ...shown("Sort by", { kind: "segmented", choices: [{ value: "name", label: "Name" }, { value: "date", label: "Date" }, { value: "size", label: "Size" }, { value: "kind", label: "Kind" }] }) },
  engine: { default: "a", ...shown("Engine", { kind: "select", searchable: true, choices: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }) },
  idle: { default: 5, ...shown("Ask about time away", { kind: "number", min: 0, max: 120, zero_word: "Never" }, "Minutes without input before asking.") },
  grid_size: { default: "medium", ...shown("Grid size", { kind: "segmented", choices: [{ value: "small", label: "Small" }, { value: "medium", label: "Medium" }] }) },
  lead: { default: 10, ...shown("Remind me before", { kind: "number", min: 0, max: 60, unit: "minutes" }) },
  user_agent: { default: "", ...shown("User agent", { kind: "text", placeholder: "X-App" }) },
  api_key: { default: "", secret: true, ...shown("API key", { kind: "secret", placeholder: "Paste the key" }) },
  hidden: { default: 1 },
  broker: { default: "", ...shown("Broker", { kind: "text", autocomplete: "off" }) },
  remind_at: { default: "08:00", ...shown("Remind at", { kind: "time" }) },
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
    const box = screen.getByRole("switch", { name: "Clear My Day each day" });
    expect(box.getAttribute("aria-checked")).toBe("true");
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

  it("draws two or three choices as a segmented button and four or more as a select, whichever kind is declared", async () => {
    const set_setting = draw({}, ["slot", "sort", "engine"]);
    expect(screen.getByRole("radiogroup", { name: "Time slots" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Sort by" })).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Engine" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "15 minutes" }));
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("slot", 15));
  });

  it("puts a description's whole text in its title, for when the sheet cuts it after two lines", () => {
    draw({}, ["clear_daily"]);
    expect(screen.getByText("My Day starts empty every morning.").getAttribute("title")).toBe("My Day starts empty every morning.");
  });

  it("shows a number's zero word at 0", () => {
    draw({ idle: 0 }, ["idle"]);
    expect((screen.getByRole("textbox", { name: "Ask about time away" }) as HTMLInputElement).value).toBe("Never");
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
    fireEvent.blur(field);
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("api_key", "new-key"));
    expect(await screen.findByText("Saved the api key.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove the api key" }));
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("api_key", ""));
  });

  it("offers no Remove while no secret is set", () => {
    draw({ api_key: "" }, ["api_key"]);
    expect(screen.getByText("None is set yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove the api key" })).toBeNull();
  });

  it("keeps what is set when the secret field is left empty", () => {
    const set_setting = draw({ api_key: hidden_secret }, ["api_key"]);
    fireEvent.blur(screen.getByLabelText("API key"));
    expect(set_setting).not.toHaveBeenCalled();
  });

  it("turns autofill off on a text field that asks", () => {
    draw({}, ["broker"]);
    expect(screen.getByLabelText("Broker").getAttribute("autocomplete")).toBe("off");
  });

  it("saves a time once left, and an emptied one goes back to the default", async () => {
    const set_setting = draw({ remind_at: "07:30" }, ["remind_at"]);
    const field = screen.getByLabelText("Remind at") as HTMLInputElement;
    expect(field.value).toBe("07:30");
    fireEvent.change(field, { target: { value: "06:15" } });
    fireEvent.blur(field);
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("remind_at", "06:15"));
    cleanup();
    const again = draw({ remind_at: "07:30" }, ["remind_at"]);
    const emptied = screen.getByLabelText("Remind at") as HTMLInputElement;
    fireEvent.change(emptied, { target: { value: "" } });
    fireEvent.blur(emptied);
    await waitFor(() => expect(again).toHaveBeenCalledWith("remind_at", "08:00"));
  });

  it("keeps a stored choice the list does not know, shown as it is", () => {
    draw({ launch_view: "inbox" }, ["launch_view"]);
    expect(screen.getByRole("option", { name: "inbox" })).toBeTruthy();
  });

  it("takes a derived default, unit and conversion, saving in the stored unit", async () => {
    const set_setting = vi.fn(async () => {});
    render(
      <SettingRows
        specs={specs}
        keys={["lead", "grid_size"]}
        settings={{ lead: 10 }}
        set_setting={set_setting}
        derive={{ lead: () => ({ unit: "hours", to_shown: (minutes) => minutes / 60, to_stored: (hours) => hours * 60 }), grid_size: () => ({ default: "small", hint: "Follows the screen." }) }}
      />,
    );
    expect(screen.getByText("hours")).toBeTruthy();
    expect(screen.getByText("Follows the screen.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Small" }).getAttribute("aria-checked") ?? (screen.getByRole("radio", { name: "Small" }) as HTMLInputElement).checked.toString()).toBe("true");
    const field = screen.getByLabelText("Remind me before") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "2" } });
    fireEvent.blur(field);
    await waitFor(() => expect(set_setting).toHaveBeenCalledWith("lead", 120));
  });

  it("loads choices and a hint, and asks again when the settings change", async () => {
    const load = vi.fn(async (settings: Record<string, unknown>) => ({ hint: `Used ${String(settings.used)} today.`, choices: [{ value: "last", label: "Last view used" }, { value: "inbox", label: "Inbox" }, { value: "today", label: "Today" }, { value: "all", label: "All" }] }));
    const view = (used: number) => <SettingRows specs={specs} keys={["launch_view"]} settings={{ used }} set_setting={vi.fn(async () => {})} load={{ launch_view: load }} />;
    const { rerender } = render(view(1));
    expect(await screen.findByText("Used 1 today.")).toBeTruthy();
    expect(screen.getByRole("option", { name: "Inbox" })).toBeTruthy();
    rerender(view(2));
    expect(await screen.findByText("Used 2 today.")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
