import { addDays } from "./format-date";

/**
 * The weight trend (D-082, the Hacker's Diet moving average): the oldest weigh-in starts it, then each day's trend is the
 * day before's plus a tenth of the gap to that day's weigh-in; a day with no weigh-in keeps the trend. One value per day
 * from the oldest weigh-in to `through` (the last weigh-in's day when not given), unrounded; none without a weigh-in.
 * A day has one weigh-in (`weight_entries` is unique per user and day), so a date is never seen twice.
 */
export function weightTrend(entries: { date: string; kilograms: number }[], through?: string): { date: string; value: number }[] {
  if (!entries.length) return [];
  const byDate = new Map(entries.map((e) => [e.date, e.kilograms]));
  const days = [...byDate.keys()].sort();
  const end = through ?? days[days.length - 1];
  const trend: { date: string; value: number }[] = [];
  let value = byDate.get(days[0])!;
  for (let date = days[0]; date <= end; date = addDays(date, 1)) {
    const weighed = byDate.get(date);
    if (weighed !== undefined && trend.length) value += 0.1 * (weighed - value);
    trend.push({ date, value });
  }
  return trend;
}
