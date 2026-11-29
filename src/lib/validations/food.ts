import { z } from "zod";
import { categorySchema } from "./categories";
import { toISODate } from "@/lib/format-date";
import {
  GOAL_RANGES,
  MAX_CLEARED,
  MAX_MEAL_IDS,
  MAX_STEPS,
  MAX_WATER_ML,
  mealAmountProblem,
  mealHasValue,
  twoDecimals,
  TWO_DECIMALS,
  visible,
} from "@/lib/rules";
import { FUTURE_DATE, isoDate, newId, NOTHING_TO_SAVE, uuid } from "./common";

/** One amount of a meal, checked with `mealAmountProblem` (src/lib/rules.ts), the rule the Health form checks too. */
const mealAmount = (field: Parameters<typeof mealAmountProblem>[0]) =>
  z.number().superRefine((value, ctx) => {
    const message = mealAmountProblem(field, value);
    if (message) ctx.addIssue({ code: "custom", message });
  });

const mealFields = z.object({
  date: isoDate,
  // The form's Name field is optional and the assistant names its own meals; a meal with no name is "Meal" (D-081).
  name: z.string().trim().min(1).max(120).refine(visible, "Name is required").default("Meal"),
  calories: mealAmount("calories"),
  protein: mealAmount("protein"),
  carbs: mealAmount("carbs"),
  fat: mealAmount("fat"),
  isEstimated: z.boolean().default(false).optional(),
});

export const addMealSchema = mealFields.extend({ id: newId }).refine(mealHasValue, "Enter calories or a macro above 0");

/** The meals one delete removes: a row's Delete sends one, the Undo of a log or a copy sends all it added. */
export const deleteMealsSchema = z.object({ mealIds: z.array(uuid).min(1).max(MAX_MEAL_IDS) }).strict();

/**
 * Yesterday's meals to copy: each source meal and the id its copy gets, made on the device (D-040), so a repeat of the
 * same copy adds nothing.
 */
export const copyMealsSchema = z
  .object({ copies: z.array(z.object({ from: uuid, id: uuid }).strict()).min(1).max(MAX_MEAL_IDS) })
  .strict()
  .refine(({ copies }) => new Set(copies.map((c) => c.from)).size === copies.length && new Set(copies.map((c) => c.id)).size === copies.length, "Each meal can be copied once");

/** Undo of a delete: the same meal, under its old id and time. */
export const restoreMealSchema = mealFields.extend({ id: uuid, createdAt: z.string().datetime().optional() });

const WEIGHT_RANGE = "The weight must be between 20 and 500 kg";

const weightKilograms = z.number("Please enter a valid weight").min(20, WEIGHT_RANGE).max(500, WEIGHT_RANGE).refine(twoDecimals, TWO_DECIMALS);

/**
 * One weigh-in a day: saving a day that already has one replaces its kilograms. The Undo of an edit also sends `from`,
 * the value it undoes: it writes only while the day still holds that value (D-040).
 */
export const saveWeightSchema = z
  .object({
    id: newId,
    // A weigh-in is a measurement: it cannot be in the future.
    date: isoDate.refine((date) => date <= toISODate(), FUTURE_DATE),
    kilograms: weightKilograms,
    from: weightKilograms.optional(),
  })
  .strict();

/** Undo of a delete: the same weigh-in, under its old id. */
export const restoreWeightSchema = saveWeightSchema.omit({ from: true }).extend({ id: uuid });

const goal = ({ min, max }: { min: number; max: number }) => z.number().int().min(min).max(max);
const targetFields = {
  calories: goal(GOAL_RANGES.calories),
  proteinGrams: goal(GOAL_RANGES.proteinGrams),
  carbsGrams: goal(GOAL_RANGES.carbsGrams),
  fatGrams: goal(GOAL_RANGES.fatGrams),
  waterMl: goal(GOAL_RANGES.waterMl),
  steps: goal(GOAL_RANGES.steps),
};
const anySet = (values: unknown[]) => values.some((value) => value !== undefined);

/** The answer for a meal written into a day older than yesterday: older days are history. */
export const ONLY_TODAY_AND_YESTERDAY = "Only today and yesterday can be changed.";

/**
 * One number an edit changes: the value the screen showed (`from`) and the new one (`to`). The server writes `to` only
 * while the stored value still equals `from`, so a change made on another device in between is never lost (D-040).
 */
export type ValueChange = { from: number; to: number };
const valueChange = (to: z.ZodNumber) => z.object({ from: z.number().int().min(0).max(2 ** 31 - 1), to }).strict();

const goalChanges = Object.fromEntries(
  Object.entries(targetFields).map(([key, range]) => [key, valueChange(range).optional()]),
) as { [K in keyof typeof targetFields]: z.ZodOptional<ReturnType<typeof valueChange>> };

/** The daily goals: an edit sends only the ones it changes, each with the value it showed, and only those are written. */
export const updateNutritionTargetsSchema = z.object(goalChanges).refine((goals) => anySet(Object.values(goals)), NOTHING_TO_SAVE);

