import { afterEach, describe, expect, test, vi } from "vitest";

import { keep_giving_scheduled_notices, keep_notices_ahead, type DueNotice, type TimedNotice } from "../src/scheduled_notices.ts";
import { Notifier } from "../src/desktop_notify.ts";

afterEach(() => {
  vi.useRealTimers();
});

const hour = 3600 * 1000;
const start = Date.parse("2026-11-19T12:00:00Z");

// Notices due at the given moments, each shown once its moment falls in a check's window.
function due_at(...moments: number[]) {
  return (after: number, until: number): DueNotice[] =>
    moments.filter((moment) => moment > after && moment <= until).map((moment) => ({ key: `at-${moment}`, title: "Lunch", body: new Date(moment).toISOString() }));
}

describe("scheduled notices", () => {
  test("show each notice once as its moment passes, and keep where they got to", async () => {
    vi.useFakeTimers({ now: start });
    const shown: string[] = [];
    const kept: number[] = [];
    const stop = keep_giving_scheduled_notices({
      notifier: { show: (notice) => shown.push(notice.key) },
      due: due_at(start + 45_000, start + 50_000, start + 200_000),
      write_checked_until: (moment) => kept.push(moment),
    });

    await vi.advanceTimersByTimeAsync(60_000);
    stop();
    await vi.advanceTimersByTimeAsync(600_000);

    expect(shown).toEqual([`at-${start + 45_000}`, `at-${start + 50_000}`]);
    expect(kept).toEqual([start + 60_000]);
  });

  test("show what fell while stopped, but none more than half a day late", () => {
    vi.useFakeTimers({ now: start });
    const shown: string[] = [];

    const stop = keep_giving_scheduled_notices({
      notifier: { show: (notice) => shown.push(notice.key) },
      due: due_at(start - 20 * hour, start - 2 * hour),
      read_checked_until: () => start - 24 * hour,
    });
    stop();

    expect(shown).toEqual([`at-${start - 2 * hour}`]);
  });

  test("try again on the next check when working out the notices fails", async () => {
    vi.useFakeTimers({ now: start });
    const shown: string[] = [];
    const errors: string[] = [];
    let fail = true;
    const stop = keep_giving_scheduled_notices({
      notifier: { show: (notice) => shown.push(notice.key) },
      due: (after, until) => {
        if (fail) throw new Error("the database is locked");
        return due_at(start + 10_000)(after, until);
      },
      on_error: (error) => errors.push((error as Error).message),
    });

    await vi.advanceTimersByTimeAsync(20_000);
    fail = false;
    await vi.advanceTimersByTimeAsync(20_000);
    stop();

    expect(errors).toEqual(["the database is locked"]);
    expect(shown).toEqual([`at-${start + 10_000}`]);
  });

  test("take X-App's Notifier as it is", () => {
    const notifier = new Notifier({ app_name: "X-Fitness", start: () => Promise.reject(new Error("no notify-send")) });

    keep_giving_scheduled_notices({ notifier, due: () => [] })();
  });
});

