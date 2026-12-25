import { addDays, weekStart } from "./format-date";
import { roundTo } from "./number-format";
import type { HistorySession, HistorySet } from "./gym";

/** Whole calendar weeks (Sunday to Sunday) from one date's week to another's: negative when `to` is earlier. */
export function weeksBetween(from: string, to: string): number {
  const sunday = (d: string) => Date.parse(`${weekStart(d)}T00:00:00Z`);
  return Math.round((sunday(to) - sunday(from)) / (7 * 86_400_000));
}

/** The load a set counts as: plates and kg are different units, so extra kg is only added to a kg or bodyweight set. */
export const setLoad = (loadType: string, value: number | string, extra: number | string) =>
  loadType === "plates" ? Number(value) : Number(value) + Number(extra);

/** "1 plate = X kg" of each exercise that has one (D-038): exercise id → kg. */
export type PlateWeights = Record<string, number>;

/** What the progress figures need besides the sets (D-038): the plate weights, and the deload weeks they leave out. */
interface ProgressRules {
  plates: PlateWeights;
  /** Deload weeks, as the Sunday that starts each (`deloadWeeksIn`). */
  deload: Set<string>;
}

/**
 * The deload weeks the progress figures leave out whole (D-038), as the Sunday that starts each: the weeks the user
 * chose, and the week of any workout started as a deload.
 */
export function deloadWeeksIn(chosen: string[], sets: HistorySet[]): Set<string> {
  return new Set([...chosen, ...sets.filter((s) => s.isDeload).map((s) => weekStart(s.date))]);
}

const inDeloadWeek = (date: string, deload: Set<string>) => deload.has(weekStart(date));

/**
 * A set's kg for the progress figures, or null when it has none (D-038): a plate set counts by the kg of one plate it
 * was logged with, or by the exercise's current plate weight when it has none stored (D-054) and null when there is
 * neither; a bodyweight set by the kg it adds, and only when it adds some.
 */
export function setKg(s: Pick<HistorySet, "exerciseId" | "loadType" | "load"> & { plateKg?: number | null }, plates: PlateWeights): number | null {
  if (s.loadType === "plates") {
    const plate = s.plateKg ?? plates[s.exerciseId];
    return plate ? roundTo(s.load * plate, 2) : null;
  }
  if (s.loadType === "bodyweight") return s.load > 0 ? s.load : null;
  return s.load;
}

/**
 * The unit an exercise is charted in: the one of its latest set outside deload weeks, so a change of unit never plots
 * plates against kg; null when it was only done in deload weeks.
 */
export function exerciseUnit(sets: HistorySet[], exerciseId: string, deload: Set<string>) {
  return latestSet(sets, exerciseId, deload)?.loadType ?? null;
}

function latestSet(sets: HistorySet[], exerciseId: string, deload: Set<string>) {
  // sets arrive oldest first
  for (let i = sets.length - 1; i >= 0; i--) {
    if (sets[i].exerciseId === exerciseId && !inDeloadWeek(sets[i].date, deload)) return sets[i];
  }
}

/** What an exercise's chart shows: kg, plates (no plate weight yet), or a bodyweight exercise's reps or added kg. */
export type Measure = "kg" | "plates" | "reps" | "added";

/**
 * What an exercise's chart measures (D-038): a bodyweight exercise its reps or its added kg (`bodyweight`, the
 * chart's switch), a plate exercise with no plate weight its plates, any other its kg (plate sets in kg). Null when it
 * was only done in deload weeks.
 */
export function exerciseMeasure(sets: HistorySet[], exerciseId: string, { plates, deload }: ProgressRules, bodyweight: "reps" | "added"): Measure | null {
  const latest = latestSet(sets, exerciseId, deload);
  if (!latest) return null;
  if (latest.loadType === "bodyweight") return bodyweight;
  return latest.loadType === "plates" && setKg(latest, plates) === null ? "plates" : "kg";
}

function measured(s: HistorySet, measure: Measure, plates: PlateWeights): number | null {
  if (measure === "reps") return s.loadType === "bodyweight" ? s.reps : null;
  if (measure === "added") return s.loadType === "bodyweight" && s.load > 0 ? s.load : null;
  if (measure === "plates") return s.loadType === "plates" ? s.load : null;
  return s.loadType === "bodyweight" ? null : setKg(s, plates);
}

/** What a kg or plate exercise's chart plots per workout (D-078): its heaviest load, its e1RM or its volume. */
export type Stat = "heaviest" | "e1rm" | "volume";

/** Epley's estimate of the one-rep max (D-078): load × (1 + reps / 30), only from sets of 1 to 12 reps. */
const E1RM_MAX_REPS = 12;
const epley = (load: number, reps: number) => roundTo(load * (1 + reps / 30), 2);

/**
 * An exercise's figure for each training day in `measure` (`exerciseMeasure`), oldest first: the best (`stat`
 * "heaviest"), the best e1RM of the sets of 1 to 12 reps, Partial sets left out, or the volume (load × reps summed over
 * the day's sets). e1RM and volume are for kg and plates only. Deload weeks are left out whole.
 */
