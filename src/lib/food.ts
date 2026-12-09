import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, max, ne, or, sql } from "drizzle-orm";
import { db } from "@/server/db";
import {
  dailyMetrics,
  meals,
  nutritionTargets,
  shoppingCategories,
  shoppingItems,
  shoppingUnits,
  weightEntries,
} from "@/db/schema";
import {
  AddShoppingItemInput,
  AddMealInput,
  SaveWeightInput,
  RestoreMealInput,
  RestoreWeightInput,
  UnmergeShoppingItemInput,
  UpdateShoppingItemInput,
  UpdateNutritionTargetsInput,
  MAX_SHOPPING_AMOUNT,
  MAX_SHOPPING_NAMES,
  type RevertShoppingCategoryInput,
  type ValueChange,
} from "./validations/food";
import { CHANGED_ELSEWHERE, MAX_MEAL_IDS, SHOPPING_ITEM_GONE, WEIGHT_ENTRY_GONE } from "./rules";
import { changedSince, Refusal } from "./validations/result";
import { ensureUserNutritionTargets } from "./food-seed";
import type { CategoryChange } from "./categories";
import { compareShopping } from "./check-order";
import { addDays } from "./format-date";
import { HISTORY_DAYS } from "./health-history";
import { formatAmount, roundTo } from "./number-format";
import { lockUser } from "./gym-seed";


export async function getNutritionTargets(userId: string) {
  return ensureUserNutritionTargets(userId);
}

/**
 * Writes only the goals the edit changed, and only while each still holds the value the edit showed (`from`); the others
 * keep their stored value. A missing row counts as the column defaults, which the screen showed. When any changed goal no
 * longer matches (another device changed it first), nothing is written and the edit is refused.
 */
export function updateNutritionTargets(userId: string, input: UpdateNutritionTargetsInput) {
  return db.transaction((tx) => writeTargets(tx, userId, input));
}

async function writeTargets(tx: Pick<typeof db, "insert" | "update">, userId: string, input: UpdateNutritionTargetsInput) {
  const changes = Object.entries(input).filter((entry): entry is [keyof typeof input, ValueChange] => entry[1] !== undefined);
  await tx.insert(nutritionTargets).values({ userId }).onConflictDoNothing();
  const [updated] = await tx
    .update(nutritionTargets)
    .set({ ...Object.fromEntries(changes.map(([key, change]) => [key, change.to])), updatedAt: new Date() })
    .where(and(eq(nutritionTargets.userId, userId), ...changes.map(([key, change]) => eq(nutritionTargets[key], change.from))))
    .returning();
  if (!updated) throw new Refusal(CHANGED_ELSEWHERE);
  return updated;
}

/** A day's meals, oldest first, with their totals: the one read of a day's meals, and no health data (D-086). */
export async function getDailyMeals(userId: string, date: string) {
  const dayMeals = await db
    .select()
    .from(meals)
    .where(and(eq(meals.userId, userId), eq(meals.date, date)))
    .orderBy(meals.createdAt);

  let totalCalories = 0;
  let totalProtein = 0;
  let totalCarbs = 0;
  let totalFat = 0;

  for (const m of dayMeals) {
    totalCalories += m.calories;
    totalProtein += Number(m.protein);
    totalCarbs += Number(m.carbs);
    totalFat += Number(m.fat);
  }

  return {
    date,
    meals: dayMeals,
    totals: {
      calories: totalCalories,
      protein: roundTo(totalProtein, 1),
      carbs: roundTo(totalCarbs, 1),
      fat: roundTo(totalFat, 1),
    },
  };
}

export async function getDailyFoodSummary(userId: string, date: string) {
  const [day, [metrics]] = await Promise.all([
    getDailyMeals(userId, date),
    db
      .select()
      .from(dailyMetrics)
      .where(and(eq(dailyMetrics.userId, userId), eq(dailyMetrics.date, date)))
      .limit(1),
  ]);
  return {
    ...day,
    metrics: metrics ?? {
      waterMl: 0,
      steps: 0,
      notes: null,
    },
  };
}

/**
 * Adds a meal under the id the device made, when it sent one: a repeat of the same add finds the row already there and
 * answers it, with `repeated`. An id another user's meal holds writes nothing and answers a null meal, so it neither
 * changes nor shows that row.
 */
export async function addMeal(userId: string, input: AddMealInput) {
  const created = await db
    .insert(meals)
    .values({
      id: input.id,
      userId,
      date: input.date,
      name: input.name,
      calories: input.calories,
      protein: input.protein.toFixed(1),
      carbs: input.carbs.toFixed(1),
      fat: input.fat.toFixed(1),
      isEstimated: input.isEstimated ?? false,
    })
    .onConflictDoNothing()
    .returning()
    .then((rows) => rows.at(0));
  if (created || !input.id) return { meal: created ?? null, repeated: false };

  const own = await db.select().from(meals).where(and(eq(meals.id, input.id), eq(meals.userId, userId)));
  return { meal: own.at(0) ?? null, repeated: own.length > 0 };
}

/** Undo of a delete: the meal comes back under its old id and time. A taken id gives back undefined. */
export async function restoreMeal(userId: string, input: RestoreMealInput) {
  const [restored] = await db
    .insert(meals)
    .values({
      id: input.id,
      userId,
      date: input.date,
      name: input.name,
      calories: input.calories,
      protein: input.protein.toFixed(1),
      carbs: input.carbs.toFixed(1),
      fat: input.fat.toFixed(1),
      isEstimated: input.isEstimated ?? false,
      createdAt: input.createdAt ? new Date(input.createdAt) : undefined,
    })
    .onConflictDoNothing()
    .returning();
  return restored;
}

