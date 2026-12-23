import { and, desc, eq, gte, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { pushSubscriptions, todoCompletions, todoDayStats, todos } from "@/db/schema";
import { ensureCategory } from "./categories";
import { lockUser } from "./gym-seed";
import { APP_TZ, addDays, appDay, toISODate } from "./format-date";
import type { TodoDayRow } from "./todo-history";
import { compareTodos } from "./todo-order";
import {
  AddTodoInput,
  MAX_COMPLETIONS,
  TodoCompletion,
  PushSubscriptionInput,
  RestoreTodoInput,
  TodoSpace,
  ToggleTodoInput,
  UpdateTodoInput,
} from "./validations/todos";

export interface TodoItem {
  id: string;
  userId: string;
  space: TodoSpace;
  title: string;
  isRecurring: boolean;
  recurrencePattern: string;
  dueDate: string;
  /** The first due date of a task that was carried over (D-052); null while it never was. */
  originalDueDate: string | null;
  reminderTime: string | null;
  isCompleted: boolean;
  /** When the box last changed on the day asked for (ticked or unticked); null if it never did that day. */
  completedAt: Date | null;
  isCarriedOver: boolean;
  category: string;
  /** When the task last took its place in a list: the newest is on top. */
  placedAt: Date;
  createdAt: Date;
}

interface TodoStats {
  total: number;
  completed: number;
  percentage: number;
}

interface DailyTodosResult {
  todos: TodoItem[];
  stats: TodoStats;
}

/** Repeating tasks due on `day`: every day from their first day (dueDate) on. */
const repeatsOn = (day: string) => and(eq(todos.isRecurring, true), lte(todos.dueDate, day));

/** Tasks due on `day`: one-off tasks planned for it, and repeating tasks (whose dueDate is only their first day). */
const dueOn = (day: string) => or(and(eq(todos.isRecurring, false), eq(todos.dueDate, day)), repeatsOn(day));

/** Whether a task counts as done on `day`: a repeating one only if it was ticked that day, so every day starts open. */
const isDoneOn = (t: { isRecurring: boolean; isCompleted: boolean; completedAt: Date | null }, day: string) =>
  t.isCompleted && (!t.isRecurring || (t.completedAt !== null && appDay(t.completedAt) === day));

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Freezes today's count of the Daily list (D-075): in `tx`, counts the space's repeating tasks due `today` (not marked deleted)
 * and those done today, the same way the Progress ring does, and upserts that one row of `todo_day_stats`. Only today's row
 * is ever written, so past days stay as they were closed.
 */
async function writeDayStats(tx: Tx, userId: string, space: TodoSpace, today: string) {
  await lockUser(tx, "todo-stats", userId); // two ticks at once: the second counts after the first has committed, so neither writes a stale count
  const rows = await tx
    .select({ isRecurring: todos.isRecurring, isCompleted: todos.isCompleted, completedAt: todos.completedAt })
    .from(todos)
    .where(and(eq(todos.userId, userId), eq(todos.space, space), repeatsOn(today), isNull(todos.deletedOn)));
  const total = rows.length;
  const done = rows.filter((t) => isDoneOn(t, today)).length;
  await tx
    .insert(todoDayStats)
    .values({ userId, space, day: today, done, total })
    .onConflictDoUpdate({ target: [todoDayStats.userId, todoDayStats.space, todoDayStats.day], set: { done, total } });
}

/**
 * The frozen days of both spaces' Daily lists for the History card (D-074), in one query: the 89 days before `today`
 * (today comes from the live list), plus, for each space, the last row before that window, which still decides the days
 * of the window that have no row of their own.
 */
export async function getTodoHistory(userId: string, today: string): Promise<Record<TodoSpace, TodoDayRow[]>> {
  const start = addDays(today, -89);
  const rows = await db
    .select({ space: todoDayStats.space, day: todoDayStats.day, done: todoDayStats.done, total: todoDayStats.total })
    .from(todoDayStats)
    .where(
      and(
        eq(todoDayStats.userId, userId),
        or(
          and(gte(todoDayStats.day, start), lt(todoDayStats.day, today)),
          sql`${todoDayStats.day} = (select max(s.day) from todo_day_stats s where s.user_id = ${userId} and s.space = ${todoDayStats.space} and s.day < ${start})`,
        ),
      ),
    )
    .orderBy(todoDayStats.day);
  const result: Record<TodoSpace, TodoDayRow[]> = { personal: [], business: [] };
  for (const { space, ...row } of rows) result[space as TodoSpace].push(row);
  return result;
}

/** A repeating task without a usable pattern repeats every day. */
const patternFor = (isRecurring: boolean, pattern: string) => (!isRecurring ? "none" : pattern === "none" ? "daily" : pattern);

export async function getDailyTodos(
  userId: string,
  space: TodoSpace,
  targetDate: string,
  today = toISODate(),
): Promise<DailyTodosResult> {
  // 1. Rollover: carry unfinished one-off tasks from past dates to today.
  // Never when reading a past day (it shows that day as it was), and never into a future day being planned:
  // an overdue task belongs to today, not to whatever day is on screen. A task with the title of one today already has
  // is carried too: two tasks with one title are both kept (D-036).
  // A task added to a day that was already over (dev builds) stays on that day.
  if (targetDate >= today) {
    const overdue = and(
      eq(todos.userId, userId),
      eq(todos.space, space),
      eq(todos.isRecurring, false),
      eq(todos.isCompleted, false),
      lt(todos.dueDate, today),
      // Midnight in the app's timezone (the same one toISODate uses), not the database session's (UTC).
      sql`${todos.createdAt} < ((${todos.dueDate} + 1)::timestamp at time zone ${APP_TZ})`,
    );
    // Carried tasks land on top as one block, 1 ms apart, the oldest due date the newest place, so compareTodos puts the
    // oldest first (D-036); whatever is added or moved later goes above them. `overdue` is checked again on the row
    // itself: a row another device ticks or carries meanwhile is re-read after its lock, and then left alone.
    const ranked = db
      .select({
        id: todos.id,
        rank: sql<number>`row_number() over (order by ${todos.dueDate}, ${todos.createdAt}, ${todos.id})`.as("rank"),
      })
      .from(todos)
      .where(overdue)
      .as("ranked");
    await db
      .update(todos)
      .set({
        dueDate: today,
        originalDueDate: sql`coalesce(${todos.originalDueDate}, ${todos.dueDate})`, // keeps the first date through every carry-over (D-052)
        isCarriedOver: true,
        placedAt: sql`${new Date().toISOString()}::timestamptz - (${ranked.rank} - 1) * interval '1 millisecond'`,
      })
      .from(ranked)
      .where(and(eq(todos.id, ranked.id), overdue));
  }

  // 2. Fetch all tasks relevant for targetDate: one-off tasks with dueDate = targetDate, and repeating tasks due that day.
  const rows = await db
    .select()
    .from(todos)
    .where(and(eq(todos.userId, userId), eq(todos.space, space), dueOn(targetDate), isNull(todos.deletedOn)));
  const items: TodoItem[] = rows.map((r) => ({
    ...r,
    space: r.space as TodoSpace,
    isCompleted: isDoneOn(r, targetDate),
    // A repeating task's box change only orders the day it happened on; a task unticked that day stays at the bottom of the open ones.
    completedAt: r.isRecurring && r.completedAt && appDay(r.completedAt) !== targetDate ? null : r.completedAt,
  })).sort(compareTodos);

  const total = items.length;
  const completed = items.filter((t) => t.isCompleted).length;
  const percentage = total > 0 ? Math.round((completed / total) * 100) : 100; // nothing due = all done

  return {
    todos: items,
    stats: {
      total,
      completed,
      percentage,
    },
  };
}

/** The user's task, or undefined. A task marked deleted (D-075) is not found. */
export async function findTodo(userId: string, todoId: string) {
  const [row] = await db
    .select()
    .from(todos)
    .where(and(eq(todos.id, todoId), eq(todos.userId, userId), isNull(todos.deletedOn)));
  return row;
}

/** A one-off task is never filed: only the Daily list shows categories, so it always has "other" (D-036). */
const categoryFor = (isRecurring: boolean, category: string | undefined) => (isRecurring && category) || "other";

/**
 * Adds a task under the id the device made, when it sent one: a repeat of the same add finds the row already there and
 * answers it, with `repeated`. An id another user's task holds writes nothing and answers a null task, so it neither
 * changes nor shows that row.
 */
export async function addTodo(
  userId: string,
  input: AddTodoInput & { id?: string },
  today = toISODate(),
): Promise<{ todo: TodoItem | null; repeated: boolean }> {
  const isRecurring = Boolean(input.isRecurring);
  const recurrencePattern = patternFor(isRecurring, input.recurrencePattern);

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(todos)
      .values({
        id: input.id,
        userId,
        space: input.space,
        title: input.title,
        isRecurring,
        recurrencePattern,
        dueDate: input.dueDate,
        reminderTime: input.reminderTime ?? null,
        isCompleted: false,
        isCarriedOver: false,
        category: categoryFor(isRecurring, input.category),
        placedAt: new Date(), // the app's clock, like the carry-over's: the database default could order a new task under a carried one
      })
      .onConflictDoNothing()
      .returning();
    if (row && row.isRecurring) await writeDayStats(tx, userId, input.space, today);
    if (row) await ensureCategory(userId, input.space, row.category, tx);
    return row;
  });
  if (created) {
    return { todo: { ...created, space: created.space as TodoSpace }, repeated: false };
  }
  if (!input.id) return { todo: null, repeated: false };

  const own = await findTodo(userId, input.id);
  return { todo: own ? { ...own, space: own.space as TodoSpace } : null, repeated: Boolean(own) };
}

