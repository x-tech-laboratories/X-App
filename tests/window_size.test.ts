import { describe, expect, it } from "vitest";

import { fit_window_size } from "../src/app/window_size.ts";

describe("fit_window_size", () => {
  it("takes most of the screen's free area", () => {
    expect(fit_window_size({ width: 1600, height: 1000 })).toEqual({ width: 1360, height: 880 });
  });

  it("keeps a most on a large screen", () => {
    expect(fit_window_size({ width: 3840, height: 2160 })).toEqual({ width: 1800, height: 1200 });
  });

  it("keeps a least but never passes a small screen", () => {
    expect(fit_window_size({ width: 800, height: 600 })).toEqual({ width: 800, height: 600 });
    expect(fit_window_size({ width: 1000, height: 700 })).toEqual({ width: 960, height: 640 });
  });
});
