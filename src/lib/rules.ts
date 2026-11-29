import { addDays } from "./format-date";
import { formatNumber, roundTo } from "./number-format";

// Plain rules the browser needs as well as the server. They live here, away from the zod schemas, so client code
// that imports them does not pull the whole validation library into the page's JavaScript.

/** Meals (by hand or from the assistant's chat) can be added or changed for today and yesterday only; older days are history. */
export const metricDayEditable = (date: string, today: string) => date <= today && date >= addDays(today, -1);

export type Priority = "low" | "medium" | "high";

/** Priority is derived from the price: under 250 low, under 750 medium, otherwise high. */
export function priorityForPrice(price: number): Priority {
  return price < 250 ? "low" : price < 750 ? "medium" : "high";
}

/** What a value that is not a number answers (zod's invalid number, here and in the forms). */
export const MUST_BE_A_NUMBER = "Must be a number";

/** What a text longer than its limit answers. */
export const tooLong = (max: number) => `Too long (max ${max})`;

/** Whether a text has a character the user can see: zero-width characters and spaces alone do not count. */
export const visible = (text: string) => /[^\s\u200B-\u200D\u2060\uFEFF]/.test(text);

/**
 * Whether a number has at most two decimals (the tables keep two): it lies within float noise of its nearest hundredth
 * (`roundTo`). 78.4 * 100 is 7840.000000000001, so Number.isInteger(value * 100) would refuse 78.4.
 */
export const twoDecimals = (value: number) => Math.abs(value - roundTo(value, 2)) * 100 < 1e-6;
/** What a number with more than two decimals answers, in the forms and on the server. */
export const TWO_DECIMALS = "Maximum two decimal places";

/** A name the user gave is taken already. */
export const alreadyExists = (name: string) => `"${name}" already exists.`;

/** The refusal of a change to a task that is gone (deleted on another device); the page closes its edit form on it. */
export const TODO_GONE = "This task no longer exists.";

/** The refusal for an item that is not there (deleted on another device, or another user's): the client drops its row. */
export const WISHLIST_ITEM_GONE = "This item no longer exists.";

/**
 * The limits of a logged set, one plate's kg, the sets of one exercise in a workout, a set's and a workout's note, an exercise's name
 * and a day's name (the varchar(255), varchar(500), varchar(120) and varchar(100) columns), and a day's routine (target
 * sets and reps of each exercise), shared by the forms and the server.
 */
export const GYM_LIMITS = {
  reps: 200,
  load: 1000,
  extra: 300,
  plateKg: 100,
  sets: 50,
  setNotes: 255,
  sessionNotes: 500,
  exerciseName: 120,
  dayName: 100,
  targetSets: 10,
  targetReps: 100,
} as const;
/** The fewest characters of an exercise's name. */
export const EXERCISE_NAME_MIN = 2;

/** What a weight below zero answers, in the set form and on the server. */
export const NOT_NEGATIVE = "Can't be negative";
/** What a set's reps outside 1 to the limit, or not whole, answer, in the set form and on the server. */
export const REPS_RANGE = `Reps must be a whole number from 1 to ${GYM_LIMITS.reps}`;
/** What a set's weight above the limit answers, in the set form and on the server. */
export const AT_MOST_LOAD = `Value can be at most ${formatNumber(GYM_LIMITS.load)}`;
/** What a routine's target sets or reps outside their limits, or not whole, answer, in the day editor and on the server. */
export const ROUTINE_RANGE = `Sets must be whole numbers from 1 to ${GYM_LIMITS.targetSets} and reps from 1 to ${GYM_LIMITS.targetReps}`;
/** What a routine row whose min reps are above its max reps answers, in the day editor and on the server. */
export const MIN_OVER_MAX = "Min reps must not exceed max reps";
/** What a day's or an exercise's name with nothing visible answers, in the gym forms and on the server. */
export const NAME_REQUIRED = "Name is required";
/** What an exercise name shorter than the minimum answers, in the new exercise form and on the server. */
export const NAME_TOO_SHORT = `The name must have at least ${EXERCISE_NAME_MIN} characters`;
/** What a next deload week not after the last one answers, in the deload dialog and on the server. */
export const DELOAD_ORDER = "The next deload must come after the last one";
/** What a plate weight of 0 or less answers, in the plate weight form and on the server. */
export const MORE_THAN_ZERO = "Must be more than 0";
/** What a plate weight above the limit answers, in the plate weight form and on the server. */
export const AT_MOST_PLATE_KG = `Must be at most ${GYM_LIMITS.plateKg}`;
/** Why a kg or plates set with a value of 0 cannot be logged (a bodyweight set can), in the set form and on the server. */
export const ZERO_LOAD = "Enter a value above 0, or pick BW";
/**
 * What a change of a workout's notes answers when the stored notes are no longer the ones the screen showed (D-040): the
 * client then takes the server's notes as the ones its next save changes from.
 */
export const NOTES_CHANGED = "These notes changed on another device. Check them and try again.";
/** What a set, a Finish, a Pause or a Resume on a finished workout answers (D-039): it is history now. */
export const WORKOUT_FINISHED = "This workout is already finished.";
/** What a workout that is not the user's (or no longer there) answers: the same words whoever owns it. */
export const WORKOUT_GONE = "Workout not found.";
/**
 * What the page says when the workout in hand ended elsewhere (finished or cancelled on another device or in another
 * tab): seen on a refresh (D-034), or as the reason a write of it was refused (`WORKOUT_FINISHED`, `WORKOUT_GONE`).
 */
