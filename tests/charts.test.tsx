// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { BarChart, ChartFill, DayGrid, Donut, DonutTile, donut_tile_dash, Gauge, gauge_dash, LineChart, Meters, moving_average, ShareBar, Sparkline, squarify, StackedBarChart, Strip, Timeline, Treemap } from "../src/web/react/charts.tsx";

afterEach(cleanup);

const format = (value: number) => `${value} GB`;

// ════════════════════════════════════════════════════════════════════════════
// Line chart
// ════════════════════════════════════════════════════════════════════════════

test("a line chart draws one path per series and a dashed line per limit", () => {
  render(<LineChart title="Store used" format={format} series={[{ label: "tide", color: "red", points: [[0, 1], [60, 2]] }]} limits={[{ label: "Collect at", value: 5, color: "blue" }]} />);

  const chart = screen.getByRole("img", { name: "Store used" });
  expect(chart.querySelectorAll("path")).toHaveLength(1);
  expect(chart.querySelector("line[stroke-dasharray]")!.textContent).toBe("Collect at: 5 GB");
  expect(chart.closest("figure")!.querySelector(".legend")!.textContent).toBe("tide");
});

test("a line chart with one reading says there is not enough history", () => {
  render(<LineChart title="Store used" format={format} series={[{ label: "tide", color: "red", points: [[0, 1], [0, 2]] }]} />);

  expect(screen.getByText("Not enough history yet to draw a trend.")).toBeTruthy();
});

const day = 86400;
const kg = (value: number) => `${value} kg`;
const iso_date = (epoch: number) => new Date(epoch * 1000).toISOString().slice(0, 10);

function ticks(): string[] {
  return [...screen.getByRole("img").querySelectorAll("text.tick")].map((tick) => tick.textContent ?? "");
}

test("a trend chart draws readings as dots, their average as a line and a goal dashed, on a scale fitted to them", () => {
  const weights: [number, number][] = [[0, 80], [day, 81], [2 * day, 79]];
  render(
    <LineChart
      title="Weight"
      format={kg}
      scale="fit"
      format_time={iso_date}
      series={[
        { label: "Readings", color: "var(--series-1)", draw: "dots", points: weights },
        { label: "Average", color: "var(--series-2)", points: moving_average(weights, 7 * day) },
      ]}
      limits={[{ label: "Goal", value: 75, color: "var(--status-success)" }]}
    />,
  );

  const chart = screen.getByRole("img", { name: "Weight" });
  expect([...chart.querySelectorAll("circle title")].map((title) => title.textContent)).toEqual(["1970-01-01: 80 kg", "1970-01-02: 81 kg", "1970-01-03: 79 kg"]);
  expect(chart.querySelector("path title")!.textContent).toBe("Average");
  expect(chart.querySelector("line[stroke-dasharray] title")!.textContent).toBe("Goal: 75 kg");
  // 75 to 81 padded by 15% of the span either way, not down to zero.
  expect(ticks()).toEqual(["81.9 kg", "74.1 kg", "1970-01-01", "1970-01-03"]);
  expect([...chart.closest("figure")!.querySelectorAll(".legend")].map((legend) => legend.textContent)).toEqual(["Readings", "Average", "Goal"]);
});

test("a chart of dots draws a single reading in the middle, with one date and a made-up span", () => {
  render(<LineChart title="Weight" format={kg} scale="fit" format_time={iso_date} series={[{ label: "Readings", color: "red", draw: "dots", points: [[0, 80]] }]} />);

  const dot = screen.getByRole("img").querySelector("circle")!;
  expect(dot.getAttribute("cx")).toBe("328.0");
  expect(ticks()).toEqual(["84 kg", "76 kg", "1970-01-01"]);
});

test("a chart with nothing to draw says its own message", () => {
  render(<LineChart title="Weight" format={kg} empty_message="Nothing to plot yet." series={[{ label: "Readings", color: "red", draw: "dots", points: [] }]} />);

  expect(screen.getByText("Nothing to plot yet.")).toBeTruthy();
});

test("a moving average runs over the window ending on each reading, skipping gaps", () => {
  expect(moving_average([[0, 2], [day, null], [2 * day, 4], [10 * day, 9]], 7 * day)).toEqual([[0, 2], [2 * day, 3], [10 * day, 9]]);
});