export function exerciseSeries(sets: HistorySet[], exerciseId: string, measure: Measure, { plates, deload }: ProgressRules, stat: Stat = "heaviest") {
  const byDate = new Map<string, number>();
  for (const s of sets) {
    if (s.exerciseId !== exerciseId || inDeloadWeek(s.date, deload)) continue;
    const load = measured(s, measure, plates);
    if (load === null) continue;
    const past = byDate.get(s.date) ?? 0;
    if (stat === "volume") byDate.set(s.date, roundTo(past + load * s.reps, 2));
    else if (stat === "e1rm") {
      if (!s.isPartial && s.reps >= 1 && s.reps <= E1RM_MAX_REPS) byDate.set(s.date, Math.max(past, epley(load, s.reps)));
    } else byDate.set(s.date, Math.max(past, load));
  }
  return [...byDate].map(([date, value]) => ({ date, value })); // sets arrive oldest first
}

/** How many of a day's exercises went up, stayed or went down in best kg against the week before (D-079). */
export interface WeekCounts {
  up: number;
  same: number;
  down: number;
}

/**
 * How a workout day progressed week over week (D-038, D-079): for each week, how many of the day's exercises went up,
 * stayed or went down in their best kg (`setKg`) from the week before; null when none was also done the week before.
 * Deload weeks are left out whole: the week after one compares with the week before it.
 */
export function dayProgress(sets: HistorySet[], dayId: string, { plates, deload }: ProgressRules) {
  const perExercise = new Map<string, Map<string, number>>();
  for (const s of sets) {
    if (s.dayId !== dayId || inDeloadWeek(s.date, deload)) continue;
    const kg = setKg(s, plates);
    if (kg === null) continue;
    const weeks = perExercise.get(s.exerciseId) ?? new Map();
    const w = weekStart(s.date);
    weeks.set(w, Math.max(weeks.get(w) ?? 0, kg));
    perExercise.set(s.exerciseId, weeks);
  }
  const allWeeks = [...new Set([...perExercise.values()].flatMap((m) => [...m.keys()]))].sort();
  return allWeeks.map((week) => {
    let before = addDays(week, -7);
    while (deload.has(before)) before = addDays(before, -7);
    const counts: WeekCounts = { up: 0, same: 0, down: 0 };
    let compared = 0;
    for (const weeks of perExercise.values()) {
      const now = weeks.get(week);
      const prev = weeks.get(before);
      if (now === undefined || prev === undefined) continue;
      const change = roundTo(now - prev, 2);
      counts[change > 0 ? "up" : change < 0 ? "down" : "same"]++;
      compared++;
    }
    return { week, counts: compared ? counts : null };
  });
}

type OpenWorkout = {
  id: string;
  date: string;
  isDeload: boolean;
  splitDayId?: string | null;
  splitDayName?: string | null;
  sets: { exerciseId: string; setOrder: number; reps: number; loadType: string; plateKg?: string | null; loadValue: string; extraKg: string; isPartial: boolean }[];
};

/**
 * Every set the progress figures read, oldest first: the finished workouts the page already holds plus the open one,
 * so the Progress tab needs no second read of the same year of sets.
 */
export function progressSets(history: HistorySession[], open: OpenWorkout | null, names: Map<string, string>): HistorySet[] {
  const sets: HistorySet[] = history.flatMap((s) =>
    s.exercises.flatMap((e) =>
      e.sets.map((x, i) => ({ date: s.date, sessionId: s.id, isDeload: s.isDeload, dayId: s.dayId, dayName: s.dayName, exerciseId: e.id, exerciseName: e.name, setOrder: i + 1, ...x })),
    ),
  );
  if (open) {
    const { id: sessionId, date, isDeload } = open;
    const [dayId, dayName] = [open.splitDayId ?? null, open.splitDayName ?? null];
    for (const x of open.sets) {
      const { exerciseId, setOrder, reps, loadType, isPartial } = x;
      const plateKg = x.plateKg == null ? null : Number(x.plateKg);
      const exerciseName = names.get(exerciseId) ?? "Exercise";
      sets.push({ date, sessionId, isDeload, dayId, dayName, exerciseId, exerciseName, setOrder, reps, loadType, plateKg, isPartial, load: setLoad(loadType, x.loadValue, x.extraKg) });
    }
  }
  return sets.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * Each past workout with how its day did that week against the week before (how many of its exercises went
 * up, stayed or went down, `dayProgress`), or null when there is nothing to compare: no day, or no earlier week. A workout in a
 * deload week is never compared (`deloadWeek`).
 */
export type HistoryEntry = HistorySession & { progress: WeekCounts | null; deloadWeek: boolean };

export function withProgress(sessions: HistorySession[], sets: HistorySet[], rules: ProgressRules): HistoryEntry[] {
  const byDay = new Map<string, ReturnType<typeof dayProgress>>();
  return sessions.map((s) => {
    const deloadWeek = inDeloadWeek(s.date, rules.deload);
    if (!s.dayId || deloadWeek) return { ...s, progress: null, deloadWeek };
    let weeks = byDay.get(s.dayId);
    if (!weeks) byDay.set(s.dayId, (weeks = dayProgress(sets, s.dayId, rules)));
    return { ...s, progress: weeks.find((x) => x.week === weekStart(s.date))?.counts ?? null, deloadWeek };
  });
}
