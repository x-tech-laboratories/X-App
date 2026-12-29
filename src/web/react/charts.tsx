// Small SVG charts: lines or dots over time with a moving average, bars, meters, a donut, a timeline, sparklines, a pass/fail strip, a day grid, a gauge ring, a donut tile, a share bar and a treemap, colored from Halon's tokens.

import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { Card } from "./layout.tsx";

export interface Series {
  label: string;
  // A CSS color, normally one of Halon's --series-* tokens.
  color: string;
  points: [epoch: number, value: number | null][];
  // Each reading as a dot rather than readings joined by a line, such as weigh-ins under their average; a line unless told.
  draw?: "line" | "dots";
}

export interface Bar {
  label: string;
  value: number;
  color: string;
}

// A level the readings should stay under, drawn as a dashed line across the chart.
export interface Limit {
  label: string;
  value: number;
  color: string;
}

export interface Meter {
  label: string;
  href: string | null;
  value_text: string;
  // How full the meter is, 0 to 100.
  percent: number;
  color: string;
  // Ticks along the meter, as percentages, such as where it starts warning.
  marks: number[];
  title: string | null;
  // A second, lighter fill drawn under the first, such as a repository's original size beneath what it stores.
  behind?: { percent: number; color: string };
}

// One row of a timeline: spans that ran from start to end, and instants drawn as ticks where end is null.
export interface TimelineRow {
  label: string;
  href: string | null;
  marks: { start: number; end: number | null; color: string; title: string }[];
}

export interface Cell {
  label: string;
  ok: boolean | null;
}

type Legend = [label: string, color: string][];

// The size a line or bar chart lays out at before it is measured, and its height when it does not fill a box.
const default_width = 600;
const default_height = 160;
// The least height a chart filling a box takes, so a box with no height of its own does not squeeze it flat.
const least_fill_height = 120;
const margin = { left: 64, right: 8, top: 8, bottom: 20 };

interface PlotSize {
  width: number;
  height: number;
}

// Whether a chart fills the height of the box it sits in, such as a dashboard card, rather than keeping its own.
const ChartFillContext = createContext(false);

export function ChartFill({ children }: { children: ReactNode }) {
  return <ChartFillContext.Provider value>{children}</ChartFillContext.Provider>;
}

