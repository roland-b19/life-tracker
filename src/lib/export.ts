import { asc, eq, getTableName, isNull, or } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { db } from "@/server/db";
import {
  dailyMetrics,
  deloadWeeks,
  exercisePlateWeights,
  exercises,
  itemCategories,
  meals,
  nutritionTargets,
  recipeIngredients,
  recipes,
  shoppingCategories,
  shoppingItems,
  shoppingUnits,
  todoCompletions,
  todoDayStats,
  todos,
  weightEntries,
  wishlistItems,
  workoutSessionChanges,
  workoutSessions,
  workoutSets,
  workoutSplitDayExercises,
  workoutSplitDays,
  workoutSplits,
} from "@/db/schema";
import { appDay } from "@/lib/format-date";

/*
 * The user's data as a download (D-087): one JSON with every table the user owns, and one CSV per area. Never
 * the Claude token, the push subscriptions or the sessions (the tables in `LEFT_OUT_TABLES`), and only the caller's rows.
 */

/** The tables that never leave the app: the identity row, device sessions, push endpoints and the encrypted Claude token. */
export const LEFT_OUT_TABLES = ["users", "user_sessions", "push_subscriptions", "claude_connections"] as const;

export const CSV_FILES = ["meals", "weight", "metrics", "gym", "tasks", "shopping", "wishlist"] as const;
export type CsvFile = (typeof CSV_FILES)[number];
export const EXPORT_FILES = ["all", ...CSV_FILES] as const;
export type ExportFile = (typeof EXPORT_FILES)[number];

// --- CSV ---

type Cell = string | number | boolean | null | undefined;
export interface CsvColumn<Row> {
  header: string;
  get: (row: Row) => Cell;
}

// A spreadsheet runs a cell that starts with one of these as a formula; a tab or a carriage return can hide one too.
const FORMULA_START = /^[=+\-@\t\r]/;
// A number the database returns as text (numeric columns, "-3.2") is data, not a formula: it stays as it is.
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

function csvField(cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "boolean") return cell ? "true" : "false";
  if (typeof cell === "number") return String(cell);
  const text = FORMULA_START.test(cell) && !PLAIN_NUMBER.test(cell) ? `'${cell}` : cell;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** A CSV text (RFC 4180, lines end in CRLF): a header row, then one row per record. Text is quoted when needed and a leading `=`, `+`, `-` or `@` is neutralised with a `'` (a plain number such as "-3.2" is left as it is). */
export function toCsv<Row>(rows: readonly Row[], columns: readonly CsvColumn<Row>[]): string {
  const lines = [columns.map((c) => csvField(c.header)).join(",")];
  for (const row of rows) lines.push(columns.map((c) => csvField(c.get(row))).join(","));
  return lines.join("\r\n") + "\r\n";
}

const day = (d: Date | null) => (d ? appDay(d) : "");
const col = <Row, K extends keyof Row & string>(key: K, header: string = key): CsvColumn<Row> => ({
  header,
  get: (row) => row[key] as Cell,
});

// --- JSON ---

/** The handle of a read transaction: every JSON loader reads through it, so the tables come from one snapshot. */
type Reader = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Loader = (reader: Reader, userId: string) => Promise<unknown[]>;
type OwnedTable = PgTable & { userId: Parameters<typeof eq>[0] };

const own = (table: OwnedTable): [string, Loader] => [getTableName(table), (reader, userId) => reader.select().from(table).where(eq(table.userId, userId))];

/** Every table the user owns, by name. The two without a `user_id` column are read through their parent; the default exercises (no owner) come with the user's own, since sets and routines point at them. */
const loaders: [string, Loader][] = [
  own(weightEntries),
  [getTableName(exercises), (reader, userId) => reader.select().from(exercises).where(or(eq(exercises.userId, userId), isNull(exercises.userId)))],
  own(workoutSplits),
  own(workoutSplitDays),
  [
    getTableName(workoutSplitDayExercises),
    (reader, userId) =>
      reader
        .select({ row: workoutSplitDayExercises })
        .from(workoutSplitDayExercises)
        .innerJoin(workoutSplitDays, eq(workoutSplitDayExercises.splitDayId, workoutSplitDays.id))
        .where(eq(workoutSplitDays.userId, userId))
        .then((rows) => rows.map((r) => r.row)),
  ],
  own(workoutSessions),
  own(deloadWeeks),
  own(exercisePlateWeights),
  own(workoutSets),
  own(workoutSessionChanges),
  own(nutritionTargets),
  own(dailyMetrics),
  own(meals),
  own(recipes),
  [
    getTableName(recipeIngredients),
    (reader, userId) =>
      reader
        .select({ row: recipeIngredients })
        .from(recipeIngredients)
        .innerJoin(recipes, eq(recipeIngredients.recipeId, recipes.id))
        .where(eq(recipes.userId, userId))
        .then((rows) => rows.map((r) => r.row)),
  ],
  own(shoppingItems),
  own(shoppingCategories),
  own(shoppingUnits),
  own(itemCategories),
  own(todos),
  own(todoCompletions),
  own(todoDayStats),
  own(wishlistItems),
];

/** The names of the tables in the JSON, in order. */
export const EXPORTED_TABLES = loaders.map(([name]) => name);

