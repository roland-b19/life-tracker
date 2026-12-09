"use client";

import type { CSSProperties } from "react";
import { formatAmount } from "@/lib/number-format";
import { useAnimatedNumber } from "./animated-number";

/** Small dependency-free chart primitives. Every chart has a text summary for screen readers. */

export function ProgressRing({ percent, label }: { percent: number; label: string }) {
  const size = 132;
  const stroke = 12;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, percent));
  // Fills from empty when it appears, then eases between values (Apple Fitness rings).
  const shown = useAnimatedNumber(p, 0, 900);
  return (
    // At most `size` wide; it shrinks when its card is narrow, so the count beside it keeps its room
    <div className="ring" style={{ maxWidth: size }} role="img" aria-label={`${p}% ${label}`}>
      <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} className="ring-track" strokeWidth={stroke} />
        {/* The round cap would leave a dot at 0, so the fill is drawn only while the label reads above 0%. */}
        {Math.round(shown) > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            className="ring-fill"
            strokeWidth={stroke}
            strokeDasharray={c}
            strokeDashoffset={c * (1 - shown / 100)}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      <span className="ring-text number-tabular">{Math.round(shown)}%</span>
    </div>
  );
}

interface HBarRow {
  label: string;
  value: number;
  display: string;
}

export function HBars({ rows }: { rows: HBarRow[] }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="hbars">
      {rows.map((r) => (
        <li key={r.label}>
          <span className="hbars-label">{r.label}</span>
          <span className="hbars-track" aria-hidden="true">
            <span className="hbars-fill" style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="hbars-value number-tabular">{r.display}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * A line and nothing else (no dots). A `null` value is a day with no entry: the line skips it, so a window of days
 * with few entries still draws; a single entry is a flat line across and none leaves the empty grid. `bounds` fixes the
 * value axis (a percent: 0 and 100) instead of fitting it to the values. A point's `second` is a value of a second line
 * (the weight trend) over the first, with the same gaps and the same axis. `goal` draws a dashed line across at that value
 * (the value axis then reaches it when there is data; with no data there is no goal line, and with `bounds` the line stays on the plot).
 * `gaps` leaves a day with no value empty instead of joining across it: each run of days with a value is its own line and a
 * run of one is a dot (Tasks History, where most days have no entry).
 */
export function LineChart({
  points,
  summary,
  bounds,
  goal,
  gaps,
}: {
  points: { label: string; value: number | null; second?: number | null; at?: number }[];
  summary: string;
  bounds?: [number, number];
  goal?: number;
  gaps?: boolean;
}) {
  if (points.length < 2) return null;
  const w = 600;
  const height = 140;
  const pad = 8;
  const data = points.flatMap((p) => [p.value, p.second ?? null].flatMap((v) => (v === null ? [] : [v])));
  // The goal reaches the value axis only when there is data; with none, the chart is the empty grid with or without a goal
  const values = goal === undefined || !data.length ? data : [...data, goal];
  const lo = bounds ? bounds[0] : values.length ? Math.min(...values) : 0;
  const hi = bounds ? bounds[1] : values.length ? Math.max(...values) : 0;
  const span = hi - lo || 1;
  // With a position per point (a day number), the gaps between points are drawn as long as they are; without, they are evenly spaced.
  const placed = points.every((p) => p.at !== undefined);
  const first = points[0].at ?? 0;
  const run = (points[points.length - 1].at ?? 0) - first || 1;
  const x = (i: number) => pad + ((placed ? ((points[i].at ?? 0) - first) / run : i / (points.length - 1)) * (w - 2 * pad));
  const y = (v: number) => (hi === lo ? height / 2 : pad + (1 - (v - lo) / span) * (height - 2 * pad));
  // A goal outside `bounds` stays on the plot's edge
  const goalY = goal === undefined || !data.length ? null : Math.max(pad, Math.min(height - pad, y(goal)));
  const pathOf = (value: (p: (typeof points)[number]) => number | null | undefined) => {
    if (gaps) {
      // A run of consecutive known points is one subpath; a run of one is a zero-length segment, a dot with the round linecap.
      let d = "";
      let runLength = 0;
      points.forEach((p, i) => {
        const v = value(p);
        if (v === null || v === undefined) {
          if (runLength === 1) d += " h0";
          runLength = 0;
          return;
        }
        d += `${d ? (runLength ? " L" : " M") : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
        runLength++;
      });
      return runLength === 1 ? `${d} h0` : d;
    }
    const known = points.flatMap((p, i) => {
      const v = value(p);
      return v === null || v === undefined ? [] : [{ x: x(i), y: y(v) }];
    });
    // One entry has nothing to connect to, so it is drawn across the whole plot.
    const line = known.length === 1 ? [{ x: pad, y: known[0].y }, { x: w - pad, y: known[0].y }] : known;
    return line.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  };
  const path = pathOf((p) => p.value);
  const secondPath = pathOf((p) => p.second);
  const ticks = !values.length && !bounds ? [] : hi === lo ? [lo] : [hi, (hi + lo) / 2, lo];
  const grid = ticks.length ? ticks.map(y) : [pad, height / 2, height - pad];
  const fmt = (n: number) => formatAmount(n, 2); // the app's number format (D-037): "7,5", "101,55", "12.500"
  // The value axis is as wide as its longest label (the font is monospace), so the plot starts right after it
  const labelChars = Math.max(1, ...ticks.map((t) => fmt(t).length));
  return (
    <div className="line" role="img" aria-label={summary} style={{ "--y-chars": labelChars } as CSSProperties}>
      <div className="line-plot">
        <div className="line-y number-tabular" aria-hidden="true" style={{ height }}>
          {ticks.map((t) => (
            <span key={t} style={{ top: y(t) }}>
              {fmt(t)}
            </span>
          ))}
        </div>
        <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" style={{ height }}>
          {grid.map((g) => (
            <line key={g} x1="0" x2={w} y1={g} y2={g} className="line-grid" vectorEffect="non-scaling-stroke" />
          ))}
          {path && <path d={path} className="line-path" vectorEffect="non-scaling-stroke" />}
          {goalY !== null && <line x1="0" x2={w} y1={goalY} y2={goalY} className="line-goal" vectorEffect="non-scaling-stroke" />}
          {secondPath && <path d={secondPath} className="line-path line-path-second" vectorEffect="non-scaling-stroke" />}
        </svg>
      </div>
      <div className="line-axis" aria-hidden="true">
        <span>{points[0].label}</span>
        <span>{points[points.length - 1].label}</span>
      </div>
    </div>
  );
}