/**
 * Foods logged before, newest first, one entry per name: the assistant's context and the meal form's recent foods.
 * Meals marked `forgotten` (the removed forget feature set it before c23e0cb; nothing writes it now) stay out of it.
 * `named` also leaves out the meals called "Meal" (any case), the name a meal gets when none was typed (D-081).
 */
export async function getPastFoods(userId: string, limit = 40, { named = false }: { named?: boolean } = {}) {
  const latest = db
    .selectDistinctOn([sql`lower(${meals.name})`], {
      name: meals.name,
      calories: meals.calories,
      protein: meals.protein,
      carbs: meals.carbs,
      fat: meals.fat,
      isEstimated: meals.isEstimated,
      createdAt: meals.createdAt,
    })
    .from(meals)
    .where(and(eq(meals.userId, userId), eq(meals.forgotten, false), named ? sql`lower(trim(${meals.name})) <> 'meal'` : undefined))
    .orderBy(sql`lower(${meals.name})`, desc(meals.createdAt))
    .as("latest");
  return db.select().from(latest).orderBy(desc(latest.createdAt)).limit(limit);
}

/**
 * Deletes the user's meals among `mealIds` in one statement and answers the deleted rows (another user's id and an id
 * already gone answer nothing). `assertDay` throws for a day that can no longer change, checked for each meal before
 * any is deleted, so a delete never outlives the day its Undo is allowed on.
 */
export async function deleteMeal(userId: string, mealIds: string[], assertDay?: (date: string) => void) {
  const own = and(inArray(meals.id, mealIds), eq(meals.userId, userId));
  if (assertDay) {
    const days = await db.selectDistinct({ date: meals.date }).from(meals).where(own);
    days.forEach(({ date }) => assertDay(date));
  }
  return db.delete(meals).where(own).returning();
}

/**
 * Copies the user's meals of `fromDate` named in `copies` into `toDate` in one transaction: each copy gets the id the
 * device made for it, the same name, macros and estimate mark, in the source's order, created now. A repeat of the same
 * copy finds the ids already there, adds nothing and answers those meals; a source that is not the user's, or not of
 * `fromDate`, is skipped, and an id another user holds writes nothing and is not shown. Answers the meals under the
 * given ids (none when nothing could be copied).
 */
export async function copyMeals(userId: string, fromDate: string, toDate: string, copies: { from: string; id: string }[]) {
  return db.transaction(async (tx) => {
    const source = await tx
      .select()
      .from(meals)
      .where(and(eq(meals.userId, userId), eq(meals.date, fromDate), inArray(meals.id, copies.map((c) => c.from))))
      .orderBy(meals.createdAt);
    if (source.length === 0) return [];
    const newIds = new Map(copies.map((c) => [c.from, c.id]));
    const now = Date.now();
    await tx
      .insert(meals)
      .values(
        source.map(({ id, name, calories, protein, carbs, fat, isEstimated }, i) => ({
          id: newIds.get(id),
          userId,
          date: toDate,
          name,
          calories,
          protein,
          carbs,
          fat,
          isEstimated,
          createdAt: new Date(now + i), // one tick apart, so the copies keep the source's order
        })),
      )
      .onConflictDoNothing();
    return tx
      .select()
      .from(meals)
      .where(and(eq(meals.userId, userId), eq(meals.date, toDate), inArray(meals.id, source.map(({ id }) => newIds.get(id)!))))
      .orderBy(meals.createdAt);
  });
}

/** The ids of the user's meals of `date`, oldest first, at most `MAX_MEAL_IDS` (what one copy takes). */
export async function listMealIds(userId: string, date: string) {
  const rows = await db
    .select({ id: meals.id })
    .from(meals)
    .where(and(eq(meals.userId, userId), eq(meals.date, date)))
    .orderBy(meals.createdAt)
    .limit(MAX_MEAL_IDS);
  return rows.map((r) => r.id);
}

/**
 * The calories and protein eaten per day over the last 90 days up to `today`, newest first, in one query. A day with no
 * meal has no row (a gap, not zero, D-050); only the read is bounded, every older meal stays in the table.
 */
export async function getDailyNutritionHistory(userId: string, today: string) {
  const rows = await db
    .select({ date: meals.date, calories: sql<string>`sum(${meals.calories})`, protein: sql<string>`sum(${meals.protein})` })
    .from(meals)
    .where(and(eq(meals.userId, userId), gte(meals.date, addDays(today, 1 - HISTORY_DAYS)), lte(meals.date, today)))
    .groupBy(meals.date)
    .orderBy(desc(meals.date));
  return rows.map((r) => ({ date: r.date, calories: Number(r.calories), protein: Number(r.protein) }));
}

/**
 * Sets a day's water or steps total, only while it still holds the value the screen showed (`from`; a day with no row
 * holds 0). Otherwise nothing is written and the save is refused. Answers the day's row.
 */
async function saveDayMetric(userId: string, date: string, metric: "waterMl" | "steps", amount: ValueChange) {
  return db.transaction(async (tx) => {
    await tx.insert(dailyMetrics).values({ userId, date }).onConflictDoNothing();
    const [metrics] = await tx
      .update(dailyMetrics)
      .set({ [metric]: amount.to })
      .where(and(eq(dailyMetrics.userId, userId), eq(dailyMetrics.date, date), eq(dailyMetrics[metric], amount.from)))
      .returning();
    if (!metrics) throw new Refusal(CHANGED_ELSEWHERE);
    return { metrics };
  });
}

export const updateDailyWater = (userId: string, date: string, waterMl: ValueChange) => saveDayMetric(userId, date, "waterMl", waterMl);

