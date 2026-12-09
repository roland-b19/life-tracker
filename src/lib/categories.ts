import { and, asc, eq, gte, inArray, isNull, sql, type AnyColumn } from "drizzle-orm";
import { db } from "@/server/db";
import { itemCategories, todos, wishlistItems } from "@/db/schema";
import type { CategoryScope } from "./validations/categories";
import { blockPlacements } from "./todo-order";

const own = (userId: string, scope: CategoryScope, name: string) =>
  and(eq(itemCategories.userId, userId), eq(itemCategories.scope, scope), eq(itemCategories.name, name));

/**
 * Re-filed repeating tasks land on top of their new category as one block, in the order they had (only the daily
 * list shows categories, so one-off tasks keep their place). Returns the new placement of a task and the old ones,
 * which Undo puts back.
 */
function liftedPlacement(rows: { id: string; placedAt: Date }[]) {
  const placed = blockPlacements(rows);
  return {
    place: (t: { id: string }) => placed.get(t.id)!,
    before: rows.map((r) => ({ id: r.id, placedAt: r.placedAt.toISOString() })),
  };
}

/**
 * One `CASE` expression for a single UPDATE: each key's own value, and the column's current value for any other row.
 * The casts name the key and value types, which the driver cannot guess from bound parameters.
 */
function valuePerKey(key: AnyColumn, keyType: string, value: AnyColumn, valueType: string, pairs: [string | number, string | number][]) {
  const whens = pairs.map(([k, v]) => sql`when ${k}::${sql.raw(keyType)} then ${v}::${sql.raw(valueType)}`);
  return sql`case ${key} ${sql.join(whens, sql` `)} else ${value} end`;
}

/** Re-files every item of the user's list from one category to another, history included. */
async function moveItems(tx: Pick<typeof db, "update" | "select">, userId: string, scope: CategoryScope, from: string, to: string) {
  if (scope === "wishlist") {
    const rows = await tx
      .update(wishlistItems)
      .set({ category: to })
      .where(and(eq(wishlistItems.userId, userId), eq(wishlistItems.category, from)))
      .returning({ id: wishlistItems.id });
    return { itemIds: rows.map((r) => r.id), before: [] };
  }
  const rows = await tx.select().from(todos).where(and(eq(todos.userId, userId), eq(todos.space, scope), eq(todos.category, from), isNull(todos.deletedOn)));
  const { before, place } = liftedPlacement(rows.filter((t) => t.isRecurring));
  if (rows.length > 0) {
    const lifted = rows.filter((t) => t.isRecurring).map((t): [string, string] => [t.id, place(t).toISOString()]);
    await tx
      .update(todos)
      .set({ category: to, ...(lifted.length > 0 && { placedAt: valuePerKey(todos.id, "uuid", todos.placedAt, "timestamptz", lifted) }) })
      .where(and(inArray(todos.id, rows.map((t) => t.id)), eq(todos.userId, userId), isNull(todos.deletedOn)));
  }
  return { itemIds: rows.map((r) => r.id), before };
}

/** Adds a category at the end of the list unless it is there already or is the built-in "other". Pass `q` to write it inside the item's transaction. */
export async function ensureCategory(userId: string, scope: CategoryScope, name: string, q: Pick<typeof db, "insert"> = db) {
  if (name === "other") return;
  await q
    .insert(itemCategories)
    .values({
      userId,
      scope,
      name,
      sortOrder: sql`(select coalesce(max(${itemCategories.sortOrder}), 0) + 1 from ${itemCategories} where ${itemCategories.userId} = ${userId} and ${itemCategories.scope} = ${scope})`,
    })
    .onConflictDoNothing();
}

/** The user's categories per list, in order, without "other". One query for any number of lists. */
export async function getCategories<S extends CategoryScope>(userId: string, scopes: S[]) {
  const rows = await db
    .select({ scope: itemCategories.scope, name: itemCategories.name })
    .from(itemCategories)
    .where(and(eq(itemCategories.userId, userId), inArray(itemCategories.scope, scopes)))
    .orderBy(asc(itemCategories.sortOrder), asc(itemCategories.name));
  const byScope = Object.fromEntries(scopes.map((s) => [s, [] as string[]])) as Record<S, string[]>;
  for (const r of rows) byScope[r.scope as S].push(r.name);
  return byScope;
}

/** Returns false when the user already has a category with that name. */
export async function addCategory(userId: string, scope: CategoryScope, name: string) {
  const [existing] = await db.select().from(itemCategories).where(own(userId, scope, name));
  if (existing) return false;
  await ensureCategory(userId, scope, name);
  return true;
}

/** What a rename or delete changed, so Undo can put back exactly that. */
export interface CategoryChange {
  sortOrder: number;
  itemIds: string[];
  /** The rename landed on a category that already existed, so Undo must not delete it. */
  merged: boolean;
  /** The places the repeating tasks had before they were put on top of their new category; Undo puts them back. */
  before?: { id: string; placedAt: string }[];
}

