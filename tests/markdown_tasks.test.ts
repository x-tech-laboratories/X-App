import { expect, test } from "vitest";

import { set_task, task_marks } from "../src/web/markdown_text.ts";

test("task lines are found in lists of every sort, but not in fenced code or plain text", () => {
  const text = "- [ ] a\n  1. [x] b\n* [X] c \n[ ] no\n```\n- [ ] code\n```\n~~~~\n```\n- [ ] code\n~~~~\n- [ ] d";
  expect(task_marks(text).map((mark) => mark.label)).toEqual(["a", "b", "c", "d"]);
  expect(task_marks(text).map((mark) => text[mark.at])).toEqual([" ", "x", "X", " "]);
});

test("one task is ticked or not, leaving the rest of the text as it was", () => {
  const text = "- [ ] a\n- [ ] a\n- [x] b";
  expect(set_task(text, 1, "a", true)).toBe("- [ ] a\n- [x] a\n- [x] b");
  expect(set_task(text, 0, "b", false)).toBe("- [ ] a\n- [ ] a\n- [ ] b");
  // Two are alike and neither is at its place, so there is no telling which was meant.
  expect(set_task(text, 2, "a", true)).toBeNull();
  expect(set_task(text, 0, "gone", true)).toBeNull();

  it("reads a long line of markers at once, and lines ended as on Windows", () => {
    const started = Date.now();
    expect(task_marks(`*${"\t\t*".repeat(5000)}`)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(task_marks("- [ ]  Milk \r\n1. - [x] Eggs\r\n").map((mark) => mark.label)).toEqual(["Milk", "Eggs"]);
  });
});