export const updateDailySteps = (userId: string, date: string, steps: ValueChange) => saveDayMetric(userId, date, "steps", steps);

/**
 * The days with water or steps logged in the last 90 days up to `today`, newest first (the History card's reach; the
 * cards' 7-day averages read the last 7 of them). Only the read is bounded: every older day stays in the table (D-050).
 */
export async function getDailyMetricsHistory(userId: string, today: string) {
  return db
    .select({ date: dailyMetrics.date, waterMl: dailyMetrics.waterMl, steps: dailyMetrics.steps })
    .from(dailyMetrics)
    .where(and(eq(dailyMetrics.userId, userId), gte(dailyMetrics.date, addDays(today, 1 - HISTORY_DAYS)), lte(dailyMetrics.date, today)))
    .orderBy(desc(dailyMetrics.date));
}

/**
 * Shopping List Operations
 */
/** The user's items still on the list. A row taken off it stays: a deleted or merged one until the next Clear bought, a cleared one for good as history (D-053). */
const onList = (userId: string) => and(eq(shoppingItems.userId, userId), isNull(shoppingItems.clearedAt));

/** One item on the list per name (any case) and unit (D-053): the rows an add, a restore or a unit change merges. */
const itemKey = (row: { name: string; unit: string }) => `${row.name.toLowerCase()}\u0000${row.unit}`;

/** The most bought items the page sends for the form's suggestions. */
const MAX_SHOPPING_HISTORY = 200;

const ITEM_NOT_SAVED = "This item could not be saved.";

const tooMuch = (name: string, amount: number, unit: string) =>
  new Refusal(`"${name}" would be ${formatAmount(amount, 2)} ${unit}; the most is ${formatAmount(MAX_SHOPPING_AMOUNT, 0)}.`);

/** Serialises the user's shopping writes that look for a row to merge into, so two at once never make two rows. */
const lockShopping = (tx: Pick<typeof db, "execute">, userId: string) => lockUser(tx, "shopping", userId);

export async function getShoppingList(userId: string) {
  return db
    .select()
    .from(shoppingItems)
    .where(onList(userId))
    .orderBy(shoppingItems.category, shoppingItems.name)
    .then((rows) => rows.sort(compareShopping));
}

/**
 * Items bought before, for the Shopping form's suggestions (D-084): history rows and bought rows still on the list, one
 * per name (any case) and unit with the category of the latest one, the latest bought first, at most 200, in one query.
 */
export async function getShoppingHistoryNames(userId: string) {
  const boughtAt = sql<Date>`coalesce(${shoppingItems.checkedAt}, ${shoppingItems.createdAt})`;
  const latest = db
    .selectDistinctOn([sql`lower(${shoppingItems.name})`, shoppingItems.unit], {
      name: shoppingItems.name,
      unit: shoppingItems.unit,
      category: shoppingItems.category,
      boughtAt: boughtAt.as("bought_at"),
    })
    .from(shoppingItems)
    .where(and(eq(shoppingItems.userId, userId), or(eq(shoppingItems.isHistory, true), and(eq(shoppingItems.isBought, true), isNull(shoppingItems.clearedAt)))))
    .orderBy(sql`lower(${shoppingItems.name})`, shoppingItems.unit, desc(boughtAt))
    .as("latest");
  return db
    .select({ name: latest.name, unit: latest.unit, category: latest.category })
    .from(latest)
    .orderBy(desc(latest.boughtAt))
    .limit(MAX_SHOPPING_HISTORY);
}

/**
 * Adds an item, or adds its amount to the same item (same name and unit) already on the list, which then takes the new
 * category (D-053); a bought one starts over at the new amount. `before` is the row as it was before a merge (null for a
 * new row), so Undo (unmergeShoppingItem) can put it back. The add carries the id the device made (D-040), and a merged
 * row takes it too (the old row goes), so a repeat of the add finds its row and adds nothing: it answers that row with
 * `repeated`. An id another user's row holds writes nothing and is refused. A merge past the amount cap is refused.
 */
export async function addShoppingItem(userId: string, input: AddShoppingItemInput) {
  return db.transaction(async (tx) => {
    await lockShopping(tx, userId);
    if (input.id) {
      const [made] = await tx.select().from(shoppingItems).where(eq(shoppingItems.id, input.id));
      if (made && made.userId !== userId) throw new Refusal(ITEM_NOT_SAVED);
      if (made) return { item: made, before: null, repeated: true };
    }
    await ensureShoppingCategory(userId, input.category, "category", tx);
    await ensureShoppingCategory(userId, input.unit, "unit", tx);
    const [same] = await tx
      .select()
      .from(shoppingItems)
      .where(and(onList(userId), sql`lower(${shoppingItems.name}) = lower(${input.name})`, eq(shoppingItems.unit, input.unit)))
      .limit(1);

    if (same) {
      const amount = same.isBought ? input.amount : roundTo(Number(same.amount) + input.amount, 2);
      if (amount > MAX_SHOPPING_AMOUNT) throw tooMuch(same.name, amount, same.unit);
      const merged = { amount: amount.toFixed(2), category: input.category, isBought: false, checkedAt: new Date() };
      if (!input.id) {
        const [item] = await tx.update(shoppingItems).set(merged).where(and(eq(shoppingItems.id, same.id), eq(shoppingItems.userId, userId))).returning();
        return { item, before: same, repeated: false };
      }
      await tx.delete(shoppingItems).where(and(eq(shoppingItems.id, same.id), eq(shoppingItems.userId, userId)));
      const [item] = await tx
        .insert(shoppingItems)
        .values({ ...merged, id: input.id, userId, name: same.name, unit: same.unit, createdAt: same.createdAt })
        .onConflictDoNothing()
        .returning();
      if (!item) throw new Refusal(ITEM_NOT_SAVED); // the id was taken in between
      return { item, before: same, repeated: false };
    }

    const [item] = await tx
      .insert(shoppingItems)
      .values({ id: input.id, userId, name: input.name, amount: input.amount.toFixed(2), unit: input.unit, category: input.category, isBought: false })
      .onConflictDoNothing()
      .returning();
    if (!item) throw new Refusal(ITEM_NOT_SAVED); // the id was taken in between
    return { item, before: null, repeated: false };
  });
}