/**
 * Clears the deleted mark of the user's task and puts the Undo's ticks back, each on its own day: a tick of today also
 * reopens the task as done, an earlier one (an Undo after midnight) only returns its day (D-075: past days stay closed).
 * Null when no such marked task exists.
 */
async function unmarkTodo(tx: Tx, userId: string, input: RestoreTodoInput, today: string) {
  const tick = input.completions?.find((c) => c.day === today);
  const [row] = await tx
    .update(todos)
    .set({ deletedOn: null, ...(tick && { isCompleted: true, completedAt: input.completedAt ?? tick.completedAt }) })
    .where(and(eq(todos.id, input.id), eq(todos.userId, userId), isNotNull(todos.deletedOn)))
    .returning();
  if (row && input.completions?.length) {
    await tx
      .insert(todoCompletions)
      .values(input.completions.map((c) => ({ todoId: row.id, userId, day: c.day, completedAt: c.completedAt })))
      .onConflictDoNothing();
  }
  return row;
}

/**
 * Puts a deleted task back as it was, with the days it was ticked (D-052). An id that is already taken is left alone and
 * returns null, and then no day is stored: the days only ever go to the task this call inserted for this user. The one
 * exception is the user's own task marked deleted (D-075): its mark is cleared and today's tick, if the copy has one, goes
 * back; the task's other fields and past ticks are the ones it kept.
 */