// ════════════════════════════════════════════════════════════════════════════
// Bars
// ════════════════════════════════════════════════════════════════════════════

test("a bar chart draws a bar per value with its label and value as its title", () => {
  render(<BarChart title="Freed" format={format} bars={[{ label: "Monday", value: 2, color: "red" }, { label: "Tuesday", value: 4, color: "red" }]} />);

  const titles = [...screen.getByRole("img").querySelectorAll("rect title")].map((title) => title.textContent);
  expect(titles).toEqual(["Monday: 2 GB", "Tuesday: 4 GB"]);
  expect(screen.queryByText("Monday")).toBeNull();
});

test("a bar chart asked for labels names each bar, cut to its width, or only the ends when the bars are narrow", () => {
  const bar = (label: string) => ({ label, value: 1, color: "red" });
  const { rerender } = render(<BarChart title="Freed" format={format} labels bars={[bar("Monday"), bar("Tuesday")]} />);
  expect(screen.getByText("Monday")).toBeTruthy();
  expect(screen.getByText("Tuesday")).toBeTruthy();

  rerender(<BarChart title="Freed" format={format} labels bars={Array.from({ length: 12 }, (_, index) => bar(`a-long-host-name-${index}`))} />);
  expect(screen.getAllByText("a-long…")).toHaveLength(12);

  rerender(<BarChart title="Freed" format={format} labels bars={Array.from({ length: 40 }, (_, index) => bar(`day ${index}`))} />);
  expect(screen.getByText("day 0")).toBeTruthy();
  expect(screen.getByText("day 39")).toBeTruthy();
  expect(screen.queryByText("day 5")).toBeNull();
});