/**
 * The row an item write found on the user's list. Every write to one item (tick, delete, edit, the Undo of a merge)
 * passes its row through here: an item no longer on the list (deleted or merged away on another device, cleared, or
 * not the user's) is refused with SHOPPING_ITEM_GONE, the same for all of them.
 */
function stillListed<T>(row: T | undefined): T {
  if (!row) throw new Refusal(SHOPPING_ITEM_GONE);
  return row;
}

/**
 * Undo of a merging add: takes the merged row (`id`) off and puts the row it replaced back under its old id, with
 * its old values. Refused when the merged row has left the list or no longer has that name and unit.
 */
export async function unmergeShoppingItem(userId: string, input: UnmergeShoppingItemInput) {
  return db.transaction(async (tx) => {
    await lockShopping(tx, userId);
    const { before } = input;
    const merged = stillListed((await tx.select().from(shoppingItems).where(and(eq(shoppingItems.id, input.id), onList(userId))))[0]);
    if (merged.name.toLowerCase() !== before.name.toLowerCase() || merged.unit !== before.unit)
      throw new Refusal(changedSince(merged.name));
    await tx.delete(shoppingItems).where(and(eq(shoppingItems.id, merged.id), eq(shoppingItems.userId, userId)));
    const [item] = await tx
      .insert(shoppingItems)
      .values({ ...before, amount: before.amount.toFixed(2), userId, createdAt: merged.createdAt })
      .onConflictDoNothing()
      .returning();
    if (!item) throw new Refusal(ITEM_NOT_SAVED);
    await ensureShoppingCategory(userId, item.category, "category", tx);
    return { item };
  });
}

