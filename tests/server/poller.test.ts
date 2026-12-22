import { afterEach, describe, expect, it, vi } from "vitest";
import { CyclePoller, type Watched } from "../../src/server/poller.ts";

function watched(id: string, busy = false): Watched & { cycles: boolean[] } {
  const cycles: boolean[] = [];
  return {
    id, cycles, settings: { interval: 60, job_poll: 5 }, busy: () => busy,
    cycle: async (options) => void cycles.push(options?.force_eval === true),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the poller", () => {
  it("waits at most the longest delay a Node timer holds, rather than cycling at once for an interval past it", async () => {
    vi.useFakeTimers();
    const year = { ...watched("year"), idle_interval: () => 365 * 86_400 };
    const poller = new CyclePoller(() => [year]);

    poller.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(year.cycles.length).toBe(1);
    await vi.advanceTimersByTimeAsync(2_147_483_647);
    poller.stop();

    expect(year.cycles.length).toBe(2);
  });

  it("cycles each item at start and again every interval, or every job_poll while it is busy", async () => {
    vi.useFakeTimers();
    const idle = watched("idle");
    const busy = watched("busy", true);
    const poller = new CyclePoller(() => [idle, busy]);

    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    poller.stop();

    expect(idle.cycles.length).toBe(2);
    expect(busy.cycles.length).toBe(13);
  });

  it("cycles an idle item by its own idle interval and a busy one by its own poll interval, when it has them", async () => {
    vi.useFakeTimers();
    const idle = { ...watched("idle"), idle_interval: () => 10 };
    const busy = { ...watched("busy", true), poll_interval: () => 1 };
    const poller = new CyclePoller(() => [idle, busy]);

    poller.start();
    await vi.advanceTimersByTimeAsync(30_000);
    poller.stop();

    expect(idle.cycles.length).toBe(4);
    expect(busy.cycles.length).toBe(31);
  });

  it("refreshes with a forced cycle and polls soon after an action", async () => {
    vi.useFakeTimers();
    const item = watched("item");
    const poller = new CyclePoller(() => [item]);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);

    await poller.refresh(item);
    poller.soon(item);
    await vi.advanceTimersByTimeAsync(2000);
    poller.stop();

    expect(item.cycles).toEqual([false, true, false]);
  });

  it("stops once the cycles already running have finished, so the store can be closed after", async () => {
    let finish = (): void => undefined;
    const steps: string[] = [];
    const slow: Watched = { ...watched("slow"), cycle: () => new Promise<void>((resolve) => { finish = () => { steps.push("cycle done"); resolve(); }; }) };
    const poller = new CyclePoller(() => [slow]);

    poller.start();
    const stopped = poller.stop().then(() => void steps.push("stopped"));
    await Promise.resolve();
    expect(steps).toEqual([]);
    finish();
    await stopped;

    expect(steps).toEqual(["cycle done", "stopped"]);
    await poller.stop();
  });

  it("reports a failing cycle and keeps going, and starts nothing once stopped", async () => {
    vi.useFakeTimers();
    const failing: Watched = { ...watched("failing"), cycle: async () => { throw new Error("boom"); } };
    const errors: string[] = [];
    const poller = new CyclePoller(() => [failing], { error: (details) => void errors.push(details.id) });

    poller.start();
    await vi.advanceTimersByTimeAsync(60_000);
    poller.stop();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(errors).toEqual(["failing", "failing"]);
  });
});
