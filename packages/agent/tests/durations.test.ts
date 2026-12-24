import { describe, expect, it, vi } from "vitest";
import { format_age, format_clock, format_duration, parse_duration } from "../src/durations.ts";

describe("durations", () => {
  it("reads units, plain seconds and numbers", () => {
    expect(parse_duration("2h30m", "interval")).toBe(9000);
    expect(parse_duration("1w1d", "interval")).toBe(691200);
    expect(parse_duration(" 60S ", "interval")).toBe(60);
    expect(parse_duration("90", "interval")).toBe(90);
    expect(parse_duration(12.7, "interval")).toBe(12);
    expect(parse_duration("1.5h", "interval")).toBe(5400);
    expect(parse_duration("2 days", "interval")).toBe(172800);
  });

  it("names the setting when the value is not a duration", () => {
    expect(() => parse_duration("soon", "eval_interval")).toThrow('`eval_interval` must be a duration such as "1w", "7d", "2h30m" or "60s", not "soon"');
    expect(() => parse_duration(-1, "interval")).toThrow(/must be a duration/);
  });

  it("writes the two largest units in words", () => {
    expect(format_duration(0)).toBe("0 seconds");
    expect(format_duration(1)).toBe("1 second");
    expect(format_duration(93784)).toBe("1 day, 2 hours");
    expect(format_age(-1)).toBe("never");
    expect(format_age(120)).toBe("2 minutes ago");
  });

  it("writes a time under a second as less than one, and none at all as 0 seconds", () => {
    expect(format_duration(0.4)).toBe("less than a second");
    expect(format_duration(0.999)).toBe("less than a second");
    expect(format_age(0.2)).toBe("less than a second ago");
    expect(format_duration(0)).toBe("0 seconds");
  });

  it("counts weeks and 30-day months", () => {
    expect(format_duration(9 * 86400)).toBe("1 week, 2 days");
    expect(format_duration(35 * 86400)).toBe("1 month, 5 days");
    expect(format_duration(65 * 86400 + 3600)).toBe("2 months, 5 days");
  });

  it("writes units with the separator given and stops at the largest unit asked for", () => {
    expect(format_duration(9 * 86400 + 3 * 3600, { separator: " " })).toBe("1 week 2 days");
    expect(format_duration(35 * 86400, { separator: " ", largest_unit: "weeks" })).toBe("5 weeks");
    expect(format_duration(90 * 60, { separator: " ", largest_unit: "weeks" })).toBe("1 hour 30 minutes");
  });
});

describe("format_clock", () => {
  it("writes minutes and seconds, and hours from an hour", () => {
    expect(format_clock(187_000)).toBe("3:07");
    expect(format_clock(3_723_400)).toBe("1:02:03");
    expect(format_clock(59_600)).toBe("1:00");
  });

  it("clamps negatives and writes the empty text for nothing", () => {
    expect(format_clock(-5000)).toBe("0:00");
    expect(format_clock(null)).toBe("0:00");
    expect(format_clock(undefined, "—")).toBe("—");
    expect(format_clock(Number.NaN, "—")).toBe("—");
  });

  it("writes hours under an hour when asked to always", () => {
    expect(format_clock(187_000, { hours: "always" })).toBe("0:03:07");
    expect(format_clock(3_723_400, { hours: "always" })).toBe("1:02:03");
    expect(format_clock(0, { hours: "always" })).toBe("0:00:00");
    expect(format_clock(187_000, { hours: "auto" })).toBe("3:07");
  });

  it("takes the empty text among the options too", () => {
    expect(format_clock(null, { empty: "—", hours: "always" })).toBe("—");
    expect(format_clock(null, {})).toBe("0:00");
  });
});

describe("format_duration without Intl.DurationFormat", () => {
  it("spells the units out by hand, as an older phone's WebView needs", async () => {
    const kept = (Intl as { DurationFormat?: unknown }).DurationFormat;
    delete (Intl as { DurationFormat?: unknown }).DurationFormat;
    try {
      vi.resetModules();
      const fresh = await import("../src/durations.ts");
      expect(fresh.format_duration(86400 + 7200)).toBe("1 day, 2 hours");
      expect(fresh.format_duration(3 * 3600 + 60, { separator: " " })).toBe("3 hours 1 minute");
    } finally {
      (Intl as { DurationFormat?: unknown }).DurationFormat = kept;
    }
  });
});
