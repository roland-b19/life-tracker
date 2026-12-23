"use client";

import { useState, type ReactNode } from "react";
import { ChartControls } from "./blocks";
import { LineChart } from "./charts";
import { Segmented } from "./segmented";
import { addDays, formatDM } from "@/lib/format-date";

/**
 * The simple line chart of a card (Weight, Tasks History): `days` are the periods offered (`initial` is the one selected
 * first, else the first), the window ends `today`, the server's day, so the server's and the browser's first render match
 * and the window moves with the page's refresh at midnight. `line` is an optional line under the chart that gets the
 * selected period; `bounds` fixes the value axis (a percent is 0 to 100) instead of fitting it to the values; `second` is a second series drawn
 * as a line over the first (Weight's trend); `goal` is a dashed line across at that value (Health's History); `gaps` leaves a day with no value empty instead of joining across it (Tasks History).
 */
export function TrendChart({
  noun,
  days,
  initial,
  today,
  entries,
  bounds,
  second,
  goal,
  gaps,
  line,
}: {
  noun: string;
  days: readonly number[];
  initial?: number;
  today: string;
  entries: { date: string; value: number }[];
  bounds?: [number, number];
  second?: { date: string; value: number }[];
  goal?: number;
  gaps?: boolean;
  line?: (days: number) => ReactNode;
}) {
  const [range, setRange] = useState(String(initial ?? days[0]));
  const byDate = new Map(entries.map((e) => [e.date, e.value]));
  const secondByDate = new Map(second?.map((e) => [e.date, e.value]));
  // Every day of the window is on the axis, so a few entries still make a chart.
  const points = Array.from({ length: Number(range) }, (_, i) => {
    const date = addDays(today, i + 1 - Number(range));
    return { label: formatDM(date), value: byDate.get(date) ?? null, second: secondByDate.get(date) ?? null };
  });
  return (
    <>
      <ChartControls>
        <Segmented label="Chart period" value={range} options={days.map((d) => ({ value: String(d), label: `${d}D` }))} onChange={setRange} />
      </ChartControls>
      <LineChart points={points} summary={`${noun} over the last ${range} days`} bounds={bounds} goal={goal} gaps={gaps} />
      {line?.(Number(range))}
    </>
  );
}
