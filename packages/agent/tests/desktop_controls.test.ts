import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  is_pactl_output_change,
  linux_desktop_controls,
  nmcli_fields,
  read_battery,
  read_bluetoothctl_show,
  read_brightnessctl,
  read_logind_can,
  read_nmcli_devices,
  read_nmcli_radio,
  read_pactl_mute,
  read_pactl_volume,
  type RunProgram,
  type StartProgram,
} from "../src/desktop_controls.ts";
import type { ProgramResult } from "../src/programs.ts";

// Every test answers through these fakes, so nothing here ever changes this computer's sound, screen, radios or power.

const pactl_volume = "Volume: front-left: 39320 /  60% / -13.31 dB,   front-right: 39320 /  60% / -13.31 dB\n        balance 0.00\n";
const bluetooth_on = "Controller 00:11:22:33:44:55 (public)\n\tName: laptop\n\tPowered: yes\n\tPowerState: on\n\tDiscoverable: no\n";

// A folder laid out as /sys/class/power_supply, each supply's files given by name.
function power_supplies(supplies: Record<string, Record<string, string>>): string {
  const folder = mkdtempSync(join(tmpdir(), "power-supplies-"));
  for (const [name, files] of Object.entries(supplies)) {
    mkdirSync(join(folder, name));
    for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, name, file), `${text}\n`);
  }
  return folder;
}

// A runner answering each command line from the table, 127 for one it does not know, and noting every call.
function fake_runner(answers: Record<string, Partial<ProgramResult>>): { run: RunProgram; calls: string[] } {
  const calls: string[] = [];
  const run: RunProgram = async (argv) => {
    const line = argv.join(" ");
    calls.push(line);
    const answer = answers[line];
    if (!answer) return { exit_code: 127, stdout: "", stderr: `${argv[0]} is not installed on this host` };
    return { exit_code: 0, stdout: "", stderr: "", ...answer };
  };
  return { run, calls };
}

