import { addDays } from "./format-date";

/** How many days the History card reaches back, today included: its longest period and the page's read (D-083). */
export const HISTORY_DAYS = 90;

export type HistoryMetric = "calories" | "protein" | "waterMl" | "steps";

/** One value per day, or a gap (null), for a period of days; `goalMet` is null when no goal is asked for. */
export type HealthHistory = {
  /** `days` points, oldest first, today last. */
  points: { day: string; value: number | null }[];
  /** The mean of the days with a value, unrounded; null when there is none. */
  average: number | null;
  /** The days with a value that reached the goal, of the days with a value; today, still in progress, counts only once it has reached the goal. */
  goalMet: { met: number; of: number } | null;
};

/**
 * A metric's value per day from the page's rows and today's live values (D-083). A day with no meal is a gap, so is a
 * water or steps day at 0 (nothing logged, D-050). Today comes from `live`, not from its row, so a tap shows at once;
 * `live.meals` is whether today has a meal.
 */
export function historyValues(
  metric: HistoryMetric,
  nutrition: { date: string; calories: number; protein: number }[],
  metrics: { date: string; waterMl: number; steps: number }[],
  live: { meals: boolean; calories: number; protein: number; waterMl: number; steps: number },
  today: string,
): { date: string; value: number }[] {
  const nutritionMetric = metric === "calories" || metric === "protein";
  const earlier = nutritionMetric
    ? nutrition.map((r) => ({ date: r.date, value: r[metric as "calories" | "protein"] }))
    : metrics.map((r) => ({ date: r.date, value: r[metric as "waterMl" | "steps"] }));
  const rows = [...earlier.filter((r) => r.date !== today), { date: today, value: live[metric] }];
  return rows.filter((r) => (nutritionMetric ? r.date !== today || live.meals : r.value > 0));
}

/**
 * The last `days` days, today included, from the days that have a value: the points (a gap for a day with none), the
 * average over the days with a value and, with a `goal`, how many of them reached it. A day with nothing logged is never
 * 0 here, so it is left out of the average and of the goal count. Today is still in progress: it stays in the average
 * (as the Today cards' 7-day average has it) but counts in the goal count only once it has reached the goal, so a
 * today below the goal is neither met nor missed.
 */
export function healthHistory(values: { date: string; value: number }[], today: string, days: number, goal?: number): HealthHistory {
  const byDate = new Map(values.map((v) => [v.date, v.value]));
  const points = Array.from({ length: days }, (_, i) => {
    const day = addDays(today, i + 1 - days);
    return { day, value: byDate.get(day) ?? null };
  });
  const known = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const judged = points.flatMap((p) => (p.value === null || (goal !== undefined && p.day === today && p.value < goal) ? [] : [p.value]));
  return {
    points,
    average: known.length ? known.reduce((a, b) => a + b, 0) / known.length : null,
    goalMet: goal === undefined ? null : { met: judged.filter((v) => v >= goal).length, of: judged.length },
  };
}