/** The day's water or steps total (a quick tap sends the total it showed and the new one); the goals are set in Edit goals. */
export const setWaterSchema = z.object({ date: isoDate, waterMl: valueChange(z.number().int().min(0).max(MAX_WATER_ML)) }).strict();
export const updateStepsSchema = z.object({ date: isoDate, steps: valueChange(z.number().int().min(0).max(MAX_STEPS)) }).strict();

/** The most one shopping item can hold: an add or a merge that would pass it is refused. */
export const MAX_SHOPPING_AMOUNT = 1000;
/** How many names each of the two shopping lists (categories, units) holds at most. */
export const MAX_SHOPPING_NAMES = 200;
const shoppingAmount = z.number().min(0.01).max(MAX_SHOPPING_AMOUNT).refine(twoDecimals, TWO_DECIMALS);
const shoppingItemFields = z.object({
  name: z.string().trim().min(1).max(120).refine(visible, "Name is required"),
  amount: shoppingAmount.default(1),
  unit: z.string().trim().toLowerCase().min(1).max(30).default("pcs"),
  category: categorySchema.default("other"),
});

export const addShoppingItemSchema = shoppingItemFields.extend({ id: newId });

export const updateShoppingItemSchema = shoppingItemFields.extend({ id: uuid });

/** Undo of an add that merged: the merged row (`id`) and the row it replaced, as it was. */
export const unmergeShoppingItemSchema = z.object({
  id: uuid,
  before: shoppingItemFields.extend({ id: uuid, isBought: z.boolean(), checkedAt: z.coerce.date().nullable() }),
});

/** The two lists of names the user manages on the shopping list; "other" and "pcs" are their built-in fallbacks. */
const shoppingKindSchema = z.enum(["category", "unit"]).default("category");
type ShoppingKind = z.infer<typeof shoppingKindSchema>;

/** Names the user manages: never the list's built-in fallback, and a unit fits its column (30 characters). */
const managed = <T extends { kind: ShoppingKind }>(schema: z.ZodType<T>, names: (v: T) => string[]) =>
  schema
    .refine((v) => v.kind !== "category" || !names(v).includes("other"), '"other" is built in')
    .refine((v) => v.kind !== "unit" || !names(v).includes("pcs"), '"pcs" is built in')
    .refine((v) => v.kind !== "unit" || names(v).every((n) => n.length <= 30), "Too long (max 30)");

export const shoppingCategoryNameSchema = managed(z.object({ kind: shoppingKindSchema, name: categorySchema }), (v) => [v.name]);
export const reorderShoppingCategoriesSchema = managed(
  z.object({
    kind: shoppingKindSchema,
    names: z.array(categorySchema).max(MAX_SHOPPING_NAMES).refine((n) => new Set(n).size === n.length, "Names must be unique"),
  }),
  (v) => v.names,
);
export const renameShoppingCategorySchema = managed(
  z.object({ kind: shoppingKindSchema, from: categorySchema, to: categorySchema }),
  (v) => [v.from, v.to],
).refine((v) => v.from !== v.to, { message: "That is already its name", path: ["to"] });

/**
 * Undo of a rename or delete: what the change reported, sent back as it was. A unit change also reports the rows it
 * merged into another (`merges`: the target's values before) and the amounts it converted (`amounts`: the old ones).
 */
export const revertShoppingCategorySchema = managed(
  z.object({
    kind: shoppingKindSchema,
    name: categorySchema,
    current: categorySchema,
    sortOrder: z.number().int(),
    itemIds: z.array(uuid).max(MAX_CLEARED),
    dropCurrent: z.boolean(),
    merges: z
      .array(z.object({ id: uuid, into: uuid, amount: shoppingAmount, category: categorySchema, isBought: z.boolean() }))
      .max(MAX_CLEARED)
      .default([]),
    amounts: z.array(z.object({ id: uuid, amount: shoppingAmount })).max(MAX_CLEARED).default([]),
  }),
  (v) => [v.name],
);

/** A tick or an untick: the server stamps when the box changed, which orders the list. */
export const toggleShoppingItemSchema = z.object({ id: uuid, isBought: z.boolean() });

export const restoreShoppingItemsSchema = z.object({ itemIds: z.array(uuid).min(1).max(MAX_CLEARED) });

export type RestoreMealInput = z.infer<typeof restoreMealSchema>;
export type SaveWeightInput = z.infer<typeof saveWeightSchema>;
export type RestoreWeightInput = z.infer<typeof restoreWeightSchema>;
export type AddMealInput = z.infer<typeof addMealSchema>;
export type UpdateNutritionTargetsInput = z.infer<typeof updateNutritionTargetsSchema>;
export type AddShoppingItemInput = z.infer<typeof addShoppingItemSchema>;
export type UpdateShoppingItemInput = z.infer<typeof updateShoppingItemSchema>;
export type UnmergeShoppingItemInput = z.infer<typeof unmergeShoppingItemSchema>;
export type RevertShoppingCategoryInput = Omit<z.infer<typeof revertShoppingCategorySchema>, "kind">;