// A starter that keeps each watched program's line handler and stop signal by its command line.
function fake_starter(): { start: StartProgram; lines: Map<string, (line: string) => void>; signals: Map<string, AbortSignal> } {
  const lines = new Map<string, (line: string) => void>();
  const signals = new Map<string, AbortSignal>();
  const start: StartProgram = (argv, on_line, signal) => {
    lines.set(argv.join(" "), on_line);
    signals.set(argv.join(" "), signal);
  };
  return { start, lines, signals };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("reading the programs' output", () => {
  it("reads pactl's volume and mute", () => {
    expect(read_pactl_volume(pactl_volume)).toBe(60);
    expect(read_pactl_volume("Volume: mono: 98304 / 150% / 10.57 dB\n")).toBe(150);
    expect(read_pactl_volume("Connection failure: Connection refused\n")).toBeNull();
    expect(read_pactl_mute("Mute: no\n")).toBe(false);
    expect(read_pactl_mute("Mute: yes\n")).toBe(true);
    expect(read_pactl_mute("")).toBeNull();
  });

  it("reads brightnessctl's percentage", () => {
    expect(read_brightnessctl("amdgpu_bl1,backlight,65535,100%,65535\n")).toBe(100);
    expect(read_brightnessctl("intel_backlight,backlight,400,40%,1000\n")).toBe(40);
    expect(read_brightnessctl("")).toBeNull();
  });

  it("splits nmcli's terse lines at colons that are not escaped", () => {
    expect(nmcli_fields("wifi:connected:Cafe\\: upstairs")).toEqual(["wifi", "connected", "Cafe: upstairs"]);
    expect(nmcli_fields("ethernet:connected:back\\\\slash")).toEqual(["ethernet", "connected", "back\\slash"]);
    expect(nmcli_fields("wifi-p2p:disconnected:")).toEqual(["wifi-p2p", "disconnected", ""]);
  });

  it("picks the connection in use, a cable before Wi-Fi before mobile", () => {
    const devices = ["wifi:connected:Home Wi-Fi", "ethernet:connected:Wired connection 1", "wireguard:connected:Office VPN", "loopback:connected (externally):lo", "wifi-p2p:disconnected:", "ethernet:unavailable:"].join("\n");
    expect(read_nmcli_devices(devices)).toEqual({ kind: "wired", name: "Wired connection 1" });
    expect(read_nmcli_devices("wifi:connected:Home Wi-Fi\ngsm:connected:Carrier\n")).toEqual({ kind: "wifi", name: "Home Wi-Fi" });
    expect(read_nmcli_devices("wifi:disconnected:\ngsm:connected:Carrier\n")).toEqual({ kind: "mobile", name: "Carrier" });
    expect(read_nmcli_devices("wifi:connecting (getting IP configuration):Home Wi-Fi\nwireguard:connected:Office VPN\n")).toEqual({ kind: "none", name: null });
    expect(read_nmcli_devices("")).toEqual({ kind: "none", name: null });
  });

  it("reads nmcli's Wi-Fi radio", () => {
    expect(read_nmcli_radio("enabled\n")).toBe(true);
    expect(read_nmcli_radio("disabled\n")).toBe(false);
    expect(read_nmcli_radio("Error: NetworkManager is not running.\n")).toBeNull();
  });

  it("reads whether bluetoothctl's adapter is powered", () => {
    expect(read_bluetoothctl_show(bluetooth_on)).toEqual({ powered: true });
    expect(read_bluetoothctl_show(bluetooth_on.replace("Powered: yes", "Powered: no"))).toEqual({ powered: false });
    expect(read_bluetoothctl_show("No default controller available\n")).toBeNull();
  });

  it("reads logind's answers to whether a power action is allowed", () => {
    expect(read_logind_can('s "yes"\n')).toBe(true);
    expect(read_logind_can('s "challenge"\n')).toBe(true);
    expect(read_logind_can('s "no"\n')).toBe(false);
    expect(read_logind_can('s "na"\n')).toBe(false);
    expect(read_logind_can('s "inhibited"\n')).toBe(false);
    expect(read_logind_can("")).toBe(false);
  });

  it("tells a change to the output from other sound events", () => {
    expect(is_pactl_output_change("Event 'change' on sink #56")).toBe(true);
    expect(is_pactl_output_change("Event 'change' on server")).toBe(true);
    expect(is_pactl_output_change("Event 'new' on card #3")).toBe(true);
    expect(is_pactl_output_change("Event 'new' on sink-input #120")).toBe(false);
    expect(is_pactl_output_change("Event 'remove' on client #532930")).toBe(false);
    expect(is_pactl_output_change("Event 'change' on source #57")).toBe(false);
  });
});

describe("the battery", () => {
  it("reads the first battery by name, skipping mains power and missing batteries", async () => {
    const folder = power_supplies({
      ACAD: { type: "Mains", online: "1" },
      BAT0: { type: "Battery", present: "0", capacity: "10", status: "Discharging" },
      BAT1: { type: "Battery", present: "1", capacity: "73", status: "Discharging" },
      BAT2: { type: "Battery", capacity: "20", status: "Charging" },
    });
    expect(await read_battery(folder)).toEqual({ percent: 73, charging: false });
  });

  it("counts a full battery and a charging one as charging", async () => {
    expect(await read_battery(power_supplies({ BAT1: { type: "Battery", capacity: "100", status: "Full" } }))).toEqual({ percent: 100, charging: true });
    expect(await read_battery(power_supplies({ BAT1: { type: "Battery", capacity: "40", status: "Charging" } }))).toEqual({ percent: 40, charging: true });
    expect(await read_battery(power_supplies({ BAT1: { type: "Battery", capacity: "100", status: "Not charging" } }))).toEqual({ percent: 100, charging: false });
  });

  it("is null without a battery or a readable charge", async () => {
    expect(await read_battery(power_supplies({ ACAD: { type: "Mains" } }))).toBeNull();
    expect(await read_battery(power_supplies({ BAT1: { type: "Battery", capacity: "unknown" } }))).toBeNull();
    expect(await read_battery(power_supplies({ BAT1: { type: "Battery" } }))).toBeNull();
    expect(await read_battery(join(tmpdir(), "no-such-power-supplies-folder"))).toBeNull();
  });
});

describe("reading every control", () => {
  it("reads each part through its program", async () => {
    const { run } = fake_runner({
      "pactl get-sink-volume @DEFAULT_SINK@": { stdout: pactl_volume },
      "pactl get-sink-mute @DEFAULT_SINK@": { stdout: "Mute: yes\n" },
      "brightnessctl -m --class=backlight": { stdout: "intel_backlight,backlight,400,40%,1000\n" },
      "nmcli -t -f TYPE,STATE,CONNECTION device": { stdout: "wifi:connected:Home Wi-Fi\nloopback:connected (externally):lo\n" },
      "nmcli radio wifi": { stdout: "enabled\n" },
      "bluetoothctl show": { stdout: bluetooth_on },
    });
    const power = power_supplies({ BAT1: { type: "Battery", capacity: "55", status: "Discharging" } });
    expect(await linux_desktop_controls({ run, power_supplies: power }).read()).toEqual({
      battery: { percent: 55, charging: false },
      volume: { percent: 60, muted: true },
      brightness: 40,
      network: { kind: "wifi", name: "Home Wi-Fi", wifi_enabled: true },
      bluetooth: { powered: true },
    });
  });

  it("gives null for each part it cannot read, and never throws", async () => {
    const failing: RunProgram = async () => {
      throw new Error("could not start");
    };
    const empty = power_supplies({});
    const nothing = { battery: null, volume: null, brightness: null, network: { kind: "none", name: null, wifi_enabled: null }, bluetooth: null };
    expect(await linux_desktop_controls({ run: fake_runner({}).run, power_supplies: empty }).read()).toEqual(nothing);
    expect(await linux_desktop_controls({ run: failing, power_supplies: empty }).read()).toEqual(nothing);
  });

  it("reads an output without a mute answer as not muted, and a failed program as nothing", async () => {
    const { run } = fake_runner({
      "pactl get-sink-volume @DEFAULT_SINK@": { stdout: pactl_volume },
      "bluetoothctl show": { exit_code: 1, stdout: "No default controller available\n" },
      "nmcli radio wifi": { stdout: "disabled\n" },
    });
    const state = await linux_desktop_controls({ run, power_supplies: power_supplies({}) }).read();
    expect(state.volume).toEqual({ percent: 60, muted: false });
    expect(state.bluetooth).toBeNull();
    expect(state.network).toEqual({ kind: "none", name: null, wifi_enabled: false });
  });
});

describe("changing the controls", () => {
  const all_answer = () =>
    fake_runner(
      Object.fromEntries(
        [
          "pactl set-sink-volume @DEFAULT_SINK@ 0%",
          "pactl set-sink-volume @DEFAULT_SINK@ 43%",
          "pactl set-sink-volume @DEFAULT_SINK@ 100%",
          "pactl set-sink-mute @DEFAULT_SINK@ 1",
          "pactl set-sink-mute @DEFAULT_SINK@ 0",
          "brightnessctl --class=backlight set 1%",
          "brightnessctl --class=backlight set 80%",
          "brightnessctl --class=backlight set 100%",
          "nmcli radio wifi on",
          "nmcli radio wifi off",
          "bluetoothctl power on",
          "bluetoothctl power off",
          "systemctl suspend",
          "systemctl reboot",
          "systemctl poweroff",
        ].map((line) => [line, {}]),
      ),
    );

  it("keeps the volume between 0 and 100 and the brightness between 1 and 100", async () => {
    const { run, calls } = all_answer();
    const controls = linux_desktop_controls({ run });
    await controls.set_volume(-5);
    await controls.set_volume(42.6);
    await controls.set_volume(150);
    await controls.set_brightness(0);
    await controls.set_brightness(80);
    await controls.set_brightness(400);
    expect(calls).toEqual([
      "pactl set-sink-volume @DEFAULT_SINK@ 0%",
      "pactl set-sink-volume @DEFAULT_SINK@ 43%",
      "pactl set-sink-volume @DEFAULT_SINK@ 100%",
      "brightnessctl --class=backlight set 1%",
      "brightnessctl --class=backlight set 80%",
      "brightnessctl --class=backlight set 100%",
    ]);
    await expect(controls.set_volume(Number.NaN)).rejects.toThrow("The volume must be a number");
    await expect(controls.set_brightness(Number.POSITIVE_INFINITY)).rejects.toThrow("The brightness must be a number");
  });

  it("mutes, and turns Wi-Fi and Bluetooth on and off", async () => {
    const { run, calls } = all_answer();
    const controls = linux_desktop_controls({ run });
    await controls.set_muted(true);
    await controls.set_muted(false);
    await controls.set_wifi(false);
    await controls.set_wifi(true);
    await controls.set_bluetooth(false);
    await controls.set_bluetooth(true);
    expect(calls).toEqual(["pactl set-sink-mute @DEFAULT_SINK@ 1", "pactl set-sink-mute @DEFAULT_SINK@ 0", "nmcli radio wifi off", "nmcli radio wifi on", "bluetoothctl power off", "bluetoothctl power on"]);
  });

  it("suspends, restarts and shuts down through systemctl", async () => {
    const { run, calls } = all_answer();
    const controls = linux_desktop_controls({ run });
    await controls.power("suspend");
    await controls.power("restart");
    await controls.power("shutdown");
    expect(calls).toEqual(["systemctl suspend", "systemctl reboot", "systemctl poweroff"]);
  });

  it("says in plain words when a program is missing or fails", async () => {
    const { run } = fake_runner({ "nmcli radio wifi off": { exit_code: 1, stderr: "Error: NetworkManager is not running.\n" }, "bluetoothctl power on": { exit_code: 1 } });
    const controls = linux_desktop_controls({ run });
    await expect(controls.set_volume(50)).rejects.toThrow("pactl is not installed");
    await expect(controls.set_wifi(false)).rejects.toThrow("nmcli failed: Error: NetworkManager is not running.");
    await expect(controls.set_bluetooth(true)).rejects.toThrow("bluetoothctl failed: exit code 1");
  });
});

describe("which power actions are allowed", () => {
  const ask = (method: string) => `busctl call org.freedesktop.login1 /org/freedesktop/login1 org.freedesktop.login1.Manager ${method}`;

  it("asks logind for each action", async () => {
    const { run } = fake_runner({ [ask("CanSuspend")]: { stdout: 's "yes"\n' }, [ask("CanReboot")]: { stdout: 's "challenge"\n' }, [ask("CanPowerOff")]: { stdout: 's "no"\n' } });
    expect(await linux_desktop_controls({ run }).can_power()).toEqual({ suspend: true, restart: true, shutdown: false });
  });

  it("allows nothing when busctl is missing or fails", async () => {
    expect(await linux_desktop_controls({ run: fake_runner({}).run }).can_power()).toEqual({ suspend: false, restart: false, shutdown: false });
    const { run } = fake_runner({ [ask("CanSuspend")]: { exit_code: 1, stdout: 's "yes"\n' } });
    expect((await linux_desktop_controls({ run }).can_power()).suspend).toBe(false);
  });
});

describe("watching for changes", () => {
  it("calls once a burst of sound and network changes goes quiet", async () => {
    vi.useFakeTimers();
    const { start, lines } = fake_starter();
    const on_change = vi.fn();
    const stop = linux_desktop_controls({ start }).watch(on_change);
    const pactl = lines.get("pactl subscribe")!;
    const nmcli = lines.get("nmcli monitor")!;
    pactl("Event 'change' on sink #56");
    vi.advanceTimersByTime(60);
    pactl("Event 'change' on sink #56");
    nmcli("Wi-Fi: disconnected");
    vi.advanceTimersByTime(99);
    expect(on_change).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(on_change).toHaveBeenCalledTimes(1);
    nmcli("Home Wi-Fi: connected");
    vi.advanceTimersByTime(100);
    expect(on_change).toHaveBeenCalledTimes(2);
    stop();
  });

  it("ignores sound events that do not touch the output, and blank lines", () => {
    vi.useFakeTimers();
    const { start, lines } = fake_starter();
    const on_change = vi.fn();
    linux_desktop_controls({ start, quiet_in_milliseconds: 10 }).watch(on_change);
    lines.get("pactl subscribe")!("Event 'new' on client #532930");
    lines.get("pactl subscribe")!("Event 'new' on sink-input #120");
    lines.get("nmcli monitor")!("  ");
    vi.advanceTimersByTime(50);
    expect(on_change).not.toHaveBeenCalled();
  });

  it("stops both programs and calls no more once stopped", () => {
    vi.useFakeTimers();
    const { start, lines, signals } = fake_starter();
    const on_change = vi.fn();
    const stop = linux_desktop_controls({ start }).watch(on_change);
    lines.get("pactl subscribe")!("Event 'change' on server");
    stop();
    expect(signals.get("pactl subscribe")!.aborted).toBe(true);
    expect(signals.get("nmcli monitor")!.aborted).toBe(true);
    lines.get("nmcli monitor")!("Home Wi-Fi: connected");
    vi.advanceTimersByTime(500);
    expect(on_change).not.toHaveBeenCalled();
  });

  it("runs the real programs quietly when they are missing", async () => {
    const path = process.env.PATH;
    process.env.PATH = mkdtempSync(join(tmpdir(), "no-programs-"));
    try {
      const controls = linux_desktop_controls({ quiet_in_milliseconds: 1, power_supplies: power_supplies({}) });
      const on_change = vi.fn();
      const stop = controls.watch(on_change);
      expect(await controls.read()).toEqual({ battery: null, volume: null, brightness: null, network: { kind: "none", name: null, wifi_enabled: null }, bluetooth: null });
      await new Promise((resolve) => setTimeout(resolve, 50));
      stop();
      expect(on_change).not.toHaveBeenCalled();
    } finally {
      process.env.PATH = path;
    }
  });
});
