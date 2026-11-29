"use server";

import { requireUser } from "@/server/auth";
import { addDays, toISODate } from "@/lib/format-date";
import { metricDayEditable } from "@/lib/rules";
import { uuid } from "@/lib/validations/common";
import { CATEGORY_GONE } from "@/lib/validations/categories";
import { changedSince, Refusal, respond } from "@/lib/validations/result";
import { alreadyExists } from "@/lib/rules";
import {
  addShoppingItemSchema,
  addMealSchema,
  saveWeightSchema,
  ONLY_TODAY_AND_YESTERDAY,
  copyMealsSchema,
  deleteMealsSchema,
  restoreMealSchema,
  restoreWeightSchema,
  renameShoppingCategorySchema,
  reorderShoppingCategoriesSchema,
  shoppingCategoryNameSchema,
  restoreShoppingItemsSchema,
  revertShoppingCategorySchema,
  setWaterSchema,
  toggleShoppingItemSchema,
  unmergeShoppingItemSchema,
  updateNutritionTargetsSchema,
  updateShoppingItemSchema,
  updateStepsSchema,
} from "@/lib/validations/food";
import {
  addShoppingCategory,
  addShoppingItem,
  clearBoughtShoppingItems,
  deleteMeal,
  deleteShoppingCategory,
  deleteShoppingItem,
  deleteWeightEntry,
  addMeal,
  copyMeals,
  renameShoppingCategory,
  reorderShoppingCategories,
  restoreMeal,
  restoreShoppingItems,
  restoreWeightEntry,
  revertShoppingCategory,
  saveWeightEntry,
  toggleShoppingItem,
  unmergeShoppingItem,
  updateDailySteps,
  updateDailyWater,
  updateNutritionTargets,
  updateShoppingItem,
} from "@/lib/food";

/** Meals are written for today or yesterday only; older days are history. */
function assertWritableDay(date: string) {
  if (!metricDayEditable(date, toISODate())) throw new Refusal(ONLY_TODAY_AND_YESTERDAY);
}

/** Water, steps and weight are saved for today only (Europe/Bucharest): they are measured on the day. */
function assertToday(date: string) {
  if (date !== toISODate()) throw new Refusal("Only today can be changed.");
}

/**
 * Adds a meal; a repeat of the same add (same id) answers the meal already there with `repeated`, an id another user
 * holds is refused.
 */
export async function addMealAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const parsed = addMealSchema.parse(rawInput);
    assertWritableDay(parsed.date);
    const { meal, repeated } = await addMeal(userId, parsed);
    if (!meal) throw new Refusal("This meal could not be saved.");
    return { meal, repeated };
  });
}

/** Deletes the caller's meals among `mealIds` (one for a row's Delete, several for the Undo of a log or a copy); answers the deleted rows. */
export async function deleteMealAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    return { deleted: await deleteMeal(userId, deleteMealsSchema.parse(rawInput).mealIds, assertWritableDay) };
  });
}

/**
 * Copies the given meals of yesterday into today (both days from the server's clock, never the page) under the ids the
 * device made; a repeat of the same copy adds nothing and answers the meals already there. Answers the meals.
 */
export async function copyYesterdayMealsAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const { copies } = copyMealsSchema.parse(rawInput);
    const today = toISODate();
    const meals = await copyMeals(userId, addDays(today, -1), today, copies);
    if (meals.length === 0) throw new Refusal("Yesterday has no meals to copy.");
    return { meals };
  });
}

/** Undo of a delete. */
export async function restoreMealAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const parsed = restoreMealSchema.parse(rawInput);
    assertWritableDay(parsed.date);
    const meal = await restoreMeal(userId, parsed);
    if (meal === undefined) throw new Refusal("This meal could not be restored.");
    return { meal };
  });
}

/**
 * Sets today's weight (creates or changes it). An id another weigh-in already holds (another user's, or one of the
 * caller's other days) is refused like a meal's, whether or not today has a weigh-in yet; a replay of the same save is not,
 * and answers `repeated`.
 */
export async function saveWeightAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const input = saveWeightSchema.parse(rawInput);
    assertToday(input.date);
    const { entry, previous, repeated } = await saveWeightEntry(userId, input);
    if (!entry) throw new Refusal("This weight could not be saved.");
    return { entry, previous, repeated };
  });
}