export async function restoreTodo(userId: string, input: RestoreTodoInput, today = toISODate()): Promise<TodoItem | null> {
  const restored = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(todos)
      .values({
        id: input.id,
        userId,
        space: input.space,
        title: input.title,
        isRecurring: input.isRecurring,
        recurrencePattern: patternFor(input.isRecurring, input.recurrencePattern),
        dueDate: input.dueDate,
        originalDueDate: input.originalDueDate ?? null,
        reminderTime: input.reminderTime ?? null,
        isCompleted: input.isCompleted,
        completedAt: input.completedAt ?? (input.isCompleted ? new Date() : null),
        isCarriedOver: input.isCarriedOver,
        category: categoryFor(input.isRecurring, input.category),
        createdAt: input.createdAt,
        placedAt: input.placedAt ?? input.createdAt,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      const unmarked = await unmarkTodo(tx, userId, input, today);
      if (unmarked) {
        await writeDayStats(tx, userId, unmarked.space as TodoSpace, today);
        await ensureCategory(userId, unmarked.space as TodoSpace, unmarked.category, tx);
      }
      return unmarked;
    }
    if (input.completions?.length) {
      await tx
        .insert(todoCompletions)
        .values(input.completions.map((c) => ({ todoId: row.id, userId, day: c.day, completedAt: c.completedAt })))
        .onConflictDoNothing();
    }
    if (row.isRecurring) await writeDayStats(tx, userId, input.space, today);
    await ensureCategory(userId, input.space, row.category, tx);
    return row;
  });
  if (!restored) return null;

  return { ...restored, space: restored.space as TodoSpace };
}

/**
 * Ticks or unticks a task. The tick counts for `day`, the server's today (D-052): a tick adds that day to
 * `todo_completions`, an untick removes it (all ticks of a one-off task), both in the same transaction as the task's own flag. A one-off task ticked
 * within D-036's day of slack counts for today as well.
 */
