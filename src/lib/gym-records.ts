import { roundTo } from "./number-format";
import { setKg, setLoad, type HistoryEntry, type PlateWeights } from "./gym-progress";

/** A set as the records read it: `load` is the loadValue plus the extra kg (`setLoad`). */
export interface RecordSet {
  exerciseId: string;
  reps: number;
  loadType: string;
  load: number;
  plateKg: number | null;
  isPartial: boolean;
}

/** One exercise's best in one unit: its heaviest load, and the most reps done at each load. */
interface Mark {
  load: number;
  reps: Map<number, number>;
}

/** The bests of every exercise and unit (D-077), keyed by `markKey`. */
export type Best = Map<string, Mark>;

/**
 * The unit a set is compared in (D-077, like D-038's outlier check): kg, which includes a plate set with a known plate
 * weight (`setKg`); plates, while 1 plate has no weight; or a bodyweight set's added kg (0: none, then only reps count).
 */
function unitOf(s: RecordSet, plates: PlateWeights) {
  if (s.loadType === "bodyweight") return { unit: "bodyweight", load: s.load };
  const kg = setKg(s, plates);
  return kg === null ? { unit: "plates", load: s.load } : { unit: "kg", load: kg };
}

const markKey = (exerciseId: string, unit: string) => `${exerciseId}|${unit}`;

/** Takes a set into the bests; a Partial set never counts as a best. */
function take(best: Best, s: RecordSet, plates: PlateWeights) {
  if (s.isPartial) return;
  const { unit, load } = unitOf(s, plates);
  const key = markKey(s.exerciseId, unit);
  const mark = best.get(key) ?? { load, reps: new Map<number, number>() };
  best.set(key, mark);
  mark.load = Math.max(mark.load, load);
  const at = roundTo(load, 2);
  mark.reps.set(at, Math.max(mark.reps.get(at) ?? 0, s.reps));
}

const setsOf = (h: HistoryEntry): RecordSet[] => h.exercises.flatMap((e) => e.sets.map((s) => ({ exerciseId: e.id, ...s })));

/** The best of every exercise over the history the page holds; a deload session's light loads count for nothing, nor do Partial sets. */
export function bestByExercise(history: HistoryEntry[], plates: PlateWeights): Best {
  const best: Best = new Map();
  for (const h of history) if (!h.isDeload) for (const s of setsOf(h)) take(best, s, plates);
  return best;
}

/**
 * D-077: a set is a record when its load is above the exercise's best in its unit, or its reps are above the most reps
 * done at that same load. Never a Partial set, and never the first time the exercise is done in that unit (no best yet);
 * a load never done before and below the best is none either.
 */
export function isRecord(s: RecordSet, best: Best, plates: PlateWeights): boolean {
  if (s.isPartial) return false;
  const { unit, load } = unitOf(s, plates);
  const mark = best.get(markKey(s.exerciseId, unit));
  if (!mark) return false;
  if (load > mark.load) return true;
  const reps = mark.reps.get(roundTo(load, 2));
  return reps !== undefined && s.reps > reps;
}

/** The ids of the sets of the open workout that are records, each against the history and the sets before it in the workout. */
export function recordSetIds(
  session: { isDeload: boolean; sets: { id: string; exerciseId: string; setOrder: number; reps: number; loadType: string; plateKg?: string | null; loadValue: string; extraKg: string; isPartial: boolean }[] },
  history: HistoryEntry[],
  plates: PlateWeights,
): Set<string> {
  const ids = new Set<string>();
  if (session.isDeload) return ids;
  const best = bestByExercise(history, plates);
  for (const x of [...session.sets].sort((a, b) => a.setOrder - b.setOrder)) {
    const s: RecordSet = { exerciseId: x.exerciseId, reps: x.reps, loadType: x.loadType, load: setLoad(x.loadType, x.loadValue, x.extraKg), plateKg: x.plateKg == null ? null : Number(x.plateKg), isPartial: x.isPartial };
    if (isRecord(s, best, plates)) ids.add(x.id);
    take(best, s, plates);
  }
  return ids;
}

/**
 * The finished workouts that hold a record (D-077): each set against the history before it, oldest first. The first
 * workout of an exercise in the history is never one. Returns the workout ids.
 */
export function recordSessionIds(history: HistoryEntry[], plates: PlateWeights): Set<string> {
  const ids = new Set<string>();
  const best: Best = new Map();
  for (const h of [...history].reverse()) {
    if (h.isDeload) continue;
    const sets = setsOf(h);
    if (sets.some((s) => isRecord(s, best, plates))) ids.add(h.id);
    for (const s of sets) take(best, s, plates);
  }
  return ids;
}
