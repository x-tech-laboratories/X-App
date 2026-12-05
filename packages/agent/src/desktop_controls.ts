// A desktop's quick settings: the battery, the sound's volume, the screen's brightness, the network and Bluetooth, read
// all at once and changed one at a time, and the power menu's suspend, restart and shut down, through the programs a
// Linux desktop ships: pactl (which PipeWire's sound server answers too), brightnessctl, nmcli, bluetoothctl, systemctl
// and busctl. The battery is read from /sys, which Node can do itself.
// A part whose program is missing or answers nothing reads as null, so a desktop without Bluetooth still shows the rest.

// ── Imports ──────────────────────────────────────────────────────────────────

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { not_installed_exit_code, run_program, start_line_program, type ProgramResult } from "./programs.ts";

// ── Shapes ───────────────────────────────────────────────────────────────────

export type NetworkKind = "wired" | "wifi" | "mobile" | "none";

export type PowerAction = "suspend" | "restart" | "shutdown";

export type PowerAbilities = Record<PowerAction, boolean>;

export interface DesktopControlsState {
  /** The first battery the kernel lists (/sys/class/power_supply), or null without one. */
  battery: { percent: number; charging: boolean } | null;
  /** The default output's volume, or null when no sound server answers. */
  volume: { percent: number; muted: boolean } | null;
  /** The backlight in percent, or null without one. */
  brightness: number | null;
  /** The connection in use: kind "wired" | "wifi" | "mobile" | "none", its name (SSID or connection name, null for none), and whether Wi-Fi's radio is on (null without NetworkManager). */
  network: { kind: NetworkKind; name: string | null; wifi_enabled: boolean | null };
  /** Whether the Bluetooth adapter is powered, or null without one. */
  bluetooth: { powered: boolean } | null;
}

export interface DesktopControls {
  /** Every reading at once; a part that cannot be read is null, never a throw. */
  read(): Promise<DesktopControlsState>;
  /** Sets the default output's volume, kept between 0 and 100. */
  set_volume(percent: number): Promise<void>;
  set_muted(muted: boolean): Promise<void>;
  /** Sets the backlight, kept between 1 and 100 so the screen never goes fully dark. */
  set_brightness(percent: number): Promise<void>;
  set_wifi(on: boolean): Promise<void>;
  set_bluetooth(on: boolean): Promise<void>;
  /** Suspends, restarts or shuts down the computer through systemctl. */
  power(action: PowerAction): Promise<void>;
  /** Which of the power actions logind allows this user now; each false when it cannot be asked. */
  can_power(): Promise<PowerAbilities>;
  /** Calls on_change when the sound server or the network reports a change (pactl subscribe, nmcli monitor), so a caller reads again; returns the call that stops watching. Missing programs mean no calls, not an error. */
  watch(on_change: () => void): () => void;
}

// Runs a program to its end and gives its exit code and output, as run_program does.
export type RunProgram = (argv: readonly string[]) => Promise<ProgramResult>;

// Starts a program that keeps running, handing on each line it prints, until the signal stops it.
export type StartProgram = (argv: readonly string[], on_line: (line: string) => void, signal: AbortSignal) => void;

export interface DesktopControlsOptions {
  /** Runs a program; by default agent/programs' run_program on the host, stopped after five seconds. Tests pass a fake. */
  run?: RunProgram;
  /** Starts a long-running program for watch(), giving its stdout lines; by default start_line_program on the host. Tests pass a fake. */
  start?: StartProgram;
  /** Where the kernel lists power supplies; /sys/class/power_supply unless set. */
  power_supplies?: string;
  /** How long a burst of changes must go quiet before watch() calls once; 100 unless set. */
  quiet_in_milliseconds?: number;
}

// ── Settings ─────────────────────────────────────────────────────────────────

// A program that has not answered in this long is stopped, as bluetoothctl waits forever for a Bluetooth service that is not running.
export const program_timeout_in_milliseconds = 5000;

export const default_power_supplies = "/sys/class/power_supply";

// ── Readers ──────────────────────────────────────────────────────────────────

// The first battery the kernel lists in the folder, by name, or null on a computer without one. A full battery counts
// as charging, since it only reads full while on mains power.
export async function read_battery(folder = default_power_supplies): Promise<DesktopControlsState["battery"]> {
  let names: string[];
  try {
    names = (await readdir(folder)).sort();
  } catch {
    return null;
  }
  for (const name of names) {
    const read = async (file: string): Promise<string> => {
      try {
        return (await readFile(join(folder, name, file), "utf8")).trim();
      } catch {
        return "";
      }
    };
    if ((await read("type")) !== "Battery" || (await read("present")) === "0") continue;
    const capacity = await read("capacity");
    const percent = Number(capacity);
    if (capacity === "" || !Number.isFinite(percent)) continue;
    const status = await read("status");
    return { percent: Math.max(0, Math.min(100, percent)), charging: status === "Charging" || status === "Full" };
  }
  return null;
}

