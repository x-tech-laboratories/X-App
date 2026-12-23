import { describe, expect, it } from "vitest";

import { create_pacer, patient_fetch, retry_after_ms } from "../src/paced.ts";

// A clock that moves only when something sleeps.
function fake_clock() {
  let time = 0;
  const slept: number[] = [];
  return { now: () => time, sleep: async (milliseconds: number) => void (slept.push(milliseconds), (time += milliseconds)), slept };
}

describe("paced requests", () => {
  it("keeps a gap between the starts of requests", async () => {
    const pace = create_pacer({ gap_ms: 40 });
    const starts: number[] = [];
    await Promise.all([1, 2, 3].map(() => pace(async () => void starts.push(performance.now()))));
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(35);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(35);
  });

  it("runs one at a time, each after the one before has finished, a failure not stopping the next", async () => {
    const clock = fake_clock();
    const pace = create_pacer({ one_at_a_time: true, now: clock.now, sleep: clock.sleep });
    const order: string[] = [];
    const first = pace(async () => {
      order.push("first starts");
      await clock.sleep(500);
      order.push("first ends");
      throw new Error("refused");
    });
    const second = pace(async () => void order.push("second starts"));
    await expect(first).rejects.toThrow("refused");
    await second;
    expect(order).toEqual(["first starts", "first ends", "second starts"]);
  });

  it("reads Retry-After as seconds or a date", () => {
    expect(retry_after_ms("3", 0)).toBe(3000);
    expect(retry_after_ms("Wed, 23 Dec 2026 00:00:10 GMT", Date.parse("Wed, 23 Dec 2026 00:00:00 GMT"))).toBe(10_000);
    expect(retry_after_ms(null)).toBeNull();
    expect(retry_after_ms("soon")).toBeNull();
  });

  it("waits out a 429 as long as asked, at most the longest wait, and hands on the last answer", async () => {
    const clock = fake_clock();
    const answers = [new Response("", { status: 429, headers: { "retry-after": "2" } }), new Response("", { status: 429, headers: { "retry-after": "600" } }), new Response("", { status: 429 }), new Response("ok", { status: 200 })];
    let calls = 0;
    const fetcher = patient_fetch(async () => answers[calls++]!, { sleep: clock.sleep, now: clock.now });
    expect((await fetcher("https://example.org")).status).toBe(200);
    expect(clock.slept).toEqual([2000, 30_000, 5000]);

    const refusing = patient_fetch(async () => new Response("", { status: 429 }), { retries: 1, sleep: clock.sleep });
    expect((await refusing("https://example.org")).status).toBe(429);
  });
});