export async function toggleTodo(userId: string, input: Omit<ToggleTodoInput, "day">, day = toISODate()): Promise<boolean> {
  const [existing] = await db
    .select()
    .from(todos)
    .where(and(eq(todos.id, input.id), eq(todos.userId, userId), isNull(todos.deletedOn)));

  if (!existing) {
    return false;
  }

  const now = new Date(); // when the box last changed: orders the list
  // A repeating task is ticked for today only: isDoneOn reads the tick as open again from tomorrow.
  return db.transaction(async (tx) => {
    const changed = await tx
      .update(todos)
      .set({ isCompleted: input.isCompleted, completedAt: now })
      .where(and(eq(todos.id, existing.id), eq(todos.userId, userId), isNull(todos.deletedOn)))
      .returning({ id: todos.id });
    if (changed.length === 0) return false; // deleted meanwhile
    if (input.isCompleted) {
      await tx
        .insert(todoCompletions)
        .values({ todoId: existing.id, userId, day, completedAt: now })
        .onConflictDoNothing(); // a repeat tick keeps the first tick's time
    } else {
      // A repeating task loses that day's tick; a one-off has a single tick, which an untick across midnight (D-036 slack) must still remove.
      const own = and(eq(todoCompletions.todoId, existing.id), eq(todoCompletions.userId, userId));
      await tx.delete(todoCompletions).where(existing.isRecurring ? and(own, eq(todoCompletions.day, day)) : own);
    }
    if (existing.isRecurring) await writeDayStats(tx, userId, existing.space as TodoSpace, day);
    return true;
  });
}

/**
 * Edits a task in place: only the fields the edit sent (the ones it changed, D-040), so another tab's change to another
 * field stays. A one-off task keeps "other" as its category. Null when the task is not the user's.
 */
export async function updateTodo(userId: string, input: UpdateTodoInput): Promise<TodoItem | null> {
  const task = await findTodo(userId, input.id);
  if (!task) return null;
  const changes = {
    ...(input.title !== undefined && { title: input.title }),
    ...(input.reminderTime !== undefined && { reminderTime: input.reminderTime }),
    ...(input.category !== undefined && task.isRecurring && { category: input.category }),
  };
  const row = await db.transaction(async (tx) => {
    const [updated] = Object.keys(changes).length > 0 ? await tx.update(todos).set(changes).where(and(eq(todos.id, task.id), eq(todos.userId, userId), isNull(todos.deletedOn))).returning() : [task];
    if (updated && changes.category) await ensureCategory(userId, updated.space as TodoSpace, changes.category, tx);
    return updated;
  });
  if (!row) return null; // deleted meanwhile
  return { ...row, space: row.space as TodoSpace };
}

/**
 * Deletes a task. A daily task that has a past (due before `today`) is only marked deleted (D-075) and loses today's tick:
 * its earlier ticks stay, and the answer is today's tick alone. Any other task is deleted for good with its completion days
 * (they go with it), at most 5000, for the Undo's copy (D-052). Null when the task is not the user's.
 */
export async function deleteTodo(userId: string, todoId: string, today = toISODate()): Promise<{ completions: TodoCompletion[] } | null> {
  const task = await findTodo(userId, todoId);
  if (!task) return null;
  const marks = task.isRecurring && task.dueDate < today;
  return db.transaction(async (tx) => {
    const own = and(eq(todoCompletions.todoId, task.id), eq(todoCompletions.userId, userId));
    const completions = await tx
      .select({ day: todoCompletions.day, completedAt: todoCompletions.completedAt })
      .from(todoCompletions)
      .where(marks ? and(own, eq(todoCompletions.day, today)) : own)
      .orderBy(desc(todoCompletions.day))
      .limit(MAX_COMPLETIONS);
    const gone = marks
      ? await tx
          .update(todos)
          .set({ deletedOn: today, ...(isDoneOn(task, today) && { isCompleted: false, completedAt: null }) })
          .where(and(eq(todos.id, task.id), eq(todos.userId, userId), isNull(todos.deletedOn)))
          .returning({ id: todos.id })
      : await tx.delete(todos).where(and(eq(todos.id, task.id), eq(todos.userId, userId))).returning({ id: todos.id });
    if (gone.length === 0) return null;
    if (marks) await tx.delete(todoCompletions).where(and(own, eq(todoCompletions.day, today)));
    if (task.isRecurring) await writeDayStats(tx, userId, task.space as TodoSpace, today);
    return { completions };
  });
}

export async function savePushSubscription(
  userId: string,
  input: PushSubscriptionInput,
) {
  // One row per endpoint: re-enabling reminders (or a double tap) must not send every reminder twice. One upsert, so two
  // concurrent saves both succeed. An endpoint is one browser, so it belongs to the last user who turned reminders on in it (D-055).
  const [saved] = await db
    .insert(pushSubscriptions)
    .values({ userId, endpoint: input.endpoint, p256dhKey: input.p256dhKey, authKey: input.authKey })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId, p256dhKey: input.p256dhKey, authKey: input.authKey, createdAt: new Date() },
    })
    .returning();
  return saved;
}


/** Removes the user's own subscription for this push endpoint (Undo of enabling reminders). */
export async function removePushSubscription(userId: string, endpoint: string): Promise<boolean> {
  const gone = await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
    .returning({ id: pushSubscriptions.id });
  return gone.length > 0;
}