// pactl get-sink-volume's first channel in percent, such as 60 from "Volume: front-left: 39320 /  60% / -13.31 dB, …",
// or null. It can pass 100 when another program raised it that far.
export function read_pactl_volume(text: string): number | null {
  const percent = /(\d+)%/.exec(text);
  return percent ? Number(percent[1]) : null;
}

// pactl get-sink-mute's "Mute: yes" or "Mute: no", or null.
export function read_pactl_mute(text: string): boolean | null {
  const mute = /Mute:\s*(yes|no)/.exec(text);
  return mute ? mute[1] === "yes" : null;
}

// brightnessctl -m's line of device, class, value, percentage and maximum, such as "intel_backlight,backlight,400,40%,1000".
export function read_brightnessctl(text: string): number | null {
  const percent = /,(\d+)%,/.exec(text);
  return percent ? Number(percent[1]) : null;
}

// One line of nmcli's terse output split at its colons, a colon or backslash inside a field being escaped with a backslash.
export function nmcli_fields(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!;
    if (character === "\\" && index + 1 < line.length) {
      field += line[index + 1];
      index += 1;
    } else if (character === ":") {
      fields.push(field);
      field = "";
    } else {
      field += character;
    }
  }
  fields.push(field);
  return fields;
}

const kinds_of_device_types: Record<string, NetworkKind> = { ethernet: "wired", wifi: "wifi", gsm: "mobile", cdma: "mobile", wwan: "mobile" };

// The order a connection is chosen in when several are up, as NetworkManager prefers a cable for the default route.
const kind_order: NetworkKind[] = ["wired", "wifi", "mobile"];

// The connection in use from `nmcli -t -f TYPE,STATE,CONNECTION device`: among the connected cable, Wi-Fi and mobile
// devices, a cable first, then Wi-Fi, then mobile, with the connection's name; a VPN or loopback device is not one.
export function read_nmcli_devices(text: string): { kind: NetworkKind; name: string | null } {
  const connected = text
    .split("\n")
    .map(nmcli_fields)
    .filter(([, state]) => state === "connected")
    .map(([type = "", , name = ""]) => ({ kind: kinds_of_device_types[type], name }))
    .filter((device): device is { kind: NetworkKind; name: string } => device.kind !== undefined);
  for (const kind of kind_order) {
    const device = connected.find((candidate) => candidate.kind === kind);
    if (device) return { kind, name: device.name || null };
  }
  return { kind: "none", name: null };
}

// nmcli radio wifi's "enabled" or "disabled", or null.
export function read_nmcli_radio(text: string): boolean | null {
  const answer = text.trim();
  if (answer === "enabled") return true;
  if (answer === "disabled") return false;
  return null;
}

// bluetoothctl show's "Powered: yes" or "Powered: no", or null when it lists no adapter.
export function read_bluetoothctl_show(text: string): DesktopControlsState["bluetooth"] {
  const powered = /^\s*Powered:\s*(yes|no)\s*$/m.exec(text);
  return powered ? { powered: powered[1] === "yes" } : null;
}

// Whether busctl's answer to one of logind's Can calls, such as `s "yes"`, allows the action: "yes", or "challenge"
// when the system asks for a password first. "no", "na" and "inhibited" (another program holds it off) do not.
export function read_logind_can(text: string): boolean {
  const answer = /^s "([^"]*)"/.exec(text.trim());
  return answer !== null && (answer[1] === "yes" || answer[1] === "challenge");
}

