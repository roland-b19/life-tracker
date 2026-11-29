import type { SessionChange } from "@/lib/gym";
import { formatAmount } from "@/lib/number-format";

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface LibraryExercise {
  id: string;
  name: string;
  muscleGroup: string;
  equipmentType: string;
}

/** Edit-form row: numbers stay strings so a cleared field is not silently 0. */
export interface DraftExercise {
  exerciseId: string;
  targetSets: string;
  minReps: string;
  maxReps: string;
}

export interface DayDraft {
  id: string;
  dayOfWeek: number;
  name: string;
  isRest: boolean;
  exercises: DraftExercise[];
}

export interface ExerciseItem {
  id: string;
  exerciseId: string;
  exerciseName: string;
  muscleGroup: string;
  equipmentType: string;
  targetSets: number;
  minReps: number;
  maxReps: number;
  orderIndex: number;
}

/**
 * An exercise of the open workout as the screen lists it (D-080): a routine slot, or its substitute (`swappedFrom` names
 * the routine exercise) with the slot's target; `slotExerciseId` is the routine exercise Swap and Later change (null for
 * an exercise that is only in the workout through its sets).
 */
export interface WorkoutItem extends ExerciseItem {
  slotExerciseId: string | null;
  swappedFrom: string | null;
  moved: boolean;
}

export interface SplitDay {
  id: string;
  dayOfWeek: number;
  name: string;
  isRest: boolean;
  orderIndex: number;
  exercises: ExerciseItem[];
}

export interface DeloadInfo {
  cycleWeek: number;
  cycleLength: number;
  isDeloadDue: boolean;
  inDeloadWeek: boolean;
  lastDeloadWeek: string | null;
  nextDeloadWeek: string | null;
  weeks: string[];
}

export interface WorkoutSetData {
  id: string;
  exerciseId: string;
  /** The exercise as the set names it: a workout with no day (older data) lists its exercises from its sets. */
  exerciseName?: string;
  muscleGroup?: string;
  equipmentType?: string;
  setOrder: number;
  reps: number;
  loadType: string;
  /** What one plate weighed when a plate set was logged (D-054); null: none was set. */
  plateKg?: string | null;
  loadValue: string;
  extraKg: string;
  isFailure: boolean;
  isPartial: boolean;
  isGoodForm: boolean;
  flagAnomaly: boolean;
  anomalyReason?: string | null;
  createdAt?: Date | string;
}

/** A workout's timer as the server counted it when it answered (D-039): the seconds so far, and whether it runs on. */
export interface WorkoutTimer {
  seconds: number;
  running: boolean;
}

export interface ActiveSessionData {
  id: string;
  timer: WorkoutTimer;
  createdAt?: Date | string;
  date: string;
  isDeload: boolean;
  splitDayId?: string | null;
  splitDayName?: string;
  /** The workout's notes as the server holds them (saved on their own, D-040). */
  notes?: string | null;
  /** The routine exercises swapped or moved to the end for this workout (D-080). */
  changes: SessionChange[];
  sets: WorkoutSetData[];
}

/**
 * The open workout's changes after `change` is applied to `slot`'s entry. An entry that exists is replaced where it is, so the
 * array keeps the order of the moves, which is the server's (the first `moved_at` stays); a new moved or swapped one comes last.
 */
export function withChange(changes: SessionChange[], slot: string, change: (own: SessionChange) => SessionChange): SessionChange[] {
  const at = changes.findIndex((c) => c.exerciseId === slot);
  const next = change(changes[at] ?? { exerciseId: slot, swap: null, moved: false });
  const keep = next.swap || next.moved;
  if (at < 0) return keep ? [...changes, next] : changes;
  if (!keep) return changes.filter((_, i) => i !== at);
  const justMoved = next.moved && !changes[at].moved; // the server stamps a new `moved_at`: it goes last
  return justMoved ? [...changes.filter((_, i) => i !== at), next] : changes.map((c, i) => (i === at ? next : c));
}

/** "8 × 52,5 kg": one logged set as the user reads it, in the app's number format (D-037; the extra kg is already in `load`). */
export function setText(x: { reps: number; loadType: string; load: number }) {
  const l = formatAmount(x.load, 2);
  const w =
    x.loadType === "bodyweight" ? (x.load > 0 ? `BW + ${l} kg` : "BW") : `${l} ${x.loadType === "plates" ? "plates" : "kg"}`;
  return `${x.reps} × ${w}`;
}
