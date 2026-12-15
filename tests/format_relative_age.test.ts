import { expect, it } from "vitest";
import { age_of_relative } from "../src/web/format.ts";

it("reads relative times back into ages in seconds", () => {
  expect(age_of_relative("9 hours ago")).toBe(9 * 3600);
  expect(age_of_relative("1 hour ago")).toBe(3600);
  expect(age_of_relative("Streamed 3 weeks ago")).toBe(3 * 604_800);
  expect(age_of_relative("a month ago")).toBe(2_629_746);
  expect(age_of_relative("2 years ago")).toBe(2 * 31_557_600);
  expect(age_of_relative("3 wk. ago")).toBe(3 * 604_800);
  expect(age_of_relative("5 min. ago")).toBe(300);
  expect(age_of_relative("10 sec. ago")).toBe(10);
  expect(age_of_relative("4 mo. ago")).toBe(4 * 2_629_746);
  expect(age_of_relative("yesterday")).toBe(86_400);
  expect(age_of_relative("last week")).toBe(604_800);
  expect(age_of_relative("just now")).toBe(0);
  expect(age_of_relative("in 2 days")).toBe(-2 * 86_400);
});

it("gives undefined for text it cannot read", () => {
  expect(age_of_relative("")).toBeUndefined();
  expect(age_of_relative("Premiere soon")).toBeUndefined();
  expect(age_of_relative("12 views")).toBeUndefined();
  expect(age_of_relative("3 bananas ago")).toBeUndefined();
});