// The size a chart is drawn at on the page, so it lays out in the page's own pixels and its text stays the size the
// stylesheet gives it however wide or tall the chart is shown. Until measured, or where nothing can measure it, the
// default size.
function use_plot_size(): [RefObject<SVGSVGElement | null>, PlotSize] {
  const fill = useContext(ChartFillContext);
  const plot = useRef<SVGSVGElement>(null);
  const [size, set_size] = useState<PlotSize>({ width: default_width, height: default_height });
  useLayoutEffect(() => {
    const svg = plot.current;
    if (svg === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.contentRect;
      if (box === undefined || box.width < 1) return;
      const width = Math.round(box.width);
      const height = fill ? Math.max(least_fill_height, Math.round(box.height)) : default_height;
      set_size((last) => (last.width === width && last.height === height ? last : { width, height }));
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, [fill]);
  return [plot, size];
}

// ── Line chart ───────────────────────────────────────────────────────────────

interface LineChartProps {
  title: string;
  series: Series[];
  format: (value: number) => string;
  limits?: Limit[];
  // "zero" starts the scale at zero; "fit" pads it around the readings and limits, so a slow change such as a kilo a
  // month still shows, staying at or above zero while every value does.
  scale?: "zero" | "fit";
  // The dates under the chart and on each dot, from epoch seconds; the local date unless told.
  format_time?: (epoch: number) => string;
  // Said when there is nothing to draw: no line with two readings at different times, and no dot.
  empty_message?: string;
}

// Readings over time, a line per series or a dot per reading, with a dashed line per limit such as a goal; dots alone
// draw from a single reading, placed in the middle.
export function LineChart({ title, series, format, limits = [], scale = "zero", format_time = local_date, empty_message = "Not enough history yet to draw a trend." }: LineChartProps) {
  const [plot, { width, height }] = use_plot_size();
  const readings = (line: Series) => line.points.filter(([, value]) => value !== null) as [number, number][];
  const points = series.flatMap(readings);
  // A line needs two readings at different times; dots need one.
  const drawable = series.some((line) => (line.draw === "dots" ? readings(line).length >= 1 : new Set(readings(line).map(([epoch]) => epoch)).size >= 2));
  if (!drawable) return <EmptyChart title={title} message={empty_message} />;

  const epochs = points.map(([epoch]) => epoch);
  const values = [...points.map(([, value]) => value), ...limits.map((limit) => limit.value)];
  const [first, last] = [Math.min(...epochs), Math.max(...epochs)];
  const [low, high, ticks] = value_range(values, scale);
  const inner_width = width - margin.left - margin.right;
  const x = (epoch: number) => margin.left + (last === first ? inner_width / 2 : (epoch - first) / (last - first) * inner_width);
  const y = (value: number) => height - margin.bottom - (value - low) / (high - low) * (height - margin.top - margin.bottom);

  return (
    <Figure title={title} legend={[...series, ...limits].map((item): [string, string] => [item.label, item.color])}>
      <svg ref={plot} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title}>
        <AxisLines width={width} height={height} />
        <Tick x={margin.left - 6} y={y(ticks[1])} text={format(ticks[1])} anchor="end" />
        <Tick x={margin.left - 6} y={height - margin.bottom} text={format(ticks[0])} anchor="end" />
        <Tick x={margin.left} y={height - 4} text={format_time(first)} anchor="start" />
        {last > first && <Tick x={width - margin.right} y={height - 4} text={format_time(last)} anchor="end" />}
        {limits.map((limit) => (
          <line key={limit.label} x1={margin.left} y1={y(limit.value).toFixed(1)} x2={width - margin.right} y2={y(limit.value).toFixed(1)} stroke={limit.color} strokeWidth={2} strokeDasharray="6 4">
            <title>{`${limit.label}: ${format(limit.value)}`}</title>
          </line>
        ))}
        {series.filter((line) => line.draw !== "dots").map((line) => {
          const path = readings(line).map(([epoch, value], index) => `${index === 0 ? "M" : "L"}${x(epoch).toFixed(1)},${y(value).toFixed(1)}`).join("");
          return <path key={line.label} d={path} fill="none" stroke={line.color} strokeWidth={2}><title>{line.label}</title></path>;
        })}
        {series.filter((line) => line.draw === "dots").map((line) => (
          <g key={line.label} fill={line.color}>
            {readings(line).map(([epoch, value], index) => (
              <circle key={index} cx={x(epoch).toFixed(1)} cy={y(value).toFixed(1)} r={3.5}>
                <title>{`${format_time(epoch)}: ${format(value)}`}</title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
    </Figure>
  );
}

// The bottom and top of the scale, and the values ticked at them.
function value_range(values: number[], scale: "zero" | "fit"): [low: number, high: number, ticks: [number, number]] {
  const [lowest, highest] = [Math.min(...values), Math.max(...values)];
  if (scale === "zero") return [0, highest * 1.05 || 1, [0, highest]];
  // Readings that never move have no span to scale by, so one is made up.
  const pad = (highest - lowest) * 0.15 || Math.max(Math.abs(highest) * 0.05, 1);
  const low = lowest >= 0 ? Math.max(0, lowest - pad) : lowest - pad;
  return [low, highest + pad, [low, highest + pad]];
}

function local_date(epoch: number): string {
  return new Date(epoch * 1000).toLocaleDateString();
}

// Each reading's average over the readings in the window of seconds ending on it, so swings such as water weight
// smooth into a trend; readings are in time order and null ones are skipped.
export function moving_average(points: Series["points"], window_seconds: number): [epoch: number, value: number][] {
  const readings = points.filter(([, value]) => value !== null) as [number, number][];
  return readings.map(([epoch]) => {
    const window = readings.filter(([other]) => other > epoch - window_seconds && other <= epoch);
    return [epoch, window.reduce((sum, [, value]) => sum + value, 0) / window.length];
  });
}

// ── Bar chart ────────────────────────────────────────────────────────────────

interface BarChartProps {
  title: string;
  bars: Bar[];
  format: (value: number) => string;
  // Names each bar under it, cut short to its width, or only the first and last when the bars are too narrow to name.
  labels?: boolean;
}

// The narrowest bar slot that still gets its own name under it.
const narrowest_named_bar = 30;

// How wide one letter of a tick runs in the chart's own units, near enough to cut a label to its bar.
const tick_letter_width = 5.5;

// A label cut to the letters that fit a width, ending in an ellipsis when cut.
export function fitted_label(label: string, room: number): string {
  const letters = Math.max(1, Math.floor(room / tick_letter_width));
  return label.length <= letters ? label : `${label.slice(0, Math.max(1, letters - 1))}…`;
}

export function BarChart({ title, bars, format, labels = false }: BarChartProps) {
  const [plot, { width, height }] = use_plot_size();
  if (bars.length === 0) return <EmptyChart title={title} message="Nothing to show yet." />;
  const top = Math.max(...bars.map((bar) => bar.value)) || 1;
  const slot = (width - margin.left - margin.right) / bars.length;
  const y = (value: number) => height - margin.bottom - value / top * (height - margin.top - margin.bottom);
  const named = labels && slot >= narrowest_named_bar;

  return (
    <Figure title={title} legend={[]}>
      <svg ref={plot} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title}>
        <AxisLines width={width} height={height} />
        <Tick x={margin.left - 6} y={y(top)} text={format(top)} anchor="end" />
        <Tick x={margin.left - 6} y={height - margin.bottom} text={format(0)} anchor="end" />
        {named && bars.map((bar, index) => <Tick key={index} x={margin.left + (index + 0.5) * slot} y={height - 4} text={fitted_label(bar.label, slot - 4)} anchor="middle" />)}
        {labels && !named && <Tick x={margin.left} y={height - 4} text={bars[0]!.label} anchor="start" />}
        {labels && !named && bars.length > 1 && <Tick x={width - margin.right} y={height - 4} text={bars[bars.length - 1]!.label} anchor="end" />}
        {bars.map((bar, index) => (
          <rect
            key={index}
            x={(margin.left + index * slot + slot * 0.15).toFixed(1)}
            y={y(bar.value).toFixed(1)}
            width={Math.max(1, slot * 0.7).toFixed(1)}
            height={Math.max(1, height - margin.bottom - y(bar.value)).toFixed(1)}
            fill={bar.color}
          >
            <title>{`${bar.label}: ${format(bar.value)}`}</title>
          </rect>
        ))}
      </svg>
    </Figure>
  );
}

// ── Stacked bar chart ────────────────────────────────────────────────────────

export interface Stack {
  label: string;
  parts: Bar[];
}

interface StackedBarChartProps {
  title: string;
  stacks: Stack[];
  legend: Legend;
  format: (value: number) => string;
}

// One bar per bucket, its parts stacked in order, such as the runs of each hour by outcome.
export function StackedBarChart({ title, stacks, legend, format }: StackedBarChartProps) {
  const [plot, { width, height }] = use_plot_size();
  const totals = stacks.map((stack) => stack.parts.reduce((sum, part) => sum + part.value, 0));
  if (totals.every((total) => total === 0)) return <EmptyChart title={title} message="Nothing ran in this period." />;
  const top = Math.max(...totals);
  const slot = (width - margin.left - margin.right) / stacks.length;
  const scale = (value: number) => value / top * (height - margin.top - margin.bottom);

  const rects = stacks.flatMap((stack, index) => {
    let base = height - margin.bottom;
    return stack.parts.filter((part) => part.value > 0).map((part) => {
      const tall = scale(part.value);
      base -= tall;
      return (
        <rect
          key={`${index}-${part.label}`}
          x={(margin.left + index * slot + slot * 0.15).toFixed(1)}
          y={base.toFixed(1)}
          width={Math.max(1, slot * 0.7).toFixed(1)}
          height={Math.max(1, tall).toFixed(1)}
          fill={part.color}
        >
          <title>{`${stack.label}: ${format(part.value)} ${part.label}`}</title>
        </rect>
      );
    });
  });

  return (
    <Figure title={title} legend={legend}>
      <svg ref={plot} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}, ${format(totals.reduce((sum, total) => sum + total, 0))} in all`}>
        <AxisLines width={width} height={height} />
        <Tick x={margin.left - 6} y={height - margin.bottom - scale(top)} text={format(top)} anchor="end" />
        <Tick x={margin.left - 6} y={height - margin.bottom} text={format(0)} anchor="end" />
        <Tick x={margin.left} y={height - 4} text={stacks[0].label} anchor="start" />
        <Tick x={width - margin.right} y={height - 4} text={stacks[stacks.length - 1].label} anchor="end" />
        {rects}
      </svg>
    </Figure>
  );
}

// ── Meters ───────────────────────────────────────────────────────────────────

// One labeled bar per row with its value beside the label, such as the time since each repository's last backup.
export function Meters({ rows, message }: { rows: Meter[]; message: string }) {
  if (rows.length === 0) return <p className="muted">{message}</p>;
  return (
    <ul className="meters">
      {rows.map((row, index) => (
        <li key={index} title={row.title ?? undefined}>
          <div className="meter-head">
            {row.href ? <a href={row.href}>{row.label}</a> : <span>{row.label}</span>}
            <span className="meter-value">{row.value_text}</span>
          </div>
          <div className="meter" role="meter" aria-label={row.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(row.percent)} aria-valuetext={row.value_text}>
            {row.behind && <span className="meter-fill meter-behind" style={{ width: `${row.behind.percent.toFixed(1)}%`, backgroundColor: row.behind.color }} />}
            <span className="meter-fill" style={{ width: `${row.percent.toFixed(1)}%`, backgroundColor: row.color }} />
            {row.marks.map((mark) => <span key={mark} className="meter-mark" style={{ left: `${mark.toFixed(1)}%` }} />)}
          </div>
        </li>
      ))}
    </ul>
  );
}

// ── Donut ────────────────────────────────────────────────────────────────────

const donut_size = 120;
const donut_radius = 46;
const donut_stroke = 16;

interface DonutProps {
  title: string;
  parts: Bar[];
  center: string;
  center_label: string;
  message: string;
  // A part's value as text in the legend, the plain number unless given.
  format?: (value: number) => string;
}

// Parts of one whole as a ring, its headline figure in the middle and each part's count in the legend.
export function Donut({ title, parts, center, center_label, message, format = String }: DonutProps) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  if (total === 0) return <EmptyChart title={title} message={message} />;
  const circumference = 2 * Math.PI * donut_radius;
  const middle = donut_size / 2;
  let offset = 0;
  const arcs = parts.filter((part) => part.value > 0).map((part) => {
    const length = part.value / total * circumference;
    const start = offset;
    offset += length;
    // A hair short of its share leaves a gap between neighbours; the ring is turned so the first part starts at the top.
    return (
      <circle
        key={part.label}
        cx={middle}
        cy={middle}
        r={donut_radius}
        fill="none"
        stroke={part.color}
        strokeWidth={donut_stroke}
        strokeDasharray={`${Math.max(0.5, length - 1.5).toFixed(2)} ${circumference.toFixed(2)}`}
        strokeDashoffset={(-start).toFixed(2)}
      >
        <title>{`${part.label}: ${format(part.value)}`}</title>
      </circle>
    );
  });

  return (
    <figure className="chart donut">
      <figcaption>{title}</figcaption>
      <div className="donut-body">
        <svg viewBox={`0 0 ${donut_size} ${donut_size}`} role="img" aria-label={`${title}: ${center} ${center_label}`}>
          <circle cx={middle} cy={middle} r={donut_radius} fill="none" className="donut-track" strokeWidth={donut_stroke} />
          <g transform={`rotate(-90 ${middle} ${middle})`}>{arcs}</g>
          <text x={middle} y={middle - 4} textAnchor="middle" className="donut-value">{center}</text>
          <text x={middle} y={middle + 14} textAnchor="middle" className="tick">{center_label}</text>
        </svg>
        <ul className="donut-legend">
          {parts.map((part) => (
            <li key={part.label}>
              <span className="legend" style={swatch(part.color)}>{part.label}</span>
              <span className="meter-value">{`${format(part.value)} · ${Math.round(part.value / total * 100)}%`}</span>
            </li>
          ))}
        </ul>
      </div>
    </figure>
  );
}

// ── Timeline ─────────────────────────────────────────────────────────────────

// Wider than the other charts, since it spans a whole panel and its text should stay at their size.
const timeline_width = 1100;
const timeline_label_width = 150;
const timeline_row_height = 22;

interface TimelineProps {
  title: string;
  rows: TimelineRow[];
  from: number;
  to: number;
  legend: Legend;
  message: string;
}

// One lane per row between two instants, with the spans and ticks of each and the day boundaries marked.
export function Timeline({ title, rows, from, to, legend, message }: TimelineProps) {
  if (rows.every((row) => row.marks.length === 0)) return <EmptyChart title={title} message={message} />;
  const lanes_top = margin.top;
  const chart_height = lanes_top + rows.length * timeline_row_height + margin.bottom;
  const x = (epoch: number) => timeline_label_width + Math.min(1, Math.max(0, (epoch - from) / (to - from))) * (timeline_width - timeline_label_width - margin.right);

  const days: number[] = [];
  const first_day = new Date(from * 1000);
  first_day.setHours(24, 0, 0, 0);
  for (let day = first_day.getTime() / 1000; day < to; day += 86400) days.push(day);

  return (
    <Figure title={title} legend={legend}>
      <svg viewBox={`0 0 ${timeline_width} ${chart_height}`} role="img" aria-label={title}>
        {days.map((day) => <line key={day} x1={x(day).toFixed(1)} y1={lanes_top} x2={x(day).toFixed(1)} y2={chart_height - margin.bottom} className="axis" />)}
        {rows.map((row, index) => {
          const middle = lanes_top + index * timeline_row_height + timeline_row_height / 2;
          const name = row.label.length > 22 ? `${row.label.slice(0, 21)}…` : row.label;
          const text = <text x={timeline_label_width - 8} y={middle.toFixed(1)} textAnchor="end" dominantBaseline="middle" className="lane-label">{name}</text>;
          return (
            <g key={index}>
              {row.href ? <a href={row.href}>{text}<title>{row.label}</title></a> : text}
              <line x1={timeline_label_width} y1={middle.toFixed(1)} x2={timeline_width - margin.right} y2={middle.toFixed(1)} className="lane" />
              {row.marks.map((mark, mark_index) => {
                const left = x(mark.start);
                const span = mark.end === null ? 2 : Math.max(3, x(mark.end) - left);
                const tall = mark.end === null ? 14 : 10;
                return (
                  <rect key={mark_index} x={(left - (mark.end === null ? 1 : 0)).toFixed(1)} y={(middle - tall / 2).toFixed(1)} width={span.toFixed(1)} height={tall} rx={1} fill={mark.color}>
                    <title>{mark.title}</title>
                  </rect>
                );
              })}
            </g>
          );
        })}
        <Tick x={timeline_label_width} y={chart_height - 4} text={new Date(from * 1000).toLocaleDateString()} anchor="start" />
        <Tick x={timeline_width - margin.right} y={chart_height - 4} text="now" anchor="end" />
      </svg>
    </Figure>
  );
}

// ── Sparkline ────────────────────────────────────────────────────────────────

const sparkline_width = 120;
const sparkline_height = 28;

interface SparklineProps {
  label: string;
  points: [epoch: number, value: number][];
  top: number;
  color: string;
  // "zero" scales from zero to top; "fit" from just under the lowest reading to just over the highest, ignoring top, so
  // a slow change such as a kilo a month still shows.
  scale?: "zero" | "fit";
}

// A small line of readings over time with no axes, scaled from zero to top or the highest reading if that is higher,
// or fitted to the readings.
export function Sparkline({ label, points, top, color, scale = "zero" }: SparklineProps) {
  const frame = { viewBox: `0 0 ${sparkline_width} ${sparkline_height}`, className: "sparkline", role: "img" as const, "aria-label": label };
  if (points.length < 2) return <svg {...frame} />;
  const [first, last] = [points[0][0], points.at(-1)![0]];
  const [low, high] = sparkline_range(points.map(([, value]) => value), top, scale);
  const x = (epoch: number) => (epoch - first) / Math.max(1, last - first) * sparkline_width;
  const y = (value: number) => sparkline_height - 2 - (value - low) / (high - low) * (sparkline_height - 4);
  const path = points.map(([epoch, value], index) => `${index === 0 ? "M" : "L"}${x(epoch).toFixed(1)},${y(value).toFixed(1)}`).join("");
  return (
    <svg {...frame}>
      <path d={`${path}L${sparkline_width},${sparkline_height}L0,${sparkline_height}Z`} fill={color} opacity={0.15} />
      <path d={path} fill="none" stroke={color} strokeWidth={1.5} />
      <title>{label}</title>
    </svg>
  );
}

// The bottom and top of a sparkline's scale; a fitted one leaves a tenth of the span below, and readings that never move
// sit halfway up.
function sparkline_range(values: number[], top: number, scale: "zero" | "fit"): [low: number, high: number] {
  const [lowest, highest] = [Math.min(...values), Math.max(...values)];
  if (scale === "zero") return [0, Math.max(top, highest) || 1];
  const span = highest - lowest;
  return span > 0 ? [lowest - span * 0.1, highest] : [lowest - 1, lowest + 1];
}

// ── Strip ────────────────────────────────────────────────────────────────────

// One cell per reading, green for a pass, red for a failure and grey for no verdict.
export function Strip({ title, cells }: { title: string; cells: Cell[] }) {
  if (cells.length === 0) return <EmptyChart title={title} message="No readings yet." />;
  return (
    <figure className="chart">
      <figcaption>{title}</figcaption>
      <div className="strip">
        {cells.map((cell, index) => (
          <span key={index} className={`cell cell-${cell.ok === null ? "none" : cell.ok ? "pass" : "fail"}`} title={`${cell.label}: ${cell.ok === null ? "no verdict" : cell.ok ? "pass" : "fail"}`} />
        ))}
      </div>
    </figure>
  );
}

// ── Day grid ─────────────────────────────────────────────────────────────────

export type DayState = "pass" | "warn" | "fail" | "none";

export interface DayCell {
  state: DayState;
  // What the day held, shown on hover, such as "2 archives, 1 failed run".
  title: string;
}

export interface DayRow {
  label: string;
  href: string | null;
  // One cell per day, in the order of the grid's days.
  cells: DayCell[];
}

// One row per item and one cell per day, oldest on the left, such as each repository's backups over the last 30 days;
// the axis names the first, middle and last day.
export function DayGrid({ title, days, rows, legend, message }: { title: string; days: string[]; rows: DayRow[]; legend?: Legend; message: string }) {
  if (rows.length === 0 || days.length === 0) return <EmptyChart title={title} message={message} />;
  const axis = [days[0], days.length > 2 ? days[Math.floor((days.length - 1) / 2)] : null, days.length > 1 ? days.at(-1)! : null].filter((day) => day !== null);
  return (
    <Figure title={title} legend={legend ?? []}>
      <ul className="day-grid" style={{ "--days": days.length } as CSSProperties}>
        <li aria-hidden="true">
          <span className="day-grid-label" />
          <div className="day-grid-axis">{axis.map((day, index) => <span key={index}>{day}</span>)}</div>
        </li>
        {rows.map((row, index) => (
          <li key={index}>
            {row.href ? <a className="day-grid-label" href={row.href}>{row.label}</a> : <span className="day-grid-label">{row.label}</span>}
            <div className="day-grid-cells">
              {days.map((day, column) => {
                const cell = row.cells[column] ?? { state: "none", title: "" };
                const text = `${row.label}, ${day}${cell.title ? `: ${cell.title}` : ""}`;
                return <span key={column} className={`cell cell-${cell.state}`} title={text} aria-label={text} />;
              })}
            </div>
          </li>
        ))}
      </ul>
    </Figure>
  );
}

// ── Gauge ────────────────────────────────────────────────────────────────────

const gauge_radius = 21;
const gauge_sweep = (2 * Math.PI * gauge_radius * 270) / 360;

export interface GaugeProps {
  label: string;
  // The value as text, such as "78.0%".
  value_text: string;
  // How full the arc is, 0 to 100.
  percent: number;
  // A CSS colour, normally a Halon token such as var(--status-danger).
  color: string;
  caption?: string | null;
  // A link the whole tile follows, as a Tile's does.
  href?: string | null;
}

// The arc's dash: `percent` of the 270° sweep, or none for an empty gauge, since a zero-length round cap still shows.
export function gauge_dash(percent: number): string | null {
  if (percent <= 0) return null;
  return `${((gauge_sweep * Math.min(100, percent)) / 100).toFixed(2)} 999`;
}

// A stat tile with its label and value and a small ring beside them, filled by the value's share of the whole, a link when given `href`.
export function Gauge({ label, value_text, percent, color, caption, href }: GaugeProps) {
  const dash = gauge_dash(percent);
  const Box = href ? "a" : "div";
  return (
    <Box className="tile gauge" href={href ?? undefined}>
      <div className="gauge-text">
        <span className="tile-label">{label}</span>
        <span className="tile-value">{value_text}</span>
        {caption ? <span className="muted small">{caption}</span> : null}
      </div>
      <svg className="gauge-ring" viewBox="0 0 48 48" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} aria-valuetext={value_text}>
        <circle className="gauge-track" cx="24" cy="24" r={gauge_radius} transform="rotate(135 24 24)" style={{ strokeDasharray: `${gauge_sweep.toFixed(2)} 999` }} />
        {dash !== null && <circle cx="24" cy="24" r={gauge_radius} transform="rotate(135 24 24)" style={{ stroke: color, strokeDasharray: dash }} />}
      </svg>
    </Box>
  );
}

// ── Donut tile ───────────────────────────────────────────────────────────────

const donut_tile_radius = 48;
const donut_tile_stroke = 14;

export interface DonutTileProps {
  label: string;
  // The value as text, printed in the middle, such as "1,800".
  value_text: string;
  // How full the ring is, 0 to 100.
  percent: number;
  // A CSS colour, normally a Halon token such as var(--accent).
  color: string;
  // A line under the value inside the ring, such as "of 2,200 kcal".
  caption?: string | null;
  // A link the whole tile follows, as a Tile's does.
  href?: string | null;
}

// The fill's dash: `percent` of the whole circle, or none for an empty ring, since a zero-length round cap still shows.
export function donut_tile_dash(percent: number): string | null {
  if (percent <= 0) return null;
  const circumference = 2 * Math.PI * donut_tile_radius;
  return `${((circumference * Math.min(100, percent)) / 100).toFixed(2)} ${circumference.toFixed(2)}`;
}

// A stat tile drawn as a full ring filled by the value's share of the whole, the value in its middle, a link when given `href`.
export function DonutTile({ label, value_text, percent, color, caption, href }: DonutTileProps) {
  const dash = donut_tile_dash(percent);
  const middle = donut_size / 2;
  const Box = href ? "a" : "div";
  return (
    <Box className="tile donut-tile" href={href ?? undefined}>
      <span className="tile-label">{label}</span>
      <svg viewBox={`0 0 ${donut_size} ${donut_size}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} aria-valuetext={caption ? `${value_text} ${caption}` : value_text}>
        <circle cx={middle} cy={middle} r={donut_tile_radius} fill="none" className="donut-track" strokeWidth={donut_tile_stroke} />
        {dash !== null && (
          <circle cx={middle} cy={middle} r={donut_tile_radius} className="donut-fill" stroke={color} strokeWidth={donut_tile_stroke} strokeDasharray={dash} transform={`rotate(-90 ${middle} ${middle})`}>
            <title>{`${Math.round(percent)}%`}</title>
          </circle>
        )}
        <text x={middle} y={caption ? middle + 2 : middle + 7} textAnchor="middle" className="donut-value">{value_text}</text>
        {caption ? <text x={middle} y={middle + 20} textAnchor="middle" className="tick">{caption}</text> : null}
      </svg>
    </Box>
  );
}

// ── Share bar ────────────────────────────────────────────────────────────────

export interface SharePart {
  label: string;
  // The part's value as text, printed in the legend.
  value_text: string;
  // The part's share of the bar, 0 to 100.
  percent: number;
  // A CSS colour, normally a Halon token.
  color: string;
}

// One bar split into parts by their shares, each part's value in the legend beneath unless `show_values` is off.
export function ShareBar({ label, parts, show_values = true }: { label: string; parts: SharePart[]; show_values?: boolean }) {
  return (
    <div className="share">
      <span className="tile-label">{label}</span>
      <div className="share-bar" role="img" aria-label={`${label}: ${parts.map((part) => `${part.label} ${part.value_text}`).join(", ")}`}>
        {parts.filter((part) => part.percent > 0).map((part) => (
          <span key={part.label} className="share-part" style={{ flexGrow: part.percent, backgroundColor: part.color }} title={`${part.label} ${part.value_text}`} />
        ))}
      </div>
      <div className="share-legend">
        {parts.map((part) => <span key={part.label} className="legend" style={swatch(part.color)}>{show_values ? `${part.label} ${part.value_text}` : part.label}</span>)}
      </div>
    </div>
  );
}

// ── Treemap ──────────────────────────────────────────────────────────────────

export interface TreemapTile {
  name: string;
  value: number;
  // A CSS colour, normally a Halon token.
  color: string;
  title?: string;
}

export interface PlacedTile<Tile> {
  tile: Tile;
  x: number;
  y: number;
  width: number;
  height: number;
}

// The worst aspect ratio of a row of areas laid along a side of `length`.
function worst_ratio(areas: number[], length: number): number {
  const total = areas.reduce((sum, area) => sum + area, 0);
  return Math.max((length * length * Math.max(...areas)) / (total * total), (total * total) / (length * length * Math.min(...areas)));
}

// Places tiles, largest first, in a width by height box by the squarified algorithm, so each stays near square.
export function squarify<Tile extends { value: number }>(tiles: readonly Tile[], width = 100, height = 100): PlacedTile<Tile>[] {
  const kept = [...tiles].filter((tile) => tile.value > 0).sort((left, right) => right.value - left.value);
  const total = kept.reduce((sum, tile) => sum + tile.value, 0);
  if (total === 0) return [];
  const scale = (width * height) / total;
  const placed: PlacedTile<Tile>[] = [];
  let box = { x: 0, y: 0, width, height };
  let row: Tile[] = [];

  const lay_row = (): void => {
    const areas = row.map((tile) => tile.value * scale);
    const sum = areas.reduce((total_area, area) => total_area + area, 0);
    const across = box.width >= box.height;
    const thickness = across ? sum / box.height : sum / box.width;
    let offset = 0;
    row.forEach((tile, index) => {
      const length = areas[index]! / thickness;
      placed.push(across ? { tile, x: box.x, y: box.y + offset, width: thickness, height: length } : { tile, x: box.x + offset, y: box.y, width: length, height: thickness });
      offset += length;
    });
    box = across ? { x: box.x + thickness, y: box.y, width: box.width - thickness, height: box.height } : { x: box.x, y: box.y + thickness, width: box.width, height: box.height - thickness };
    row = [];
  };

  for (const tile of kept) {
    const side = Math.min(box.width, box.height);
    const areas = row.map((each) => each.value * scale);
    if (row.length === 0 || worst_ratio([...areas, tile.value * scale], side) <= worst_ratio(areas, side)) row.push(tile);
    else {
      lay_row();
      row.push(tile);
    }
  }
  if (row.length > 0) lay_row();
  return placed;
}

interface TreemapProps {
  label: string;
  tiles: TreemapTile[];
  on_select?: (tile: TreemapTile) => void;
  selected?: string | null;
  // A tile's value as text, the plain number unless given.
  format?: (value: number) => string;
}

// Tiles whose areas are their values, each a button in its own colour that hands itself back when clicked.
export function Treemap({ label, tiles, on_select, selected = null, format = String }: TreemapProps) {
  return (
    <div className="treemap" role="group" aria-label={label}>
      {squarify(tiles).map(({ tile, x, y, width, height }) => (
        <button
          key={tile.name}
          type="button"
          className="treemap-tile"
          aria-pressed={selected === tile.name}
          title={tile.title ?? `${tile.name}: ${format(tile.value)}`}
          style={{ left: `${x}%`, top: `${y}%`, width: `${width}%`, height: `${height}%`, backgroundColor: tile.color }}
          onClick={() => on_select?.(tile)}
        >
          <span className="treemap-name">{tile.name}</span>
          <span className="treemap-value">{format(tile.value)}</span>
        </button>
      ))}
    </div>
  );
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function Figure({ title, legend, children }: { title: string; legend: Legend; children: ReactNode }) {
  return (
    <figure className="chart">
      <figcaption>
        {title}
        {legend.map(([text, color]) => <span key={text} className="legend" style={swatch(color)}>{text}</span>)}
      </figcaption>
      {children}
    </figure>
  );
}

function EmptyChart({ title, message }: { title: string; message: string }) {
  return <figure className="chart"><figcaption>{title}</figcaption><p className="muted">{message}</p></figure>;
}

function AxisLines({ width, height }: PlotSize) {
  return (
    <>
      <line x1={margin.left} y1={margin.top} x2={margin.left} y2={height - margin.bottom} className="axis" />
      <line x1={margin.left} y1={height - margin.bottom} x2={width - margin.right} y2={height - margin.bottom} className="axis" />
    </>
  );
}

function Tick({ x, y, text, anchor }: { x: number; y: number; text: string; anchor: "start" | "middle" | "end" }) {
  return <text x={x.toFixed(1)} y={y.toFixed(1)} textAnchor={anchor} dominantBaseline="middle" className="tick">{text}</text>;
}

// A legend swatch takes its color from the --swatch property the stylesheet reads.
function swatch(color: string): CSSProperties {
  return { "--swatch": color } as CSSProperties;
}

// ── SparkCard ────────────────────────────────────────────────────────────────

export interface SparkCardProps {
  title: string;
  value: ReactNode;
  delta?: ReactNode;
  badge?: ReactNode;
  points: [epoch: number, value: number][];
  sparkline_label?: string;
  color?: string;
  href?: string;
  on_click?: () => void;
}

// A compact summary card with a headline figure, optional date badge and delta text, over a fitted sparkline.
export function SparkCard({ title, value, delta, badge, points, sparkline_label, color = "var(--series-1)", href, on_click }: SparkCardProps) {
  return (
    <Card title={title} href={href} on_click={on_click} badge={badge}>
      <strong>{value}</strong>
      {delta && <span className="muted small">{delta}</span>}
      <Sparkline scale="fit" top={0} color={color} label={sparkline_label ?? title} points={points} />
    </Card>
  );
}
