import { addDays } from "./format-date";
import { roundTo } from "./number-format";

/** One frozen day of a space's Daily list (a row of `todo_day_stats`). */
export type TodoDayRow = { day: string; done: number; total: number };

/** One chart point: the percent done that day, or null for a gap (a day the list had no tasks). */
export type TodoHistoryPoint = { day: string; percent: number | null };

export type TodoHistory = {
  /** `days` points, oldest first, today last. */
  points: TodoHistoryPoint[];
  /** The mean of the points that have a value, unrounded; null when there is none. */
  average: number | null;
};

const percentOf = (done: number, total: number) => (total > 0 ? roundTo((done / total) * 100, 0) : null);

/**
 * The Daily list's percent done for each of the last `days` days, today included (D-074). A day with a frozen row is
 * its percent (a gap when it had no tasks); a day with no row is 0% when the last row before it had tasks and a gap when
 * it had none; days before the first row are gaps; today comes from the live count, not from its row.
 */
export function todoHistory(
  rows: TodoDayRow[],
  live: { done: number; total: number },
  today: string,
  days: 7 | 30 | 90,
): TodoHistory {
  const sorted = rows.filter((r) => r.day < today).sort((a, b) => (a.day < b.day ? -1 : 1));
  const byDay = new Map(sorted.map((r) => [r.day, r]));
  const start = addDays(today, -(days - 1));

  // The last row before the window decides the days after it that have no row.
  let last: TodoDayRow | undefined = [...sorted].reverse().find((r) => r.day < start);

  const points: TodoHistoryPoint[] = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(start, i);
    if (day === today) {
      points.push({ day, percent: percentOf(live.done, live.total) });
      continue;
    }
    const row = byDay.get(day);
    if (row) {
      last = row;
      points.push({ day, percent: percentOf(row.done, row.total) });
    } else {
      points.push({ day, percent: last && last.total > 0 ? 0 : null });
    }
  }

  const values = points.flatMap((p) => (p.percent === null ? [] : [p.percent]));
  return { points, average: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null };
}