// Whether a line of pactl subscribe tells of a change to an output, a sound card or the server, whose default output
// may have changed; a stream starting or a client connecting is not one.
export function is_pactl_output_change(line: string): boolean {
  return /^Event '[a-z]+' on (sink|card|server)( |$)/.test(line);
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// A whole percent within the bounds, refusing anything that is not a number.
function bounded_percent(percent: number, lowest: number, what: string): number {
  if (!Number.isFinite(percent)) throw new Error(`The ${what} must be a number`);
  return Math.max(lowest, Math.min(100, Math.round(percent)));
}

const power_verbs: Record<PowerAction, string> = { suspend: "suspend", restart: "reboot", shutdown: "poweroff" };

function run_on_host(argv: readonly string[]): Promise<ProgramResult> {
  return run_program(argv, { stdout: "keep", stderr: "keep", on_host: true, signal: AbortSignal.timeout(program_timeout_in_milliseconds) });
}

function start_on_host(argv: readonly string[], on_line: (line: string) => void, signal: AbortSignal): void {
  start_line_program(argv, { on_line, signal, on_host: true });
}

// ── Controls ─────────────────────────────────────────────────────────────────

// The quick settings of the Linux desktop this runs on.
export function linux_desktop_controls(options: DesktopControlsOptions = {}): DesktopControls {
  const run = options.run ?? run_on_host;
  const start = options.start ?? start_on_host;
  const power_supplies = options.power_supplies ?? default_power_supplies;
  const quiet = options.quiet_in_milliseconds ?? 100;

  // A program's output, or null when it is missing, fails or cannot be started.
  const output = async (argv: string[]): Promise<string | null> => {
    try {
      const result = await run(argv);
      return result.exit_code === 0 ? result.stdout : null;
    } catch {
      return null;
    }
  };

  // Runs a program that changes something, throwing in plain words when it is missing or fails.
  const change = async (argv: string[]): Promise<void> => {
    const result = await run(argv);
    if (result.exit_code === not_installed_exit_code) throw new Error(`${argv[0]} is not installed`);
    if (result.exit_code !== 0) throw new Error(`${argv[0]} failed: ${result.stderr.trim() || `exit code ${result.exit_code}`}`);
  };

  const read_volume = async (): Promise<DesktopControlsState["volume"]> => {
    const [volume, mute] = await Promise.all([output(["pactl", "get-sink-volume", "@DEFAULT_SINK@"]), output(["pactl", "get-sink-mute", "@DEFAULT_SINK@"])]);
    const percent = volume === null ? null : read_pactl_volume(volume);
    if (percent === null) return null;
    return { percent, muted: (mute === null ? null : read_pactl_mute(mute)) ?? false };
  };

  const read_brightness = async (): Promise<number | null> => {
    const text = await output(["brightnessctl", "-m", "--class=backlight"]);
    return text === null ? null : read_brightnessctl(text);
  };

  const read_network = async (): Promise<DesktopControlsState["network"]> => {
    const [devices, radio] = await Promise.all([output(["nmcli", "-t", "-f", "TYPE,STATE,CONNECTION", "device"]), output(["nmcli", "radio", "wifi"])]);
    const connection = devices === null ? { kind: "none" as const, name: null } : read_nmcli_devices(devices);
    return { ...connection, wifi_enabled: radio === null ? null : read_nmcli_radio(radio) };
  };

  const read_bluetooth = async (): Promise<DesktopControlsState["bluetooth"]> => {
    const text = await output(["bluetoothctl", "show"]);
    return text === null ? null : read_bluetoothctl_show(text);
  };

  return {
    async read() {
      const [battery, volume, brightness, network, bluetooth] = await Promise.all([read_battery(power_supplies), read_volume(), read_brightness(), read_network(), read_bluetooth()]);
      return { battery, volume, brightness, network, bluetooth };
    },
    set_volume: async (percent) => change(["pactl", "set-sink-volume", "@DEFAULT_SINK@", `${bounded_percent(percent, 0, "volume")}%`]),
    set_muted: (muted) => change(["pactl", "set-sink-mute", "@DEFAULT_SINK@", muted ? "1" : "0"]),
    set_brightness: async (percent) => change(["brightnessctl", "--class=backlight", "set", `${bounded_percent(percent, 1, "brightness")}%`]),
    set_wifi: (on) => change(["nmcli", "radio", "wifi", on ? "on" : "off"]),
    set_bluetooth: (on) => change(["bluetoothctl", "power", on ? "on" : "off"]),
    power: (action) => change(["systemctl", power_verbs[action]]),
    async can_power() {
      const ask = async (method: string) => {
        const text = await output(["busctl", "call", "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager", method]);
        return text !== null && read_logind_can(text);
      };
      const [suspend, restart, shutdown] = await Promise.all([ask("CanSuspend"), ask("CanReboot"), ask("CanPowerOff")]);
      return { suspend, restart, shutdown };
    },
    watch(on_change) {
      const stopper = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A burst of changes, such as a volume slider dragged, waits until it goes quiet and calls once.
      const changed = () => {
        if (stopper.signal.aborted) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (!stopper.signal.aborted) on_change();
        }, quiet);
      };
      start(["pactl", "subscribe"], (line) => is_pactl_output_change(line) && changed(), stopper.signal);
      start(["nmcli", "monitor"], (line) => line.trim() !== "" && changed(), stopper.signal);
      return () => {
        stopper.abort();
        clearTimeout(timer);
      };
    },
  };
}