describe("notices handed over ahead of time", () => {
  const horizon_ms = 14 * 24 * hour;

  // A daemon whose items are the moments held, handing its notices over; `sets` holds each set the system was given.
  function daemon_with(items: { at: number; key?: string }[], fails = { times: 0 }) {
    vi.useFakeTimers({ now: start });
    const sets: string[][] = [];
    const shown: string[] = [];
    const errors: unknown[] = [];
    const ahead = keep_notices_ahead({
      horizon_ms,
      choose: (notices: TimedNotice[]) => notices.map(({ key }) => key),
      hand_over: async (keys) => {
        if (fails.times-- > 0) throw new Error("the bridge is closed");
        sets.push(keys);
      },
      on_error: (error) => errors.push(error),
    });
    const give = () =>
      keep_giving_scheduled_notices({
        notify: (notice) => shown.push(notice.key),
        due: (after, until) => items.filter(({ at }) => at > after && at <= until).map(({ at, key }) => ({ key: key ?? `at-${at}`, title: "Lunch", body: "", at })),
      });
    return { sets, shown, errors, ahead, give };
  }

  test("hold what falls due within the horizon, follow a change soon, and are not handed over again unchanged", async () => {
    const items = [{ at: start + hour, key: "soon" }, { at: start + horizon_ms + hour, key: "far" }];
    const { sets, ahead, give } = daemon_with(items);
    const stop = give();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sets).toEqual([["soon"]]);

    ahead.changed();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sets).toHaveLength(1);

    items.push({ at: start + 2 * hour, key: "added" });
    ahead.changed();
    ahead.changed();
    await vi.advanceTimersByTimeAsync(500);
    expect(sets.slice(1)).toEqual([["soon", "added"]]);

    items.splice(0, 1);
    ahead.changed();
    await vi.advanceTimersByTimeAsync(500);
    expect(sets.at(-1)).toEqual(["added"]);
    stop();
    ahead.stop();
  });

  test("move up as time passes, and leave the set once shown", async () => {
    const { sets, shown, ahead, give } = daemon_with([{ at: start + 40_000, key: "soon" }, { at: start + horizon_ms + 45_000, key: "far" }]);
    const stop = give();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(shown).toEqual(["soon"]);
    expect(sets).toEqual([["soon"], ["far"]]);
    stop();
    ahead.stop();
  });

  test("are left with the system when the daemon stops, and taken back when the app stops giving them", async () => {
    const first = daemon_with([{ at: start + hour, key: "soon" }]);
    const stop_first = first.give();
    await vi.advanceTimersByTimeAsync(1000);
    first.ahead.stop();
    stop_first();
    await vi.advanceTimersByTimeAsync(1000);
    expect(first.sets).toEqual([["soon"]]);

    const second = daemon_with([{ at: start + hour, key: "soon" }]);
    const stop_second = second.give();
    await vi.advanceTimersByTimeAsync(1000);
    stop_second();
    await vi.advanceTimersByTimeAsync(1000);
    expect(second.sets).toEqual([["soon"], []]);
    second.ahead.stop();
  });

  test("carry a last change to the system before the daemon stops", async () => {
    const items = [{ at: start + hour, key: "deleted" }, { at: start + 2 * hour, key: "kept" }];
    const { sets, ahead, give } = daemon_with(items);
    const stop = give();
    await vi.advanceTimersByTimeAsync(1000);

    items.splice(0, 1);
    ahead.changed();
    await ahead.stop();
    expect(sets).toEqual([["deleted", "kept"], ["kept"]]);
    stop();
  });

  test("take up nothing the stopping itself changes", async () => {
    const { sets, ahead, give } = daemon_with([{ at: start + hour, key: "soon" }]);
    const stop = give();
    await vi.advanceTimersByTimeAsync(1000);

    await ahead.stop();
    stop();
    ahead.changed();
    await vi.advanceTimersByTimeAsync(1000);

    expect(sets).toEqual([["soon"]]);
  });

  test("do not keep a daemon from stopping when the system never answers", async () => {
    vi.useFakeTimers({ now: start });
    const ahead = keep_notices_ahead({ horizon_ms, choose: (notices: TimedNotice[]) => notices, hand_over: () => new Promise(() => undefined) });
    const stop = keep_giving_scheduled_notices({ notify: () => undefined, due: () => [{ key: "soon", title: "Lunch", body: "", at: start + hour }] });
    let ended = false;

    void ahead.stop().then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(2000);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ended).toBe(true);
    stop();
  });

  test("are handed over again after a failure, and never when nothing gives any or no notice names its moment", async () => {
    const failing = daemon_with([], { times: 1 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failing.sets).toEqual([]);
    const stop = failing.give();
    await vi.advanceTimersByTimeAsync(1000);
    expect(failing.errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(failing.sets).toEqual([[]]);
    stop();

    const stop_untimed = keep_giving_scheduled_notices({ notify: () => undefined, due: due_at(start + 2 * hour) });
    failing.ahead.changed();
    await vi.advanceTimersByTimeAsync(1000);
    expect(failing.sets).toEqual([[]]);
    stop_untimed();
    failing.ahead.stop();
  });
});
