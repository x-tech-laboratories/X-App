// Reads durations such as "2h30m" from settings and writes them back in words, for the server and the agent alike.

import parse from "parse-duration";

// A month counts as 30 days.
const unit_names = [["months", 2592000], ["weeks", 604800], ["days", 86400], ["hours", 3600], ["minutes", 60], ["seconds", 1]] as const;

export type DurationUnit = (typeof unit_names)[number][0];

export interface DurationWording {
  // What goes between the units, such as " " for "1 week 2 days"; a comma when not given.
  separator?: string;
  // The largest unit used, such as "weeks" so 35 days read "5 weeks".
  largest_unit?: DurationUnit;
}

type Words = { format: (parts: Partial<Record<DurationUnit, number>>) => string };
let made_words: Words | null = null;

// Made at first use, and spelled out by hand where Intl.DurationFormat is missing, as in a phone's WebView before Chrome 129.
function words(): Words {
  if (made_words) return made_words;
  const Format = (Intl as { DurationFormat?: new (locale: string, options: { style: string }) => Words }).DurationFormat;
  made_words = Format ? new Format("en", { style: "long" }) : { format: (parts) => Object.entries(parts).map(([name, count]) => `${count} ${count === 1 ? name.slice(0, -1) : name}`).join(", ") };
  return made_words;
}

// A duration in whole seconds; `key` names the setting in the error.
export function parse_duration(value: unknown, key: string): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
  const text = String(value).trim();
  // A bare number is seconds, where parse-duration would read milliseconds.
  const seconds = /^\d+$/.test(text) ? Number(text) : parse(text, "s");
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`\`${key}\` must be a duration such as "1w", "7d", "2h30m" or "60s", not ${JSON.stringify(value)}`);
  }
  return Math.floor(seconds);
}

// The two largest whole units, such as "1 day, 2 hours" or, with a space between, "1 week 2 days"; "less than a second" below one.
export function format_duration(seconds: number, wording: DurationWording = {}): string {
  if (seconds <= 0) return "0 seconds";
  if (seconds < 1) return "less than a second";
  const first_unit = unit_names.findIndex(([name]) => name === (wording.largest_unit ?? "months"));
  const parts: Partial<Record<DurationUnit, number>> = {};
  let remaining = Math.floor(seconds);
  for (const [name, size] of unit_names.slice(first_unit)) {
    if (Object.keys(parts).length === 2) break;
    if (remaining < size) continue;
    parts[name] = Math.floor(remaining / size);
    remaining %= size;
  }
  if (wording.separator === undefined) return words().format(parts);
  return Object.entries(parts).map(([name, count]) => words().format({ [name]: count })).join(wording.separator);
}

export function format_age(seconds: number): string {
  return seconds < 0 ? "never" : `${format_duration(seconds)} ago`;
}

export interface ClockOptions {
  // Written for no time at all, such as "—".
  empty?: string;
  // "always" writes hours under an hour too, such as "0:03:07", so times in a column line up.
  hours?: "auto" | "always";
}

// A playing time as a clock, such as "3:07", or "1:02:03" from an hour; a string option is the empty text alone.
export function format_clock(milliseconds: number | null | undefined, options: string | ClockOptions = {}): string {
  const { empty = "0:00", hours: show_hours = "auto" } = typeof options === "string" ? { empty: options } : options;
  if (milliseconds === null || milliseconds === undefined || !Number.isFinite(milliseconds)) return empty;
  const total = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 || show_hours === "always" ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}
