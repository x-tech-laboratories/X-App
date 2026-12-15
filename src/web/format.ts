// Writes times, durations, sizes and counts short enough for a table cell.

import pretty_bytes from "pretty-bytes";

// ── Times ────────────────────────────────────────────────────────────────────

export function now_seconds(): number {
  return Date.now() / 1000;
}

const relative = new Intl.RelativeTimeFormat("en", { style: "narrow", numeric: "always" });

const plurals = new Intl.PluralRules("en");

// A whole number of the largest unit that reads well, such as -3 hours, for "3h ago" or "in 3h".
function relative_time(seconds: number): string {
  const magnitude = Math.abs(seconds);
  const sign = seconds < 0 ? -1 : 1;
  if (magnitude < 90) return relative.format(sign * Math.round(magnitude), "second");
  if (magnitude < 5400) return relative.format(sign * Math.round(magnitude / 60), "minute");
  if (magnitude < 129600) return relative.format(sign * Math.round(magnitude / 3600), "hour");
  return relative.format(sign * Math.round(magnitude / 86400), "day");
}

export function age(epoch: number | null | undefined): string {
  if (!epoch) return "never";
  return relative_time(-Math.max(0, now_seconds() - epoch));
}

// How long until the epoch, such as "in 3d", "now" when it is less than 90 seconds off, or how long ago once passed.
export function until(epoch: number | null): string {
  if (epoch === null) return "—";
  const seconds = epoch - now_seconds();
  if (seconds < 0) return age(epoch);
  return seconds < 90 ? "now" : relative_time(seconds);
}

export function duration(seconds: number | null): string {
  if (seconds === null) return "—";
  // Settings are often whole days or hours, which read better without a decimal.
  if (seconds >= 86400 && seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds < 120) return `${Math.round(seconds)}s`;
  if (seconds < 7200) return `${Math.round(seconds / 60)}m`;
  if (seconds < 172800) return seconds % 3600 === 0 ? `${seconds / 3600}h` : `${(seconds / 3600).toFixed(1)}h`;
  return `${Math.round(seconds / 86400)}d`;
}

export function stamp(epoch: number): string {
  return new Date(epoch * 1000).toLocaleString();
}

// ── Sizes ────────────────────────────────────────────────────────────────────

// Sizes in binary units, such as "44.4 GiB".
export function bytes(count: number): string {
  return pretty_bytes(count, { binary: true, maximumFractionDigits: 1 });
}

// Sizes in decimal units, such as "1.2 GB".
export function size(count: number | null | undefined): string {
  if (count === null || count === undefined) return "—";
  return pretty_bytes(count, { maximumFractionDigits: 1 });
}

// A size change with its sign, such as +1.2 GB or -300 MB.
export function size_change(count: number | null | undefined): string {
  if (count === null || count === undefined) return "—";
  return count === 0 ? size(0) : pretty_bytes(count, { signed: true, maximumFractionDigits: 1 });
}

// ── Counts ───────────────────────────────────────────────────────────────────

export function count_change(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return value > 0 ? `+${value.toLocaleString()}` : value < 0 ? `−${Math.abs(value).toLocaleString()}` : "0";
}

export function plural(count: number, word: string): string {
  return `${count.toLocaleString()} ${word}${plurals.select(count) === "one" ? "" : "s"}`;
}

const whole = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });

// A count in full with its thousands separated, such as "60,000".
export function format_count(count: number): string {
  return whole.format(count);
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

// A count in a few characters, such as "1.4M", "150K" or "950".
export function compact_count(count: number): string {
  return compact.format(count);
}

// ── Relative times read back ─────────────────────────────────────────────────

const unit_seconds: [RegExp, number][] = [
  [/^(s|secs?|seconds?)$/, 1],
  [/^(m|mins?|minutes?)$/, 60],
  [/^(h|hrs?|hours?)$/, 3600],
  [/^(d|days?)$/, 86_400],
  [/^(w|wks?|weeks?)$/, 604_800],
  [/^(mo|mos|months?)$/, 2_629_746],
  [/^(y|yrs?|years?)$/, 31_557_600],
];

function seconds_of_unit(unit: string): number | undefined {
  const bare = unit.toLowerCase().replace(/\.$/, "");
  return unit_seconds.find(([pattern]) => pattern.test(bare))?.[1];
}

// The age in seconds a relative time names, such as "3 weeks ago", "Streamed 9 hours ago", "a month ago", "yesterday"
// or Intl's "3 wk. ago", so items that only have such text can be sorted; a time to come, "in 2 days", is negative. Months
// are 30.44 days and years 365.25. Undefined for text it cannot read.
export function age_of_relative(text: string): number | undefined {
  const words = text.trim().toLowerCase();
  if (/\b(just now|now|today)\b/.test(words)) return 0;
  if (/\byesterday\b/.test(words)) return 86_400;
  if (/\btomorrow\b/.test(words)) return -86_400;
  const last = /\blast (\w+)\b/.exec(words);
  if (last) {
    const unit = seconds_of_unit(last[1]!);
    if (unit !== undefined) return unit;
  }
  const match = /(?:\b(in)\s+)?\b(\d+(?:[.,]\d+)?|an?|one)\s*([a-z]+\.?)(?:\s+(ago))?/.exec(words);
  if (!match || (!match[1] && !match[4])) return undefined;
  const unit = seconds_of_unit(match[3]!);
  if (unit === undefined) return undefined;
  const amount = /^\d/.test(match[2]!) ? Number(match[2]!.replace(",", ".")) : 1;
  return (match[1] ? -1 : 1) * amount * unit;
}
