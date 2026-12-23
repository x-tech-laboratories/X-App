import { describe, expect, it } from "vitest";

import { metric_family_items, scan_metric_family } from "../src/metric_family.ts";

const records = [
  { metric_name: "fs_root_used_pct", value: 40 },
  { metric_name: "fs_home_used_pct", value: 70 },
  { metric_name: "fs_root_free_gb", value: 12 },
  { metric_name: "fs_root_used_pct", value: 41 },
  { metric_name: "fs_total_used_pct", value: 55 },
  { metric_name: "load_1m", value: 0.5 },
];

describe("metric families", () => {
  it("finds a family by prefix and suffix, the latest value under each key, and leaves excluded names out", () => {
    expect(scan_metric_family(records, "fs_", "_used_pct", new Set(["fs_total_used_pct"]))).toEqual(new Map([["root", 41], ["home", 70]]));
    expect(scan_metric_family(records, "", "_gb")).toEqual(new Map([["fs_root_free", 12]]));
  });

  it("makes one item per key, sorted, merging several families into fields", () => {
    expect(metric_family_items(records, { metrics_prefix: "fs_", metrics_suffix: "_used_pct", metrics_exclude: ["fs_total_used_pct"] })).toEqual([{ key: "home", value: 70 }, { key: "root", value: 41 }]);
    expect(metric_family_items(records, { fields: [{ name: "used", prefix: "fs_", suffix: "_used_pct" }, { name: "free", prefix: "fs_", suffix: "_free_gb" }] })).toEqual([
      { key: "home", used: 70 },
      { key: "root", used: 41, free: 12 },
      { key: "total", used: 55 },
    ]);
  });
});
