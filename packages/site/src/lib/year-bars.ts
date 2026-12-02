// The geometry of the scoreboard's outages-per-year chart, worked out at build time (YearBars.astro draws it).
import type { SiteStats } from "@oo/pipeline/build/types";
import { CAUSES, CAUSE_COLOURS, CAUSE_LABELS } from "./causes.ts";
import type { Cause } from "./causes.ts";
import { formatCount } from "./format.ts";

/** Years before this share one column: the archive's early years are sparse, and a column each would stretch time. */
export const FIRST_FULL_YEAR = 2000;

export type Column = {
  key: string;
  /** The label under the column, one or two lines. */
  label: string[];
  /** Hover text and the table's row name. */
  name: string;
  total: number;
  byCause: Record<Cause, number>;
};
export type Segment = { cause: Cause; colour: string; d: string };
export type Bar = Column & { x: number; segments: Segment[]; top: number };
export type Chart = {
  width: number;
  height: number;
  plot: { left: number; top: number; right: number; bottom: number };
  bars: Bar[];
  ticks: { value: number; y: number; label: string }[];
  causes: Cause[];
  peak?: Bar;
  barWidth: number;
};

const zero = () => Object.fromEntries(CAUSES.map((c) => [c, 0])) as Record<Cause, number>;

/** One column per year from FIRST_FULL_YEAR to the last year (empty years included), and one for everything earlier. */
export function yearColumns(byYear: SiteStats["byYear"]): Column[] {
  if (byYear.length === 0) return [];
  const last = Math.max(...byYear.map((y) => y.year));
  const earlier = byYear.filter((y) => y.year < FIRST_FULL_YEAR);
  const columns: Column[] = [];
  if (earlier.length > 0) {
    const byCause = zero();
    for (const y of earlier) for (const c of CAUSES) byCause[c] += y.byCause[c];
    const first = Math.min(...earlier.map((y) => y.year));
    columns.push({
      key: "earlier",
      label: ["Before", String(FIRST_FULL_YEAR)],
      name: `${first} to ${FIRST_FULL_YEAR - 1}`,
      total: earlier.reduce((n, y) => n + y.total, 0),
      byCause,
    });
  }
  // After the "Before 2000" column the years run on without gaps; with no early years, from the first year.
  const start = earlier.length > 0 ? FIRST_FULL_YEAR : Math.min(...byYear.map((y) => y.year));
  for (let year = start; year <= last; year++) {
    const found = byYear.find((y) => y.year === year);
    columns.push({ key: String(year), label: [String(year)], name: String(year), total: found?.total ?? 0, byCause: found?.byCause ?? zero() });
  }
  return columns;
}

/** A clean step for the value axis: 1, 2 or 5 times a power of ten, giving about four gridlines. */
export function niceStep(max: number): number {
  const rough = Math.max(max, 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  return ([1, 2, 5, 10].find((m) => m * power >= rough) ?? 10) * power;
}

/** A column's top segment gets 4px rounded corners at its data end; the baseline stays square. */
function segmentPath(x: number, y: number, w: number, h: number, round: boolean): string {
  if (!round || h <= 0) return `M${x},${y}h${w}v${h}h${-w}Z`;
  const r = Math.min(4, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function layoutYearBars(byYear: SiteStats["byYear"], opts: { width?: number; height?: number } = {}): Chart {
  const columns = yearColumns(byYear);
  const width = opts.width ?? 720;
  const height = opts.height ?? 300;
  const plot = { left: 44, top: 22, right: width - 8, bottom: height - 40 };
  const slot = (plot.right - plot.left) / Math.max(columns.length, 1);
  const barWidth = Math.min(24, slot * 0.7);
  const max = Math.max(1, ...columns.map((c) => c.total));
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => plot.bottom - (v / top) * (plot.bottom - plot.top);
  const causes = CAUSES.filter((c) => columns.some((col) => col.byCause[c] > 0));
  const GAP = 2;

  const bars: Bar[] = columns.map((col, k) => {
    const x = round1(plot.left + slot * k + (slot - barWidth) / 2);
    const present = causes.filter((c) => col.byCause[c] > 0);
    const segments: Segment[] = [];
    let base = plot.bottom;
    present.forEach((cause, i) => {
      const h = (col.byCause[cause] / top) * (plot.bottom - plot.top);
      // A 2px gap in the surface colour separates stacked segments; the first sits on the baseline.
      const gap = i === 0 ? 0 : GAP;
      const shown = Math.max(h - gap, 1);
      const yTop = base - gap - shown;
      segments.push({ cause, colour: CAUSE_COLOURS[cause], d: segmentPath(x, round1(yTop), round1(barWidth), round1(shown), i === present.length - 1) });
      base = yTop;
    });
    return { ...col, x, segments, top: round1(col.total > 0 ? base : plot.bottom) };
  });

  const ticks = [];
  for (let v = 0; v <= top; v += step) ticks.push({ value: v, y: round1(y(v)), label: formatCount(v) });
  const peak = bars.reduce<Bar | undefined>((best, b) => (b.total > (best?.total ?? 0) ? b : best), undefined);
  return { width, height, plot, bars, ticks, causes, ...(peak ? { peak } : {}), barWidth: round1(barWidth) };
}

/** "2017: 548 outages. Animals 545, Confirmed cyberattacks 3." */
export function columnTitle(bar: Column, causes: Cause[]): string {
  const parts = causes.filter((c) => bar.byCause[c] > 0).map((c) => `${CAUSE_LABELS[c]} ${formatCount(bar.byCause[c])}`);
  return `${bar.name}: ${formatCount(bar.total)} ${bar.total === 1 ? "outage" : "outages"}${parts.length > 1 ? `. ${parts.join(", ")}.` : "."}`;
}