/** Whether another item on the list already has this name and unit (any case): the add form merges those, so an edit must not make two. */
async function hasDuplicateShoppingItem(q: Pick<typeof db, "select">, userId: string, input: { id: string; name: string; unit: string }) {
  const [row] = await q
    .select({ id: shoppingItems.id })
    .from(shoppingItems)
    .where(
      and(
        onList(userId),
        ne(shoppingItems.id, input.id),
        sql`lower(${shoppingItems.name}) = lower(${input.name})`,
        sql`lower(${shoppingItems.unit}) = lower(${input.unit})`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * An edit. An item no longer on the list (deleted, or merged into another row, on another device) is refused with
 * SHOPPING_ITEM_GONE before anything else is checked; a name and unit another item has, or a category or unit past its
 * list's cap, refuses the whole edit.
 */
export async function updateShoppingItem(userId: string, input: UpdateShoppingItemInput) {
  return db.transaction(async (tx) => {
    await lockShopping(tx, userId);
    stillListed((await tx.select({ id: shoppingItems.id }).from(shoppingItems).where(and(eq(shoppingItems.id, input.id), onList(userId))))[0]);
    if (await hasDuplicateShoppingItem(tx, userId, input)) throw new Refusal(`"${input.name}" is already on the list with this unit.`);
    const [updated] = await tx
      .update(shoppingItems)
      .set({ name: input.name, amount: input.amount.toFixed(2), unit: input.unit, category: input.category })
      .where(and(eq(shoppingItems.id, input.id), onList(userId)))
      .returning();
    await ensureShoppingCategory(userId, input.category, "category", tx);
    await ensureShoppingCategory(userId, input.unit, "unit", tx);
    return updated;
  });
}

/**
 * A shopping item is filed by two lists the user manages: its category (store section) and its unit. Both work the
 * same way, so the functions below take the `kind`; the "Category" in their names then means either list.
 */
const DIMS = {
  category: {
    table: shoppingCategories,
    fallback: "other",
    defaults: ["meat", "produce", "dairy", "bakery", "pantry"], // a new user's store sections, in walking order
    column: shoppingItems.category,
  },
  unit: {
    // shortcut: same columns as shopping_categories, so the one table type serves both; give them a shared type if a third list appears.
    table: shoppingUnits as unknown as typeof shoppingCategories,
    fallback: "pcs",
    defaults: ["g", "kg", "ml", "l", "pack", "bottle", "can", "jar", "box", "bag", "bunch"],
    column: shoppingItems.unit,
  },
};
type ShoppingKind = keyof typeof DIMS;
type Tx = Pick<typeof db, "update" | "select">;

const ownCategory = (userId: string, name: string, kind: ShoppingKind) =>
  and(eq(DIMS[kind].table.userId, userId), eq(DIMS[kind].table.name, name));

/**
 * Whether the user's list already holds `name`; when it does not and the list is full, the name could not be added, so
 * this refuses: a list never holds more than MAX_SHOPPING_NAMES.
 */
async function listedOrRoom(q: Pick<typeof db, "select">, userId: string, name: string, kind: ShoppingKind) {
  const { table } = DIMS[kind];
  const names = await q.select({ name: table.name }).from(table).where(eq(table.userId, userId));
  if (names.some((n) => n.name === name)) return true;
  if (names.length >= MAX_SHOPPING_NAMES) throw new Refusal(`You can have at most ${MAX_SHOPPING_NAMES} ${kind === "unit" ? "units" : "categories"}.`);
  return false;
}

/**
 * Adds a name at the end of the user's list unless it is there already or is the built-in fallback ("other", "pcs");
 * answers whether it added it. A new name past the list's cap is refused (listedOrRoom).
 */
async function ensureShoppingCategory(userId: string, name: string, kind: ShoppingKind = "category", q: Pick<typeof db, "insert" | "select"> = db) {
  const { table, fallback } = DIMS[kind];
  if (name === fallback || (await listedOrRoom(q, userId, name, kind))) return false;
  const added = await q
    .insert(table)
    .values({
      userId,
      name,
      sortOrder: sql`(select coalesce(max(${table.sortOrder}), 0) + 1 from ${table} where ${table.userId} = ${userId})`,
    })
    .onConflictDoNothing()
    .returning({ name: table.name });
  return added.length > 0;
}

/** The user's names in order, without the fallback. */
export async function getShoppingCategories(userId: string, kind: ShoppingKind = "category"): Promise<string[]> {
  const { table } = DIMS[kind];
  const list = () =>
    db
      .select({ name: table.name })
      .from(table)
      .where(eq(table.userId, userId))
      .orderBy(asc(table.sortOrder), asc(table.name));
  const rows = await list();
  if (rows.length > 0) return rows.map((r) => r.name);
  // Read again even when this call did not seed: the page reads both lists at once, so the other one may have.
  await seedShoppingNames(userId);
  return (await list()).map((r) => r.name);
}

/**
 * A new user's two lists start with the defaults. Only a user with no name in either list and no shopping item yet
 * counts as new, so a list the user emptied stays empty (D-053).
 * Cleared items stay as history rows for good, so only a user who never had any shopping item (and has both lists empty)
 * looks new.
 */
async function seedShoppingNames(userId: string) {
  const { rows } = await db.execute<{ fresh: boolean }>(sql`select not exists (select 1 from ${shoppingCategories} where ${shoppingCategories.userId} = ${userId})
    and not exists (select 1 from ${shoppingUnits} where ${shoppingUnits.userId} = ${userId})
    and not exists (select 1 from ${shoppingItems} where ${shoppingItems.userId} = ${userId}) as fresh`);
  if (!rows[0]?.fresh) return;
  for (const { table, defaults } of Object.values(DIMS))
    await db
      .insert(table)
      .values(defaults.map((name, i) => ({ userId, name, sortOrder: i + 1 })))
      .onConflictDoNothing();
}

/** Puts the user's names in the given order, top first; names that are not theirs change nothing. */
export async function reorderShoppingCategories(userId: string, names: string[], kind: ShoppingKind = "category") {
  const { table } = DIMS[kind];
  await db.transaction(async (tx) => {
    await lockShopping(tx, userId);
    for (const [i, name] of names.entries()) await tx.update(table).set({ sortOrder: i + 1 }).where(ownCategory(userId, name, kind));
  });
}

/** Returns false when the user already has a name like that; refuses a name past the list's cap. */
export async function addShoppingCategory(userId: string, name: string, kind: ShoppingKind = "category") {
  return db.transaction(async (tx) => {
    await lockShopping(tx, userId);
    return ensureShoppingCategory(userId, name, kind, tx);
  });
}

/** What a shopping rename or delete changed. A unit change also reports the rows it merged and the amounts it converted. */
type ShoppingChange = CategoryChange & {
  /** A row (`id`) merged into another (`into`) whose values before are kept here: Undo puts both back. */
  merges?: { id: string; into: string; amount: number; category: string; isBought: boolean }[];
  /** The amounts a g/kg or ml/l change converted, as they were: Undo writes them back. */
  amounts?: { id: string; amount: number }[];
};

/** g and kg, ml and l convert into each other (D-053); any other two units do not. */
const UNIT_FACTOR: Record<string, Record<string, number>> = { g: { kg: 0.001 }, kg: { g: 1000 }, ml: { l: 0.001 }, l: { ml: 1000 } };

/**
 * Re-files the user's items from one name to another, never a history row (D-053); `only` limits it to those ids (Undo).
 * Returns the ids moved; a unit change also returns its merges and converted amounts (see `moveUnit`).
 */
async function moveShoppingItems(
  tx: Tx,
  userId: string,
  from: string,
  to: string,
  kind: ShoppingKind,
  only?: string[],
  exact?: Map<string, number>,
): Promise<Pick<ShoppingChange, "itemIds" | "merges" | "amounts">> {
  if (kind === "unit") return moveUnit(tx, userId, from, to, only, exact);
  const rows = await tx
    .update(shoppingItems)
    .set({ category: to })
    .where(and(eq(shoppingItems.userId, userId), eq(shoppingItems.category, from), eq(shoppingItems.isHistory, false), only && inArray(shoppingItems.id, only)))
    .returning({ id: shoppingItems.id });
  return { itemIds: rows.map((r) => r.id) };
}

/**
 * Moves the items of one unit to another, so no two rows on the list share a name and unit (D-053). An item whose name
 * is already on the list in the new unit merges into that row, which takes its category: g and kg (ml and l) are added
 * up after conversion, any other two units are refused, and so is a sum past the cap. The merged item leaves the list
 * (cleared, in its old unit). Every other item takes the new unit; between g and kg (ml and l) its amount converts, and
 * a converted amount on the list outside 0,01–1.000 is refused. `exact` holds amounts as they were before an earlier
 * conversion (Undo): an amount still at its converted value gets exactly that back, so 125 g → 0,13 kg → 125 g.
 */
async function moveUnit(tx: Tx, userId: string, from: string, to: string, only?: string[], exact?: Map<string, number>) {
  const factor = UNIT_FACTOR[from]?.[to];
  const rows = await tx
    .select()
    .from(shoppingItems)
    .where(and(eq(shoppingItems.userId, userId), eq(shoppingItems.unit, from), eq(shoppingItems.isHistory, false), only && inArray(shoppingItems.id, only)));
  const there = await tx.select().from(shoppingItems).where(and(onList(userId), eq(shoppingItems.unit, to)));
  const byKey = new Map(there.map((r) => [itemKey(r), r]));
  const itemIds: string[] = [];
  const merges: NonNullable<ShoppingChange["merges"]> = [];
  const amounts: NonNullable<ShoppingChange["amounts"]> = [];
  const now = new Date();
  for (const row of rows) {
    const amount = Number(row.amount);
    const into = row.clearedAt === null ? byKey.get(itemKey({ name: row.name, unit: to })) : undefined;
    if (into) {
      if (!factor) throw new Refusal(`"${row.name}" is on the list in both ${from} and ${to}, which can't be added up. Change one of them first.`);
      const sum = roundTo(Number(into.amount) + amount * factor, 2);
      if (sum > MAX_SHOPPING_AMOUNT) throw tooMuch(into.name, sum, to);
      merges.push({ id: row.id, into: into.id, amount: Number(into.amount), category: into.category, isBought: into.isBought });
      const [merged] = await tx
        .update(shoppingItems)
        .set({ amount: sum.toFixed(2), category: row.category, isBought: into.isBought && row.isBought })
        .where(and(eq(shoppingItems.id, into.id), eq(shoppingItems.userId, userId)))
        .returning();
      byKey.set(itemKey(merged), merged);
      await tx.update(shoppingItems).set({ clearedAt: now }).where(and(eq(shoppingItems.id, row.id), eq(shoppingItems.userId, userId)));
      continue;
    }
    itemIds.push(row.id);
    if (!factor) continue;
    const back = exact?.get(row.id);
    const raw = back !== undefined && roundTo(back / factor, 2) === amount ? back : amount * factor;
    if (row.clearedAt === null && (raw < 0.01 || raw > MAX_SHOPPING_AMOUNT))
      throw new Refusal(`"${row.name}" would be ${formatAmount(raw, 3)} ${to}; an amount is between 0,01 and ${formatAmount(MAX_SHOPPING_AMOUNT, 0)}.`);
    amounts.push({ id: row.id, amount });
    // A row taken off the list (not history) keeps the nearest amount the column allows.
    const next = Math.min(MAX_SHOPPING_AMOUNT, Math.max(0.01, roundTo(raw, 2)));
    await tx.update(shoppingItems).set({ unit: to, amount: next.toFixed(2) }).where(and(eq(shoppingItems.id, row.id), eq(shoppingItems.userId, userId)));
  }
  if (!factor && itemIds.length > 0) await tx.update(shoppingItems).set({ unit: to }).where(and(inArray(shoppingItems.id, itemIds), eq(shoppingItems.userId, userId)));
  // The merged rows count as touched too, so a later edit of either takes the change's Undo away (D-040).
  return { itemIds: [...itemIds, ...merges.flatMap((m) => [m.id, m.into])], merges, amounts };
}

/** Renames on the user's items except history (D-053); renaming onto an existing name merges the two. */
export async function renameShoppingCategory(userId: string, from: string, to: string, kind: ShoppingKind = "category") {
  const { table } = DIMS[kind];
  return db.transaction(async (tx): Promise<ShoppingChange | null> => {
    await lockShopping(tx, userId);
    const [old] = await tx.delete(table).where(ownCategory(userId, from, kind)).returning();
    if (!old) return null;
    const created = await tx.insert(table).values({ userId, name: to, sortOrder: old.sortOrder }).onConflictDoNothing().returning();
    return { sortOrder: old.sortOrder, ...(await moveShoppingItems(tx, userId, from, to, kind)), merged: created.length === 0 };
  });
}

/** Deletes a name; its items, except history (D-053), move to the fallback. */
export async function deleteShoppingCategory(userId: string, name: string, kind: ShoppingKind = "category") {
  const { table, fallback } = DIMS[kind];
  return db.transaction(async (tx): Promise<ShoppingChange | null> => {
    await lockShopping(tx, userId);
    const [old] = await tx.delete(table).where(ownCategory(userId, name, kind)).returning();
    if (!old) return null;
    return { sortOrder: old.sortOrder, ...(await moveShoppingItems(tx, userId, name, fallback, kind)), merged: false };
  });
}

/**
 * Undoes a rename or delete the way `revertCategory` does for the other lists: the name comes back at its old place
 * (the ones from there on move down by one), exactly the moved items still under `current` are re-filed (units convert
 * back, and get their exact old amounts), the rows a unit change merged are split again, and `current` is removed when
 * the change created it, unless an item is filed under it since (`keptCurrent`). Returns null and changes nothing when
 * `current` is gone (renamed or deleted since), so no item is left under a name that no longer exists. A merge that can
 * no longer be split (a row gone since, or one with the same name and unit added) refuses the whole Undo.
 */
export async function revertShoppingCategory(userId: string, input: RevertShoppingCategoryInput, kind: ShoppingKind = "category") {
  const { name, current, sortOrder, itemIds, dropCurrent, merges, amounts } = input;
  const { table, fallback, column } = DIMS[kind];
  const list = eq(table.userId, userId);
  return db.transaction(async (tx): Promise<{ keptCurrent: boolean } | null> => {
    await lockShopping(tx, userId);
    if (current !== fallback && (await tx.select().from(table).where(ownCategory(userId, current, kind))).length === 0) return null;
    for (const m of merges) {
      const [merged] = await tx
        .update(shoppingItems)
        .set({ clearedAt: null })
        .where(and(eq(shoppingItems.id, m.id), eq(shoppingItems.userId, userId), isNotNull(shoppingItems.clearedAt)))
        .returning();
      const [into] = merged
        ? await tx
            .update(shoppingItems)
            .set({ amount: m.amount.toFixed(2), category: m.category, isBought: m.isBought })
            .where(and(eq(shoppingItems.id, m.into), eq(shoppingItems.userId, userId)))
            .returning()
        : [];
      // The split row must not land on a row with its name and unit, added since.
      const [twin] = merged
        ? await tx
            .select({ id: shoppingItems.id })
            .from(shoppingItems)
            .where(and(onList(userId), ne(shoppingItems.id, merged.id), sql`lower(${shoppingItems.name}) = lower(${merged.name})`, eq(shoppingItems.unit, merged.unit)))
            .limit(1)
        : [];
      if (!into || twin) throw new Refusal(changedSince(current));
    }
    // A merge's target was under `current` before the change, so it stays there.
    const into = new Set(merges.map((m) => m.into));
    const moved = itemIds.filter((id) => !into.has(id));
    if (moved.length > 0) await moveShoppingItems(tx, userId, current, name, kind, moved, new Map(amounts.map((a) => [a.id, a.amount])));
    // Never the name just put back: a revert that names the same one twice must not delete it.
    let keptCurrent = false;
    if (dropCurrent && current !== fallback && current !== name) {
      const [used] = await tx.select({ id: shoppingItems.id }).from(shoppingItems).where(and(eq(shoppingItems.userId, userId), eq(shoppingItems.isHistory, false), eq(column, current))).limit(1);
      if (used) keptCurrent = true;
      else await tx.delete(table).where(ownCategory(userId, current, kind));
    }
    // A name put back past the cap is refused, like a new one. It is checked once `current` is gone, so only an Undo
    // that makes the list grow can hit it: a rename's Undo puts one name back for another.
    if (!(await listedOrRoom(tx, userId, name, kind))) {
      const [taken] = await tx.select().from(table).where(and(list, eq(table.sortOrder, sortOrder))).limit(1);
      if (taken) await tx.update(table).set({ sortOrder: sql`${table.sortOrder} + 1` }).where(and(list, gte(table.sortOrder, sortOrder)));
      await tx.insert(table).values({ userId, name, sortOrder }).onConflictDoNothing();
    }
    return { keptCurrent };
  });
}

/** Ticks or unticks an item; when the box changed orders the list. */
export async function toggleShoppingItem(userId: string, itemId: string, isBought: boolean) {
  const [updated] = await db
    .update(shoppingItems)
    .set({ isBought, checkedAt: new Date() })
    .where(and(eq(shoppingItems.id, itemId), onList(userId)))
    .returning();

  return stillListed(updated);
}

/** Takes an item off the list; the row stays (until the next Clear bought) so Undo (restoreShoppingItems) brings it back exactly, bought state included. */
export async function deleteShoppingItem(userId: string, itemId: string) {
  const [deleted] = await db
    .update(shoppingItems)
    .set({ clearedAt: new Date() })
    .where(and(eq(shoppingItems.id, itemId), onList(userId)))
    .returning();

  return stillListed(deleted);
}

/**
 * Takes the given bought items off the list (only those: the screen may show fewer than the server holds) and keeps
 * them as history for good (D-053), which Undo of this clear can still bring back. Every row taken off the list before
 * it that is not history (a deleted or merged item, which Undo could bring back until now) is deleted for good.
 */
export async function clearBoughtShoppingItems(userId: string, itemIds: string[]) {
  return db.transaction(async (tx) => {
    await lockShopping(tx, userId);
    const cleared = await tx
      .update(shoppingItems)
      .set({ clearedAt: new Date(), isHistory: true })
      .where(and(onList(userId), eq(shoppingItems.isBought, true), inArray(shoppingItems.id, itemIds)))
      .returning();
    if (cleared.length > 0)
      await tx.delete(shoppingItems).where(and(eq(shoppingItems.userId, userId), isNotNull(shoppingItems.clearedAt), eq(shoppingItems.isHistory, false)));
    return cleared;
  });
}

/**
 * Undoes a delete or a clear: puts the user's items back on the list. An item whose name and unit are on the list
 * again (added since) merges into that row instead (D-053), which takes its category; a sum past the cap refuses the
 * whole Undo. Only the last clear's history rows come back (the ones stamped with the newest `clearedAt` among the
 * user's history rows); an id of an older clear is skipped, like an id that is not found. A history row stops being
 * history, and its category and unit are added to the user's lists again when a rename or delete took them away
 * meanwhile. Answers the rows now on the list and how many merged.
 */
export async function restoreShoppingItems(userId: string, itemIds: string[]) {
  return db.transaction(async (tx) => {
    await lockShopping(tx, userId);
    const [{ lastClear }] = await tx
      .select({ lastClear: max(shoppingItems.clearedAt) })
      .from(shoppingItems)
      .where(and(eq(shoppingItems.userId, userId), eq(shoppingItems.isHistory, true)));
    const rows = await tx
      .select()
      .from(shoppingItems)
      .where(
        and(
          eq(shoppingItems.userId, userId),
          inArray(shoppingItems.id, itemIds),
          or(eq(shoppingItems.isHistory, false), lastClear ? eq(shoppingItems.clearedAt, lastClear) : undefined),
        ),
      );
    const live = await tx.select().from(shoppingItems).where(onList(userId));
    const byKey = new Map(live.map((r) => [itemKey(r), r]));
    const items = new Map<string, typeof shoppingItems.$inferSelect>();
    const back: string[] = [];
    let merged = 0;
    for (const category of new Set(rows.map((r) => r.category))) await ensureShoppingCategory(userId, category, "category", tx);
    for (const unit of new Set(rows.map((r) => r.unit))) await ensureShoppingCategory(userId, unit, "unit", tx);
    for (const row of rows) {
      const same = byKey.get(itemKey(row));
      if (row.clearedAt === null || !same) {
        back.push(row.id);
        byKey.set(itemKey(row), row);
        continue;
      }
      const amount = roundTo(Number(same.amount) + Number(row.amount), 2);
      if (amount > MAX_SHOPPING_AMOUNT) throw tooMuch(same.name, amount, same.unit);
      const [into] = await tx
        .update(shoppingItems)
        .set({ amount: amount.toFixed(2), category: row.category, isBought: same.isBought && row.isBought })
        .where(and(eq(shoppingItems.id, same.id), eq(shoppingItems.userId, userId)))
        .returning();
      byKey.set(itemKey(into), into);
      items.set(into.id, into);
      // The merged row stays off the list, but its clear is undone: the next Clear bought deletes it.
      if (row.isHistory) await tx.update(shoppingItems).set({ isHistory: false }).where(and(eq(shoppingItems.id, row.id), eq(shoppingItems.userId, userId)));
      merged++;
    }
    if (back.length > 0)
      for (const row of await tx.update(shoppingItems).set({ clearedAt: null, isHistory: false }).where(and(inArray(shoppingItems.id, back), eq(shoppingItems.userId, userId))).returning()) items.set(row.id, row);
    return { items: [...items.values()], merged };
  });
}

const weightColumns = {
  id: weightEntries.id,
  date: weightEntries.date,
  kilograms: weightEntries.kilograms,
};

/** Every weigh-in is kept forever; `since` only limits what a page reads. */
export async function listWeightEntries(userId: string, since?: string) {
  return db
    .select(weightColumns)
    .from(weightEntries)
    .where(and(eq(weightEntries.userId, userId), since ? gte(weightEntries.date, since) : undefined))
    .orderBy(desc(weightEntries.date));
}

/**
 * Sets the day's weight: creates the weigh-in, or changes the one the day already has. `previous` is that earlier row,
 * or null when this save created the day. A save from the weight form carries the fresh id the device made (D-040): a
 * repeat of it, once the day holds that row, answers the row unchanged, with `repeated`. An id another weigh-in already
 * holds (another user's, or one of the caller's other days) writes nothing and answers `entry: null`, whether or not the
 * day has a weigh-in yet. The Undo of an edit (`app/health/weight-card.tsx`) sends no id and `from`, the value it undoes:
 * it writes the old value back only while the day's row still holds `from`, and is refused with CHANGED_ELSEWHERE when
 * the day was changed or deleted since. Skipping the id check is safe for it: there is no id that could be taken, the
 * write is keyed by the user and the day (the update is filtered by `userId`), and it sets an absolute value, so a
 * repeat changes nothing more.
 */
export async function saveWeightEntry(userId: string, input: SaveWeightInput) {
  const kilograms = input.kilograms.toFixed(2);
  return db.transaction(async (tx) => {
    await lockUser(tx, "weight", userId); // two saves of a new day at once must not both insert
    const [previous] = await tx
      .select(weightColumns)
      .from(weightEntries)
      .where(and(eq(weightEntries.userId, userId), eq(weightEntries.date, input.date)));
    if (!previous) {
      if (input.from !== undefined) throw new Refusal(CHANGED_ELSEWHERE); // an Undo whose day was deleted since
      const inserted = await tx
        .insert(weightEntries)
        .values({ id: input.id, userId, date: input.date, kilograms })
        .onConflictDoNothing()
        .returning(weightColumns);
      // Nothing inserted: another weigh-in holds the id (the day has none here), so nothing is answered.
      return { entry: inserted.at(0) ?? null, previous: null, repeated: false };
    }
    if (input.id === previous.id) return { entry: previous, previous: null, repeated: true };
    if (input.id) {
      // An edit carries a fresh id (D-040); one another weigh-in already holds (any user's, any day) is refused.
      const [taken] = await tx.select({ id: weightEntries.id }).from(weightEntries).where(eq(weightEntries.id, input.id));
      if (taken) return { entry: null, previous: null, repeated: false };
    }
    const [entry] = await tx
      .update(weightEntries)
      .set({ kilograms })
      .where(
        and(
          eq(weightEntries.id, previous.id),
          eq(weightEntries.userId, userId),
          input.from === undefined ? undefined : eq(weightEntries.kilograms, input.from.toFixed(2)),
        ),
      )
      .returning(weightColumns);
    if (!entry) throw new Refusal(CHANGED_ELSEWHERE); // an Undo whose day holds another value now
    return { entry, previous, repeated: false };
  });
}

/**
 * Deletes one weigh-in. One that is no longer there (deleted on another device, or not the user's) is refused with
 * WEIGHT_ENTRY_GONE, the one refusal the weight card counts as done.
 */
export async function deleteWeightEntry(userId: string, id: string) {
  const [deleted] = await db
    .delete(weightEntries)
    .where(and(eq(weightEntries.id, id), eq(weightEntries.userId, userId)))
    .returning({ id: weightEntries.id });
  if (!deleted) throw new Refusal(WEIGHT_ENTRY_GONE);
}

/** Undo of a delete: the weigh-in comes back under its old id. A taken id or day gives back undefined. */
export async function restoreWeightEntry(userId: string, input: RestoreWeightInput) {
  const [restored] = await db
    .insert(weightEntries)
    .values({ id: input.id, userId, date: input.date, kilograms: input.kilograms.toFixed(2) })
    .onConflictDoNothing()
    .returning(weightColumns);
  return restored;
}