// A stand-in for the browser's ResizeObserver that reports one box for whatever it watches.
function observe_box(width: number, height: number) {
  vi.stubGlobal("ResizeObserver", class {
    readonly report: ResizeObserverCallback;
    constructor(report: ResizeObserverCallback) {
      this.report = report;
    }
    observe(target: Element) {
      this.report([{ target, contentRect: { width, height } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    disconnect() {}
  });
}

test("a chart lays out at the width it is shown at, keeping its own height, so its text stays one size", () => {
  observe_box(320, 90);
  try {
    render(<BarChart title="Store" format={format} bars={[{ label: "tide", value: 2, color: "red" }]} labels />);
    expect(screen.getByRole("img", { name: "Store" }).getAttribute("viewBox")).toBe("0 0 320 160");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("a chart that fills its box takes the box's height too, but never so little it is squeezed flat", () => {
  observe_box(480, 300);
  try {
    render(<ChartFill><StackedBarChart title="Runs" format={format} legend={[]} stacks={[{ label: "Mon", parts: [{ label: "ok", value: 1, color: "green" }] }]} /></ChartFill>);
    expect(screen.getByRole("img", { name: /Runs/ }).getAttribute("viewBox")).toBe("0 0 480 300");
    cleanup();
    observe_box(480, 40);
    render(<ChartFill><LineChart title="Trend" format={format} series={[{ label: "a", color: "red", points: [[0, 1], [60, 2]] }]} /></ChartFill>);
    expect(screen.getByRole("img", { name: "Trend" }).getAttribute("viewBox")).toBe("0 0 480 120");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("stacked bars skip empty parts and say when nothing ran", () => {
  const { rerender } = render(<StackedBarChart title="Jobs" format={String} legend={[]} stacks={[{ label: "9:00", parts: [{ label: "ok", value: 2, color: "green" }, { label: "failed", value: 0, color: "red" }] }]} />);

  expect(screen.getByRole("img").querySelectorAll("rect")).toHaveLength(1);
  rerender(<StackedBarChart title="Jobs" format={String} legend={[]} stacks={[{ label: "9:00", parts: [] }]} />);
  expect(screen.getByText("Nothing ran in this period.")).toBeTruthy();
});

// ════════════════════════════════════════════════════════════════════════════
// Meters, donut, timeline, sparkline and strip
// ════════════════════════════════════════════════════════════════════════════

test("a meter fills to its percent, with its ticks and a link", () => {
  render(<Meters message="None" rows={[{ label: "tide", href: "#/tide", value_text: "62%", percent: 62, color: "red", marks: [80], title: null }]} />);

  const meter = screen.getByRole("meter", { name: "tide" });
  expect(meter.getAttribute("aria-valuenow")).toBe("62");
  expect((meter.querySelector(".meter-fill") as HTMLElement).style.width).toBe("62%");
  expect((meter.querySelector(".meter-mark") as HTMLElement).style.left).toBe("80%");
  expect(screen.getByRole("link", { name: "tide" }).getAttribute("href")).toBe("#/tide");
});

test("a donut draws its parts and their shares in its legend", () => {
  render(<Donut title="Hosts" center="4" center_label="hosts" message="None" parts={[{ label: "In sync", value: 3, color: "green" }, { label: "Behind", value: 1, color: "orange" }]} />);

  expect(screen.getByRole("img", { name: "Hosts: 4 hosts" }).querySelectorAll("g circle")).toHaveLength(2);
  expect(screen.getByText("3 · 75%")).toBeTruthy();
});

test("a timeline draws spans and ticks in their lanes", () => {
  render(<Timeline title="Jobs" from={0} to={86400} legend={[]} message="None" rows={[{ label: "tide", href: null, marks: [{ start: 100, end: 900, color: "green", title: "Build" }, { start: 2000, end: null, color: "red", title: "Reboot" }] }]} />);

  const marks = [...screen.getByRole("img").querySelectorAll("rect")];
  expect(marks.map((mark) => mark.getAttribute("height"))).toEqual(["10", "14"]);
});

test("a sparkline needs two readings to draw", () => {
  const { container, rerender } = render(<Sparkline label="Disk" points={[[0, 10]]} top={100} color="red" />);

  expect(container.querySelectorAll("path")).toHaveLength(0);
  rerender(<Sparkline label="Disk" points={[[0, 10], [60, 20]]} top={100} color="red" />);
  expect(container.querySelectorAll("path")).toHaveLength(2);
});

test("a fitted sparkline spreads a small change over its height, where one from zero stays flat", () => {
  const heights = (scale: "zero" | "fit") => {
    const { container, unmount } = render(<Sparkline label="Weight" points={[[0, 80], [60, 81]]} top={0} color="red" scale={scale} />);
    const line = container.querySelectorAll("path")[1]!.getAttribute("d")!;
    unmount();
    return [...line.matchAll(/,([\d.]+)/g)].map((match) => Number(match[1]));
  };

  const [from_zero_start, from_zero_end] = heights("zero");
  expect(from_zero_start! - from_zero_end!).toBeLessThan(1);
  const [fitted_start, fitted_end] = heights("fit");
  expect(fitted_start! - fitted_end!).toBeGreaterThan(20);
});

test("a strip colors each cell by its verdict", () => {
  const { container } = render(<Strip title="Builds" cells={[{ label: "1", ok: true }, { label: "2", ok: false }, { label: "3", ok: null }]} />);

  expect([...container.querySelectorAll(".cell")].map((cell) => cell.className)).toEqual(["cell cell-pass", "cell cell-fail", "cell cell-none"]);
});

test("a day grid gives each row one cell per day, named by row, day and what it held", () => {
  render(
    <DayGrid title="Last 3 days" days={["1 Dec", "2 Dec", "3 Dec"]} message="Nothing yet."
      rows={[
        { label: "home", href: "#/home", cells: [{ state: "pass", title: "1 archive" }, { state: "fail", title: "1 failed run" }, { state: "none", title: "" }] },
        { label: "media", href: null, cells: [{ state: "warn", title: "1 archive, 1 failed run" }] },
      ]} />,
  );

  expect(screen.getByRole("link", { name: "home" }).getAttribute("href")).toBe("#/home");
  expect(screen.getByLabelText("home, 1 Dec: 1 archive").className).toBe("cell cell-pass");
  expect(screen.getByLabelText("home, 2 Dec: 1 failed run").className).toBe("cell cell-fail");
  expect(screen.getByLabelText("home, 3 Dec").className).toBe("cell cell-none");
  expect(screen.getByLabelText("media, 1 Dec: 1 archive, 1 failed run").className).toBe("cell cell-warn");
  // A row with fewer cells than days shows the missing days empty.
  expect(screen.getByLabelText("media, 3 Dec").className).toBe("cell cell-none");
  expect(screen.getByText("2 Dec")).toBeTruthy();
});

test("a day grid with no rows says so", () => {
  render(<DayGrid title="Last 30 days" days={["1 Dec"]} rows={[]} message="No repositories yet." />);

  expect(screen.getByText("No repositories yet.")).toBeTruthy();
});

// ════════════════════════════════════════════════════════════════════════════
// Gauge, share bar and treemap
// ════════════════════════════════════════════════════════════════════════════

test("a gauge prints its value and says how full it is", () => {
  render(<Gauge label="CPU" value_text="78.0%" percent={78} color="var(--status-warning)" caption="8 cores" />);
  expect(screen.getByText("CPU")).toBeTruthy();
  expect(screen.getByText("78.0%")).toBeTruthy();
  expect(screen.getByText("8 cores")).toBeTruthy();
  expect(screen.getByRole("meter", { name: "CPU" }).getAttribute("aria-valuenow")).toBe("78");
});

test("a gauge with an href is a link to it", () => {
  render(<Gauge label="CPU" value_text="78.0%" percent={78} color="var(--status-warning)" href="#/cpu" />);
  expect(screen.getByRole("link").getAttribute("href")).toBe("#/cpu");
  expect(screen.getByRole("meter", { name: "CPU" })).toBeTruthy();
});

test("a gauge draws no arc when empty, and caps a full one", () => {
  expect(gauge_dash(0)).toBeNull();
  expect(gauge_dash(50)).toMatch(/^\d+\.\d\d 999$/);
  expect(gauge_dash(150)).toBe(gauge_dash(100));
});

test("a donut tile prints its value and caption in the ring and says how full it is", () => {
  render(<DonutTile label="Energy today" value_text="1,800" caption="of 2,200 kcal" percent={82} color="var(--accent)" />);
  expect(screen.getByText("Energy today")).toBeTruthy();
  expect(screen.getByText("1,800")).toBeTruthy();
  expect(screen.getByText("of 2,200 kcal")).toBeTruthy();
  expect(screen.getByRole("meter", { name: "Energy today" }).getAttribute("aria-valuenow")).toBe("82");
  expect(screen.queryByRole("link")).toBeNull();
});

test("a donut tile with an href is a link to it", () => {
  render(<DonutTile label="Protein" value_text="95" percent={60} color="var(--accent)" href="#/diet" />);
  expect(screen.getByRole("link").getAttribute("href")).toBe("#/diet");
});

test("a donut tile draws no fill when empty, and caps a full one at the whole ring", () => {
  expect(donut_tile_dash(0)).toBeNull();
  expect(donut_tile_dash(150)).toBe(donut_tile_dash(100));
  const [fill, gap] = donut_tile_dash(100)!.split(" ");
  expect(fill).toBe(gap);
});

test("a share bar prints every part's value in its legend, or only the names", () => {
  const parts = [{ label: "Allowed", value_text: "3", percent: 75, color: "var(--series-1)" }, { label: "Blocked", value_text: "1", percent: 25, color: "var(--status-warning)" }];
  render(<ShareBar label="Queries" parts={parts} />);
  expect(screen.getByText("Allowed 3")).toBeTruthy();
  expect(screen.getByRole("img", { name: "Queries: Allowed 3, Blocked 1" })).toBeTruthy();
  cleanup();
  render(<ShareBar label="Queries" parts={parts} show_values={false} />);
  expect(screen.getByText("Blocked")).toBeTruthy();
});

test("squarify fills its box with areas in proportion, largest first, leaving out empty tiles", () => {
  const placed = squarify([{ name: "a", value: 1 }, { name: "b", value: 3 }]);
  expect(placed.map((tile) => tile.tile.name)).toEqual(["b", "a"]);
  expect(placed[0]!.width * placed[0]!.height).toBeCloseTo(7500);
  expect(placed[1]!.width * placed[1]!.height).toBeCloseTo(2500);
  expect(squarify([{ value: 0 }])).toEqual([]);
});

test("a treemap hands back the clicked tile and marks the selected one", () => {
  const picked = vi.fn();
  render(<Treemap label="Monitors by type" selected="ZFS" on_select={picked} tiles={[{ name: "CPU", value: 4, color: "var(--status-danger)" }, { name: "ZFS", value: 1, color: "var(--status-success)" }]} />);
  fireEvent.click(screen.getByRole("button", { name: /CPU/ }));
  expect(picked).toHaveBeenCalledWith(expect.objectContaining({ name: "CPU" }));
  expect(screen.getByRole("button", { name: /ZFS/ }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("group", { name: "Monitors by type" })).toBeTruthy();
});