export const WORKOUT_ENDED_ELSEWHERE = "This workout was finished or cancelled elsewhere.";
/** What deleting a set that is no longer there answers: the client then has nothing to put back. */
export const SET_GONE = "Set not found.";
/**
 * A workout's notes as the server saves them: trimmed, `null` when nothing visible is left, or the too-long refusal.
 * The notes field compares its text with this too, so it sends nothing the server would answer with NOTHING_TO_SAVE;
 * the server's `sessionNote` calls it, so the device and the server keep one rule.
 */
export function sessionNoteValue(text: string): { value: string | null } | { problem: string } {
  const trimmed = text.trim();
  if (trimmed.length > GYM_LIMITS.sessionNotes) return { problem: tooLong(GYM_LIMITS.sessionNotes) };
  return { value: visible(trimmed) ? trimmed : null };
}

/**
 * The spaces an exercise name collapses, as one regular expression for both sides: `exerciseNameKey` here and `nameKey`
 * in `src/lib/gym.ts`, which hands this same text to Postgres. A list, not `\s`: JavaScript's `\s` takes every Unicode
 * space and Postgres's takes a different set (not the no-break space), so the two would split one name into two.
 */
export const NAME_SPACES = "[ \\t\\n\\v\\f\\r\\u00a0]+";

/**
 * An exercise name as two names are compared: inner spaces collapsed, case and a trailing "." ignored, so "Bench  press",
 * "bench press." and "BENCH PRESS" are one name. The server compares the same way in SQL (`nameKey` in `src/lib/gym.ts`).
 */
export const exerciseNameKey = (name: string) =>
  name
    .replace(new RegExp(NAME_SPACES, "g"), " ")
    .replace(/^ | $/g, "")
    .replace(/ ?\.$/, "")
    .toLowerCase();

/** One day of water holds at most this much; quick taps and totals stop here. */
export const MAX_WATER_ML = 20000;
/** The most steps a day (or a step goal) can hold: the log and the goal share one limit. */
export const MAX_STEPS = 200000;
/** The most one meal can hold; the Health form checks them through `mealAmountsProblem` before it saves. */
export const MEAL_LIMITS = { calories: 10000, macroGrams: 1000 } as const;
export const MEAL_CALORIES_TOO_HIGH = `Calories must be ${formatNumber(MEAL_LIMITS.calories)} or less`;
export const MEAL_MACROS_TOO_HIGH = `Protein, carbs and fat must each be ${formatNumber(MEAL_LIMITS.macroGrams)} g or less`;
export const MEAL_CALORIES_NEGATIVE = "Calories can't be negative";
export const MEAL_MACROS_NEGATIVE = "Protein, carbs and fat can't be negative";

/** One amount of a meal as the form and the server check it: its refusal, or undefined when it is fine (calories must also be whole). */
export function mealAmountProblem(field: "calories" | "protein" | "carbs" | "fat", value: number): string | undefined {
  if (field === "calories") {
    if (!Number.isInteger(value)) return MUST_BE_A_NUMBER;
    if (value < 0) return MEAL_CALORIES_NEGATIVE;
    if (value > MEAL_LIMITS.calories) return MEAL_CALORIES_TOO_HIGH;
    return undefined;
  }
  if (!Number.isFinite(value)) return MUST_BE_A_NUMBER;
  if (value < 0) return MEAL_MACROS_NEGATIVE;
  if (value > MEAL_LIMITS.macroGrams) return MEAL_MACROS_TOO_HIGH;
  return undefined;
}

/** A meal's amounts as the Health meal form checks them: the first refusal, in the order calories, protein, carbs, fat. */
export function mealAmountsProblem(amounts: { calories: number; protein: number; carbs: number; fat: number }): string | undefined {
  for (const field of ["calories", "protein", "carbs", "fat"] as const) {
    const problem = mealAmountProblem(field, amounts[field]);
    if (problem) return problem;
  }
  return undefined;
}

/**
 * Whether a meal holds anything once stored: its calories, or a macro that is not 0 at the one decimal the table keeps
 * (0.04 g is stored as 0.0). The form's Save asks the same, so the page and the server never disagree.
 */
export const mealHasValue = (meal: { calories: number; protein: number; carbs: number; fat: number }) =>
  meal.calories > 0 || [meal.protein, meal.carbs, meal.fat].some((grams) => roundTo(grams, 1) > 0);

/** The range each daily goal can take; the Health forms check the same ranges before they save. */
export const GOAL_RANGES = {
  calories: { min: 500, max: 10000 },
  proteinGrams: { min: 20, max: 500 },
  carbsGrams: { min: 0, max: 1000 },
  fatGrams: { min: 0, max: 400 },
  waterMl: { min: 500, max: 15000 },
  steps: { min: 1000, max: MAX_STEPS },
} as const;
/** The answer when a stored number is no longer the one the screen showed: another device changed it first. */
export const CHANGED_ELSEWHERE = "This changed on another device. Check the new value and try again.";

/** The most items one Clear bought takes off the list, and its Undo puts back, at once. */
export const MAX_CLEARED = 5000;
/** The answer to an edit of an item that has left the list (deleted on another device): the form closes. */
export const SHOPPING_ITEM_GONE = "This item is no longer on the list.";
/**
 * The answer to a delete of a weigh-in that is no longer there (deleted on another device, or not the user's): the one
 * refusal the weight card counts as done, like SHOPPING_ITEM_GONE on the shopping list.
 */
export const WEIGHT_ENTRY_GONE = "This weigh-in was already deleted.";
