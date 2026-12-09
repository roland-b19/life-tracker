import { z } from "zod";
import { FUTURE_DATE, isoDate, newId, NOTHING_TO_SAVE, uuid } from "./common";
import { weekday } from "@/lib/format-date";
import { EQUIPMENT_TYPES } from "@/lib/gym-equipment";
import { MUSCLE_GROUP_KEYS } from "@/lib/gym-muscles";
import {
  AT_MOST_LOAD,
  AT_MOST_PLATE_KG,
  DELOAD_ORDER,
  EXERCISE_NAME_MIN,
  GYM_LIMITS,
  MIN_OVER_MAX,
  MORE_THAN_ZERO,
  NAME_REQUIRED,
  NAME_TOO_SHORT,
  NOT_NEGATIVE,
  REPS_RANGE,
  ROUTINE_RANGE,
  sessionNoteValue,
  TWO_DECIMALS,
  twoDecimals,
  visible,
  ZERO_LOAD,
} from "@/lib/rules";

/** A set's weight: at least 0, at most `max` (answering `tooBig` above it), with at most two decimals. */
const weight = (max: number, tooBig?: string) => z.number().min(0, NOT_NEGATIVE).max(max, tooBig).refine(twoDecimals, TWO_DECIMALS);

/** How far a set's time may sit outside its workout (before its start, after now): the device's clock may run a little off. */
export const SET_TIME_SKEW_MS = 60_000;


/**
 * A workout's notes as the server saves them (trimmed; null when nothing visible is left), by `sessionNoteValue`, the
 * rule the notes field applies too.
 */
export const sessionNote = z
  .string()
  .transform((text, ctx) => {
    const result = sessionNoteValue(text);
    if ("problem" in result) {
      ctx.addIssue({ code: "custom", message: result.problem });
      return z.NEVER;
    }
    return result.value;
  })
  .nullish();

const setFields = z.object({
  // The device makes the id (D-040); Undo also sends the time and the set's number, to bring a deleted set back as it
  // was (the number after the highest when a set logged meanwhile took its own). The server checks the time falls within the
  // workout, and numbers a new set itself (D-040: a log sends only what the device knows, so two devices never pick one number).
  id: newId,
  createdAt: z.coerce.date().refine((d) => d.getTime() <= Date.now() + SET_TIME_SKEW_MS, FUTURE_DATE).optional(),
  sessionId: uuid,
  exerciseId: uuid,
  setOrder: z.number().int().min(1).max(GYM_LIMITS.sets).optional(),
  reps: z.number().int(REPS_RANGE).min(1, REPS_RANGE).max(GYM_LIMITS.reps, REPS_RANGE),
  loadType: z.enum(["kg", "plates", "bodyweight"]),
  loadValue: weight(GYM_LIMITS.load, AT_MOST_LOAD),
  extraKg: weight(GYM_LIMITS.extra).default(0),
  isFailure: z.boolean().default(true),
  isPartial: z.boolean().default(false),
  isGoodForm: z.boolean().default(true),
  flagAnomaly: z.boolean().default(false),
  anomalyReason: z.enum(["too_heavy"]).optional().nullable(),
});

/** "1 plate = X kg" for one exercise (D-038): above 0, the column's two decimals; null clears it (the Undo of a first save). */
export const savePlateWeightSchema = z.object({
  exerciseId: uuid,
  kg: z.number().positive(MORE_THAN_ZERO).max(GYM_LIMITS.plateKg, AT_MOST_PLATE_KG).refine(twoDecimals, TWO_DECIMALS).nullable(),
});

/**
 * A new set: a kg or plates set needs a value above 0, as in the set form; a bodyweight set may add nothing. Undo of a
 * deleted plate set also sends its plate kg, to bring it back as it was (D-054); a set of another load type ignores it.
 */
export const addSetSchema = setFields
  .extend({ plateKg: savePlateWeightSchema.shape.kg.optional() })
  .refine((s) => s.loadType === "bodyweight" || s.loadValue > 0, { message: ZERO_LOAD, path: ["loadValue"] });

/**
 * An edit of a logged set: the fields the set form changes. The set keeps its number, time, unit and plate kg; the
 * server decides the too-heavy flag. Undo sends the values the edit answered. A kg or plates set needs a load above 0
 * (the server knows the set's unit).
 */
export const updateSetSchema = setFields.pick({ reps: true, loadValue: true, extraKg: true, isFailure: true, isPartial: true, isGoodForm: true }).extend({ id: uuid });

/** Swap of a routine exercise of the open workout for another exercise (this workout only, D-080). */
export const swapExerciseSchema = z.object({ sessionId: uuid, exerciseId: uuid, swapExerciseId: uuid });

/** Swap back, Later and Back: the routine exercise of the open workout they change (D-080). */
export const changeExerciseSchema = swapExerciseSchema.pick({ sessionId: true, exerciseId: true });

// The server files a workout on its own today (D-054); a `date` sent by an older page is dropped here.
export const addSessionSchema = z.object({
  id: newId,
  splitDayId: uuid.optional().nullable(),
  isDeload: z.boolean().default(false),
});

// The server counts the duration from the workout's own timer (D-039). The notes are saved on their own, as they change.
export const finishSessionSchema = z.object({ id: uuid });

/**
 * A change of an open workout's notes (D-040): the notes the screen showed (`from`, null for none) and the new ones
 * (`to`). The server writes `to` only while the stored notes still equal `from`, so a change made on another device in
 * between is never lost.
 */
