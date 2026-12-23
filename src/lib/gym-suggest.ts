import { formatAmount, roundTo } from "./number-format";
import { GYM_LIMITS } from "./rules";
import type { HistoryEntry } from "./gym-progress";

/** The set the form starts at (D-076): `load` is plates for a plates set, the added kg for a bodyweight set (0: none). */
export interface Suggestion {
  reps: number;
  loadType: "kg" | "plates" | "bodyweight";
  load: number;
}

/** What the routine asks of the exercise: its target sets and rep range (a swapped-in exercise has its slot's). */
export interface Slot {
  targetSets: number;
  minReps: number;
  maxReps: number;
}

/**
 * The workout an exercise's numbers are measured against, "Last time" and the suggestion alike (D-076, D-079): its most
 * recent earlier workout of the same routine day, any day when it has none there. A deload session's light loads are
 * no number to beat, so deload sessions are left out. `history` is newest first.
 */
export function lastWorkout(history: HistoryEntry[], session: { date: string; splitDayId?: string | null }, exerciseId: string) {
  const past = history.filter((h) => !h.isDeload && h.date < session.date && h.exercises.some((e) => e.id === exerciseId));
  return past.find((h) => h.dayId === session.splitDayId) ?? past[0];
}

/** One step up per unit (D-076): kg and added kg for bodyweight, plates. */
const STEP = { kg: 2.5, plates: 1, bodyweight: 1.25 } as const;

/**
 * D-076, double progression: from the reference workout (`lastWorkout`), the sets at its heaviest load (in the unit of
 * its last set). When there are at least `targetSets` of them, each with `maxReps` or more, the load goes up one step
 * and the reps start at `minReps` (a bodyweight exercise with no added weight has no load to raise: one rep more
 * instead); otherwise the load stays and the reps are the best reps at it plus one, at most `maxReps`. Never lower than
 * last time. Null in a deload workout and when the exercise has no reference (the first time).
 */
export function suggestNextSet(history: HistoryEntry[], session: { date: string; isDeload: boolean; splitDayId?: string | null }, exerciseId: string, slot: Slot): Suggestion | null {
  if (session.isDeload) return null;
  // A partial set is no reference, as in the records (gym-records).
  const all = (lastWorkout(history, session, exerciseId)?.exercises.find((e) => e.id === exerciseId)?.sets ?? []).filter((s) => !s.isPartial);
  if (!all.length) return null;
  const loadType = all[all.length - 1].loadType as Suggestion["loadType"];
  const sets = all.filter((s) => s.loadType === loadType);
  const heaviest = Math.max(...sets.map((s) => s.load));
  const top = sets.filter((s) => s.load === heaviest);
  const bestReps = Math.max(...top.map((s) => s.reps));
  if (top.length >= slot.targetSets && top.every((s) => s.reps >= slot.maxReps)) {
    if (loadType === "bodyweight" && heaviest === 0) return { loadType, load: 0, reps: Math.min(bestReps + 1, GYM_LIMITS.reps) };
    // Never above what a set can be saved with; at that limit the load holds, and so do the reps (below).
    if (heaviest < GYM_LIMITS.load) return { loadType, load: Math.min(roundTo(heaviest + STEP[loadType], 2), GYM_LIMITS.load), reps: slot.minReps };
  }
  return { loadType, load: heaviest, reps: Math.min(bestReps + 1, Math.max(slot.maxReps, bestReps)) };
}

/** "Suggested: 82,5 kg × 8", in the app's number format (D-037). */
export function suggestionText(s: Suggestion) {
  const load = s.loadType === "bodyweight" ? (s.load > 0 ? `BW + ${formatAmount(s.load, 2)} kg` : "BW") : `${formatAmount(s.load, 2)} ${s.loadType === "plates" ? "plates" : "kg"}`;
  return `Suggested: ${load} × ${s.reps}`;
}