/** Renames a category on all the list's items; renaming onto an existing one merges the two. */
export async function renameCategory(userId: string, scope: CategoryScope, from: string, to: string) {
  return db.transaction(async (tx): Promise<CategoryChange | null> => {
    const [old] = await tx.delete(itemCategories).where(own(userId, scope, from)).returning();
    if (!old) return null;
    const created = await tx
      .insert(itemCategories)
      .values({ userId, scope, name: to, sortOrder: old.sortOrder })
      .onConflictDoNothing()
      .returning();
    return { sortOrder: old.sortOrder, ...(await moveItems(tx, userId, scope, from, to)), merged: created.length === 0 };
  });
}

/** Deletes a category; its items move to "other". */
export async function deleteCategory(userId: string, scope: CategoryScope, name: string) {
  return db.transaction(async (tx): Promise<CategoryChange | null> => {
    const [old] = await tx.delete(itemCategories).where(own(userId, scope, name)).returning();
    if (!old) return null;
    return { sortOrder: old.sortOrder, merged: false, ...(await moveItems(tx, userId, scope, name, "other")) };
  });
}

/** Whether any item of the user's list, history included (a task marked deleted is not an item, D-075), is still filed under `category`. */
async function inUse(tx: Pick<typeof db, "select">, userId: string, scope: CategoryScope, category: string) {
  const [row] =
    scope === "wishlist"
      ? await tx
          .select({ id: wishlistItems.id })
          .from(wishlistItems)
          .where(and(eq(wishlistItems.userId, userId), eq(wishlistItems.category, category)))
          .limit(1)
      : await tx
          .select({ id: todos.id })
          .from(todos)
          .where(and(eq(todos.userId, userId), eq(todos.space, scope), eq(todos.category, category), isNull(todos.deletedOn)))
          .limit(1);
  return !!row;
}

/**
 * Undoes a rename or delete: the category comes back at its old place and exactly the items that were moved are
 * re-filed from `current` ("other" after a delete, the new name after a rename). An item the user has moved since
 * stays where it is. When another category now holds the old place, the restored one takes it and the ones from there
 * on move down by one, so no two share a number. A rename that created `current` removes that category again, unless
 * an item is still filed under it (one added there since): then it stays (`keptCurrent`), so no item loses its category.
 * Returns null and changes nothing when `current` is gone (renamed or deleted since), so no orphan category comes back.
 */
export async function revertCategory(
  userId: string,
  scope: CategoryScope,
  input: { name: string; current: string; sortOrder: number; itemIds: string[]; dropCurrent: boolean; before?: { id: string; placedAt: string }[] },
) {
  const { name, current, sortOrder, dropCurrent, itemIds, before = [] } = input;
  const list = and(eq(itemCategories.userId, userId), eq(itemCategories.scope, scope));
  return db.transaction(async (tx): Promise<{ keptCurrent: boolean } | null> => {
    if (current !== "other" && (await tx.select().from(itemCategories).where(own(userId, scope, current))).length === 0) return null;
    const [back] = await tx.select().from(itemCategories).where(own(userId, scope, name));
    if (!back) {
      const [taken] = await tx.select().from(itemCategories).where(and(list, eq(itemCategories.sortOrder, sortOrder))).limit(1);
      if (taken)
        await tx
          .update(itemCategories)
          .set({ sortOrder: sql`${itemCategories.sortOrder} + 1` })
          .where(and(list, gte(itemCategories.sortOrder, sortOrder)));
      await tx.insert(itemCategories).values({ userId, scope, name, sortOrder }).onConflictDoNothing();
    }
    if (itemIds.length > 0) {
      if (scope === "wishlist")
        await tx
          .update(wishlistItems)
          .set({ category: name })
          .where(and(eq(wishlistItems.userId, userId), eq(wishlistItems.category, current), inArray(wishlistItems.id, itemIds)));
      else
        await tx
          .update(todos)
          .set({ category: name })
          .where(and(eq(todos.userId, userId), eq(todos.space, scope), eq(todos.category, current), inArray(todos.id, itemIds), isNull(todos.deletedOn)));
      const placed = before.filter((b) => itemIds.includes(b.id));
      if (placed.length > 0)
        await tx
          .update(todos)
          .set({ placedAt: valuePerKey(todos.id, "uuid", todos.placedAt, "timestamptz", placed.map((b): [string, string] => [b.id, new Date(b.placedAt).toISOString()])) })
          .where(and(inArray(todos.id, placed.map((b) => b.id)), eq(todos.userId, userId), eq(todos.space, scope), eq(todos.category, name), isNull(todos.deletedOn)));
    }
    // Never the category just put back: a revert that names the same category twice must not delete it.
    if (!dropCurrent || current === "other" || current === name) return { keptCurrent: false };
    if (await inUse(tx, userId, scope, current)) return { keptCurrent: true };
    await tx.delete(itemCategories).where(own(userId, scope, current));
    return { keptCurrent: false };
  });
}

/** Puts the user's categories of a list in the given order, top first; names that are not theirs change nothing. */
export async function reorderCategories(userId: string, scope: CategoryScope, names: string[]) {
  if (names.length === 0) return;
  await db
    .update(itemCategories)
    .set({ sortOrder: valuePerKey(itemCategories.name, "text", itemCategories.sortOrder, "int", names.map((name, i): [string, number] => [name, i + 1])) })
    .where(and(eq(itemCategories.userId, userId), eq(itemCategories.scope, scope), inArray(itemCategories.name, names)));
}