export const saveSessionNotesSchema = z
  .object({ id: uuid, notes: z.object({ from: z.string().max(GYM_LIMITS.sessionNotes).nullable(), to: sessionNote }).strict() })
  .refine((v) => (v.notes.from ?? "") !== (v.notes.to ?? ""), NOTHING_TO_SAVE);

const weekSunday = isoDate.refine((d) => weekday(d) === 0, "A deload week starts on a Sunday");

/** The last and the next deload week, each the Sunday that starts the week (Sunday to Saturday). */
export const saveDeloadWeeksSchema = z
  .object({ last: weekSunday.nullable(), next: weekSunday.nullable() })
  .refine((v) => !v.last || !v.next || v.next > v.last, { message: DELOAD_ORDER, path: ["next"] });

/** Undo of saving the deload weeks: the weeks that save removed come back and the weeks it added go. */
export const restoreDeloadWeeksSchema = z.object({ add: z.array(weekSunday).max(60), remove: z.array(weekSunday).max(60) });

/** One workout by id: Pause, Resume, Cancel and the Undo of Finish. */
export const sessionIdSchema = z.object({ id: uuid });

/**
 * Undo of cancelling a workout, or of a Finish that deleted an empty one: the session as it was, with all its sets (same
 * ids and times) and its timer (the seconds counted, and whether it was running).
 */
export const restoreSessionSchema = z.object({
  id: uuid.optional(),
  createdAt: setFields.shape.createdAt,
  date: isoDate,
  splitDayId: uuid.optional().nullable(),
  isDeload: z.boolean(),
  notes: sessionNote,
  timerSeconds: z.number().int().min(0).max(1_000_000).default(0),
  timerRunning: z.boolean().default(false),
  // A set put back as it was stored, so the new-set rule of addSetSchema does not apply.
  // The plate kg each plate set was logged with (D-054), as the delete answered it; the same bound as the exercise's own
  // plate weight, and only for the caller's own rows, which are all this ever writes.
  sets: z.array(setFields.omit({ sessionId: true }).required({ setOrder: true }).extend({ plateKg: savePlateWeightSchema.shape.kg.optional() })).max(300),
  // The workout's swaps and Later marks (D-080), in the order they show; a slot once, `swapExerciseId` null for a move only.
  changes: z.array(z.object({ exerciseId: uuid, swapExerciseId: uuid.nullable(), moved: z.boolean() })).max(60).default([]),
});

export const addCustomExerciseSchema = z.object({
  id: newId,
  name: z.string().trim().min(EXERCISE_NAME_MIN, NAME_TOO_SHORT).max(GYM_LIMITS.exerciseName).refine(visible, NAME_REQUIRED),
  muscleGroup: z.enum([...MUSCLE_GROUP_KEYS, "other"]),
  equipmentType: z.enum(EQUIPMENT_TYPES),
});

/** Edit and Undo of a delete both name the exercise by id; Undo of a delete puts the same id back. */
export const customExerciseWithIdSchema = addCustomExerciseSchema.extend({ id: uuid });

/** Undo of a delete: the exercise as it was, with the "1 plate = X kg" the delete answered (null or left out: none). */
export const restoreCustomExerciseSchema = customExerciseWithIdSchema.extend({ plateKg: savePlateWeightSchema.shape.kg.optional() });

export const saveSplitDaySchema = z.object({
  id: uuid,
  name: z.string().trim().min(1, NAME_REQUIRED).max(GYM_LIMITS.dayName).refine(visible, NAME_REQUIRED),
  isRest: z.boolean(),
  exercises: z
    .array(
      z
        .object({
          exerciseId: uuid,
          targetSets: z.number().int(ROUTINE_RANGE).min(1, ROUTINE_RANGE).max(GYM_LIMITS.targetSets, ROUTINE_RANGE),
          minReps: z.number().int(ROUTINE_RANGE).min(1, ROUTINE_RANGE).max(GYM_LIMITS.targetReps, ROUTINE_RANGE),
          maxReps: z.number().int(ROUTINE_RANGE).min(1, ROUTINE_RANGE).max(GYM_LIMITS.targetReps, ROUTINE_RANGE),
        })
        .refine((e) => e.minReps <= e.maxReps, MIN_OVER_MAX),
    )
    .max(20)
    .refine((list) => new Set(list.map((e) => e.exerciseId)).size === list.length, "Duplicate exercise"),
});

export type AddSetInput = z.infer<typeof addSetSchema>;
export type UpdateSetInput = z.infer<typeof updateSetSchema>;
export type SwapExerciseInput = z.infer<typeof swapExerciseSchema>;
export type ChangeExerciseInput = z.infer<typeof changeExerciseSchema>;
export type AddSessionInput = z.infer<typeof addSessionSchema>;
export type RestoreSessionInput = z.infer<typeof restoreSessionSchema>;
export type FinishSessionInput = z.infer<typeof finishSessionSchema>;
export type SaveSessionNotesInput = z.infer<typeof saveSessionNotesSchema>;
export type AddCustomExerciseInput = z.infer<typeof addCustomExerciseSchema>;
export type CustomExerciseWithIdInput = z.infer<typeof customExerciseWithIdSchema>;
export type RestoreCustomExerciseInput = z.infer<typeof restoreCustomExerciseSchema>;
export type SaveSplitDayInput = z.infer<typeof saveSplitDaySchema>;
export type RestoreDeloadWeeksInput = z.infer<typeof restoreDeloadWeeksSchema>;
export type SavePlateWeightInput = z.infer<typeof savePlateWeightSchema>;