/** The JSON text: `{ exportedAt, tables: { <table>: [rows] } }`, rows as the database holds them (dates as `YYYY-MM-DD`, moments in ISO form). */
export async function exportJson(userId: string): Promise<string> {
  const tables: Record<string, unknown[]> = {};
  // One repeatable-read transaction: a write during the export cannot leave a set pointing at a session that was not read.
  await db.transaction(
    async (reader) => {
      for (const [name, load] of loaders) tables[name] = await load(reader, userId);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  return JSON.stringify({ exportedAt: new Date().toISOString(), tables }, null, 2);
}

// --- one CSV per area ---

const csvBuilders: Record<CsvFile, (userId: string) => Promise<string>> = {
  async meals(userId) {
    const rows = await db.select().from(meals).where(eq(meals.userId, userId)).orderBy(asc(meals.date), asc(meals.createdAt));
    return toCsv(rows, [
      col("date"),
      col("name"),
      col("calories"),
      col("protein", "protein_g"),
      col("carbs", "carbs_g"),
      col("fat", "fat_g"),
      { header: "estimated", get: (r) => r.isEstimated },
    ]);
  },

  async weight(userId) {
    const rows = await db.select().from(weightEntries).where(eq(weightEntries.userId, userId)).orderBy(asc(weightEntries.date));
    return toCsv(rows, [col("date"), col("kilograms")]);
  },

  async metrics(userId) {
    const rows = await db.select().from(dailyMetrics).where(eq(dailyMetrics.userId, userId)).orderBy(asc(dailyMetrics.date));
    return toCsv(rows, [col("date"), col("waterMl", "water_ml"), col("steps"), col("notes")]);
  },

  async gym(userId) {
    const rows = await db
      .select({ set: workoutSets, session: workoutSessions, exercise: exercises, dayName: workoutSplitDays.name })
      .from(workoutSets)
      .innerJoin(workoutSessions, eq(workoutSets.sessionId, workoutSessions.id))
      .innerJoin(exercises, eq(workoutSets.exerciseId, exercises.id))
      .leftJoin(workoutSplitDays, eq(workoutSessions.splitDayId, workoutSplitDays.id))
      .where(eq(workoutSets.userId, userId))
      .orderBy(asc(workoutSessions.date), asc(workoutSessions.createdAt), asc(workoutSets.setOrder), asc(workoutSets.createdAt));
    return toCsv(rows, [
      { header: "date", get: (r) => r.session.date },
      { header: "workout", get: (r) => r.dayName },
      { header: "deload", get: (r) => r.session.isDeload },
      { header: "exercise", get: (r) => r.exercise.name },
      { header: "muscle_group", get: (r) => r.exercise.muscleGroup },
      { header: "set", get: (r) => r.set.setOrder },
      { header: "reps", get: (r) => r.set.reps },
      { header: "load_type", get: (r) => r.set.loadType },
      { header: "load", get: (r) => r.set.loadValue },
      { header: "plate_kg", get: (r) => r.set.plateKg },
      { header: "extra_kg", get: (r) => r.set.extraKg },
      { header: "to_failure", get: (r) => r.set.isFailure },
      { header: "partial", get: (r) => r.set.isPartial },
      { header: "good_form", get: (r) => r.set.isGoodForm },
    ]);
  },

  async tasks(userId) {
    const [rows, ticks] = await Promise.all([
      db.select().from(todos).where(eq(todos.userId, userId)).orderBy(asc(todos.dueDate), asc(todos.createdAt)),
      db.select().from(todoCompletions).where(eq(todoCompletions.userId, userId)).orderBy(asc(todoCompletions.day)),
    ]);
    const days = new Map<string, string[]>();
    for (const t of ticks) days.set(t.todoId, [...(days.get(t.todoId) ?? []), t.day]);
    return toCsv(rows, [
      col("space"),
      col("title"),
      col("category"),
      { header: "repeats_daily", get: (r) => r.isRecurring },
      { header: "due_date", get: (r) => r.dueDate },
      { header: "original_due_date", get: (r) => r.originalDueDate },
      { header: "deleted_on", get: (r) => r.deletedOn },
      { header: "reminder_time", get: (r) => r.reminderTime },
      { header: "done", get: (r) => r.isCompleted },
      { header: "ticked_days", get: (r) => (days.get(r.id) ?? []).join(" ") },
    ]);
  },

  async shopping(userId) {
    const rows = await db.select().from(shoppingItems).where(eq(shoppingItems.userId, userId)).orderBy(asc(shoppingItems.createdAt));
    return toCsv(rows, [
      col("name"),
      col("amount"),
      col("unit"),
      col("category"),
      { header: "bought", get: (r) => r.isBought },
      { header: "history", get: (r) => r.isHistory },
      { header: "added", get: (r) => day(r.createdAt) },
      { header: "cleared", get: (r) => day(r.clearedAt) },
    ]);
  },

  async wishlist(userId) {
    const rows = await db.select().from(wishlistItems).where(eq(wishlistItems.userId, userId)).orderBy(asc(wishlistItems.createdAt));
    return toCsv(rows, [
      col("name"),
      col("url"),
      col("estimatedPrice", "estimated_price"),
      col("priority"),
      col("category"),
      { header: "added", get: (r) => day(r.createdAt) },
    ]);
  },
};

// A byte order mark makes Excel read the file as UTF-8 (the app's text has diacritics).
const BOM = "\uFEFF";

/** The text of one download, with its file extension and content type. */
export async function exportFile(userId: string, file: ExportFile) {
  if (file === "all") return { body: await exportJson(userId), ext: "json", type: "application/json; charset=utf-8" };
  return { body: BOM + (await csvBuilders[file](userId)), ext: "csv", type: "text/csv; charset=utf-8" };
}

export const isExportFile = (value: string | null): value is ExportFile => EXPORT_FILES.some((f) => f === value);
