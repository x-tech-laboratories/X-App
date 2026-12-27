import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { define_app } from "../src/app/define.ts";
import { keep_icon_count } from "../src/app/icon_count.ts";
import { note_count_feature, sample_app_options, sample_app_with_count } from "./app/sample_app.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const settle = () => vi.advanceTimersByTimeAsync(0);

it("shows the count at the start, after a change and each minute, telling the icon only when it moved", async () => {
  let due = 2;
  const show = vi.fn();
  const count = keep_icon_count({ name: "get_due_count", read: async () => due, show });
  await count.refresh();
  expect(show).not.toHaveBeenCalled();

  count.set_shown(true);
  await settle();
  await count.refresh();
  expect(show.mock.calls).toEqual([[2]]);

  due = 3;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(show).toHaveBeenLastCalledWith(3);

  count.stop();
  due = 4;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(show.mock.calls).toEqual([[2], [3], [0]]);
});

it("takes the count off when switched off, even with an answer still on its way", async () => {
  const show = vi.fn();
  let answer: (count: number) => void = () => undefined;
  const count = keep_icon_count({ name: "get_due_count", read: () => new Promise<number>((resolve) => (answer = resolve)), show });
  count.set_shown(true);
  count.set_shown(false);
  answer(5);
  await settle();
  expect(show.mock.calls).toEqual([[0]]);
});

it("keeps the last count while the daemon does not answer, and shows none for an answer that is no number, logged once", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const show = vi.fn();
  const read = vi.fn<() => unknown>().mockResolvedValueOnce(2).mockRejectedValueOnce(new Error("no daemon")).mockResolvedValueOnce([]).mockResolvedValueOnce("many").mockResolvedValueOnce(1.9);
  const count = keep_icon_count({ name: "get_due_count", read, show });
  count.set_shown(true);
  await settle();
  await count.refresh();
  expect(show.mock.calls).toEqual([[2]]);
  await count.refresh();
  await count.refresh();
  expect(show.mock.calls).toEqual([[2], [0]]);
  expect(log.mock.calls).toEqual([[expect.stringContaining("get_due_count")]]);
  await count.refresh();
  expect(show.mock.calls).toEqual([[2], [0], [1]]);
});

it("drops an answer that a later one overtook, and bears an icon that cannot show it", async () => {
  const answers: ((count: number) => void)[] = [];
  const show = vi.fn(() => Promise.reject(new Error("no dock")));
  const count = keep_icon_count({ name: "get_due_count", read: () => new Promise<number>((resolve) => answers.push(resolve)), show });
  count.set_shown(true);
  void count.refresh();
  answers[1]!(7);
  await settle();
  answers[0]!(1);
  await settle();
  expect(show.mock.calls).toEqual([[7]]);
});

it("tries a count again that the icon did not take, however it said so", async () => {
  const show = vi.fn<(count: number) => unknown>()
    .mockImplementationOnce(() => {
      throw new Error("no dock");
    })
    .mockRejectedValueOnce(new Error("no dock"))
    .mockReturnValueOnce(false);
  const count = keep_icon_count({ name: "get_due_count", read: async () => 2, show });
  count.set_shown(true);
  await settle();
  for (let tries = 0; tries < 4; tries++) await count.refresh();
  expect(show.mock.calls).toEqual([[2], [2], [2], [2]]);
});

it("keeps to the later count when an earlier one fails after it", async () => {
  let due = 1;
  let fail_first: (error: Error) => void = () => undefined;
  const show = vi.fn<(count: number) => unknown>().mockImplementationOnce(() => new Promise((_resolve, reject) => (fail_first = reject)));
  const count = keep_icon_count({ name: "get_due_count", read: async () => due, show });
  count.set_shown(true);
  await settle();
  due = 2;
  await count.refresh();
  fail_first(new Error("no dock"));
  await settle();
  await count.refresh();
  expect(show.mock.calls).toEqual([[1], [2]]);
});

it("takes the count off and reads anew when it starts over, dropping an answer from before", async () => {
  const answers: ((count: number) => void)[] = [];
  const show = vi.fn();
  const count = keep_icon_count({ name: "get_due_count", read: () => new Promise<number>((resolve) => answers.push(resolve)), show });
  await count.start_over();
  expect(answers).toHaveLength(0);
  count.set_shown(true);
  answers[0]!(3);
  await settle();
  void count.refresh();
  void count.start_over();
  expect(show.mock.calls).toEqual([[3], [0]]);

  answers[1]!(4);
  await settle();
  answers[2]!(5);
  await settle();
  expect(show.mock.calls).toEqual([[3], [0], [5]]);
});

it("adds the desktop's switch to an app that names its count, and refuses a call that writes or is not there", () => {
  expect(sample_app_with_count.desktop_settings).toMatchObject({ show_icon_count: { default: true } });
  expect(define_app(sample_app_options).desktop_settings ?? {}).not.toHaveProperty("show_icon_count");
  for (const icon_count of ["add_note", "get_nothing"]) expect(() => define_app({ ...sample_app_options, icon_count })).toThrow(icon_count);
});

it("refuses a call that cannot be made without an argument, naming both", () => {
  const with_count = { ...sample_app_options, features: [...sample_app_options.features, note_count_feature] };
  expect(() => define_app({ ...with_count, icon_count: "get_note_count_with" })).toThrow(/get_note_count_with.*without text/);
});
