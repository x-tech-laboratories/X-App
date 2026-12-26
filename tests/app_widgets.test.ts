import { describe, expect, it } from "vitest";

import { check_widgets, widget_of_route, widget_route, type WidgetSpec } from "../src/app/widgets.ts";

const today: WidgetSpec = { id: "today", name: "Due today", sizes: ["medium", "fill"], places: ["sidebar", "glass"] };

const read = (hash: string) => {
  const [path, query] = hash.replace("#/", "").split("?");
  return widget_of_route([today], { parts: path!.split("/"), query: new URLSearchParams(query) });
};

describe("widgets", () => {
  it("reads back the route it makes, at the usual size unless told", () => {
    expect(read(widget_route(today, "glass"))).toEqual({ widget: today, place: "glass", size: "medium" });
    expect(read(widget_route(today, "sidebar", "fill"))).toMatchObject({ place: "sidebar", size: "fill" });
  });

  it("falls back to the first place and size for ones the widget has not, and to nothing for other routes", () => {
    expect(read("#/widget/today?place=lock_screen&size=small")).toMatchObject({ place: "sidebar", size: "medium" });
    expect(read("#/widget/other")).toBeNull();
    expect(read("#/tasks/today")).toBeNull();
  });

  it("refuses a widget on the lock screen that is not marked safe to show there", () => {
    expect(() => check_widgets("X-Sample", [{ ...today, places: ["lock_screen"] }])).toThrow("lock screen");
    expect(() => check_widgets("X-Sample", [{ ...today, places: ["lock_screen"], lock_screen: "safe" }])).not.toThrow();
  });

  it("refuses two widgets of one id, a bad id, and one with no size", () => {
    expect(() => check_widgets("X-Sample", [today, today])).toThrow("twice");
    expect(() => check_widgets("X-Sample", [{ ...today, id: "Due Today" }])).toThrow("needs an id");
    expect(() => check_widgets("X-Sample", [{ ...today, sizes: [] }])).toThrow("at least one size");
  });
});