/** Deletes a weigh-in of any day: a past entry can still go, and its Undo puts it back. */
export async function deleteWeightAction(id: string) {
  return respond(async () => {
    const userId = await requireUser();
    await deleteWeightEntry(userId, uuid.parse(id));
    return {};
  });
}

/** Undo of a delete. */
export async function restoreWeightAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const entry = await restoreWeightEntry(userId, restoreWeightSchema.parse(rawInput));
    if (entry === undefined) throw new Refusal("This weight entry could not be restored.");
    return { entry };
  });
}

/**
 * Sets today's water total, only while it still holds the value the screen showed (else refused with CHANGED_ELSEWHERE);
 * a quick tap sends the total it showed and the new one.
 */
export async function setWaterAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const input = setWaterSchema.parse(rawInput);
    assertToday(input.date);
    return updateDailyWater(userId, input.date, input.waterMl);
  });
}

/** Sets today's steps, only while they still hold the value the screen showed. */
export async function updateStepsAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const input = updateStepsSchema.parse(rawInput);
    assertToday(input.date);
    return updateDailySteps(userId, input.date, input.steps);
  });
}

/** Saves the goals the edit changed, and only those, while each still holds the value the edit showed. */
export async function updateTargetsAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    return { targets: await updateNutritionTargets(userId, updateNutritionTargetsSchema.parse(rawInput)) };
  });
}

export async function addShoppingItemAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    return addShoppingItem(userId, addShoppingItemSchema.parse(rawInput));
  });
}

/** Undo of an add that merged into an item on the list: that item comes back as it was, under its own id. */
export async function unmergeShoppingItemAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    return unmergeShoppingItem(userId, unmergeShoppingItemSchema.parse(rawInput));
  });
}

/** A tick; its Undo also sends the time the box had before (`checkedAt`), so the row goes back to its place. */
export async function toggleShoppingItemAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const input = toggleShoppingItemSchema.parse(rawInput);
    const item = await toggleShoppingItem(userId, input.id, input.isBought);
    return { item };
  });
}

export async function deleteShoppingItemAction(id: string) {
  return respond(async () => {
    const userId = await requireUser();
    const deleted = await deleteShoppingItem(userId, uuid.parse(id));
    return { deleted };
  });
}

/** Clears the bought items the screen shows (their ids), not every bought item the server holds. */
export async function clearBoughtItemsAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const { itemIds } = restoreShoppingItemsSchema.parse(rawInput);
    return { deletedCount: (await clearBoughtShoppingItems(userId, itemIds)).length };
  });
}

export async function restoreShoppingItemsAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const { itemIds } = restoreShoppingItemsSchema.parse(rawInput);
    const restored = await restoreShoppingItems(userId, itemIds);
    if (restored.items.length === 0) throw new Refusal("Item not found.");
    return restored;
  });
}

export async function updateShoppingItemAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    return { item: await updateShoppingItem(userId, updateShoppingItemSchema.parse(rawInput)) };
  });
}

export async function addShoppingCategoryAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const { kind, name } = shoppingCategoryNameSchema.parse(rawInput);
    if (!(await addShoppingCategory(userId, name, kind))) throw new Refusal(alreadyExists(name));
    return { name };
  });
}

export async function reorderShoppingCategoriesAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const { kind, names } = reorderShoppingCategoriesSchema.parse(rawInput);
    await reorderShoppingCategories(userId, names, kind);
    return {};
  });
}

export async function renameShoppingCategoryAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const { kind, from, to } = renameShoppingCategorySchema.parse(rawInput);
    const change = await renameShoppingCategory(userId, from, to, kind);
    if (!change) throw new Refusal(CATEGORY_GONE);
    return { change };
  });
}

export async function deleteShoppingCategoryAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const { kind, name } = shoppingCategoryNameSchema.parse(rawInput);
    const change = await deleteShoppingCategory(userId, name, kind);
    if (!change) throw new Refusal(CATEGORY_GONE);
    return { change };
  });
}

export async function revertShoppingCategoryAction(rawInput: unknown) {
  return respond(async () => {
    const userId = await requireUser();
    const { kind, ...input } = revertShoppingCategorySchema.parse(rawInput);
    const done = await revertShoppingCategory(userId, input, kind);
    if (!done) throw new Refusal(changedSince(input.current));
    return done;
  });
}
