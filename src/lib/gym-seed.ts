import { eq, isNull, sql } from "drizzle-orm";
import { db } from "@/server/db";
import { exercises, workoutSplits, workoutSplitDays } from "@/db/schema";

export const DEFAULT_EXERCISES = [
  // Chest
  { name: "Incline barbell press", muscleGroup: "chest", equipmentType: "barbell" },
  { name: "Flat barbell bench press", muscleGroup: "chest", equipmentType: "barbell" },
  { name: "Cable fly (push down)", muscleGroup: "chest", equipmentType: "cable" },
  { name: "Dumbbell bench press", muscleGroup: "chest", equipmentType: "dumbbell" },
  // Back
  { name: "Weighted pull-ups", muscleGroup: "back", equipmentType: "bodyweight" },
  { name: "Chest-supported row", muscleGroup: "back", equipmentType: "machine" },
  { name: "Lat pulldown", muscleGroup: "back", equipmentType: "cable" },
  { name: "Barbell deadlift", muscleGroup: "back", equipmentType: "barbell" },
  // Legs
  { name: "Seated hamstring curl", muscleGroup: "hamstrings", equipmentType: "machine" },
  { name: "Lying hamstring curl", muscleGroup: "hamstrings", equipmentType: "machine" },
  { name: "Barbell squat", muscleGroup: "quads", equipmentType: "barbell" },
  { name: "Leg press", muscleGroup: "quads", equipmentType: "machine" },
  { name: "RDL (Romanian Deadlift)", muscleGroup: "hamstrings", equipmentType: "barbell" },
  { name: "Leg extension", muscleGroup: "quads", equipmentType: "machine" },
  { name: "Abductors (outside)", muscleGroup: "glutes", equipmentType: "machine" },
  { name: "Adductors (inside)", muscleGroup: "adductors", equipmentType: "machine" },
  { name: "Hip thrust", muscleGroup: "glutes", equipmentType: "barbell" },
  { name: "Standing calf raise", muscleGroup: "calves", equipmentType: "machine" },
  // Shoulders
  { name: "Lateral raise (high)", muscleGroup: "shoulders", equipmentType: "cable" },
  { name: "Dumbbell lateral raise", muscleGroup: "shoulders", equipmentType: "dumbbell" },
  { name: "Overhead press", muscleGroup: "shoulders", equipmentType: "barbell" },
  // Arms
  { name: "Cable overhead extension (high)", muscleGroup: "triceps", equipmentType: "cable" },
  { name: "Cable pushdown (low)", muscleGroup: "triceps", equipmentType: "cable" },
  { name: "Bayesian curl (high)", muscleGroup: "biceps", equipmentType: "cable" },
  { name: "Incline curl", muscleGroup: "biceps", equipmentType: "dumbbell" },
  { name: "Dumbbell curl", muscleGroup: "biceps", equipmentType: "dumbbell" },
  // Abs
  { name: "Cable crunch", muscleGroup: "abs", equipmentType: "cable" },
  { name: "Hanging leg raise", muscleGroup: "abs", equipmentType: "bodyweight" },
] as const;

let seeding: Promise<Map<string, string>> | null = null;

/** Concurrent callers (the page loads the split and the exercise list together) share one seeding run, so a first visit never inserts the defaults twice. */
export function ensureDefaultExercises(): Promise<Map<string, string>> {
  return (seeding ??= seedDefaultExercises().finally(() => {
    seeding = null;
  }));
}

async function seedDefaultExercises(): Promise<Map<string, string>> {
  const defaults = () => db.select({ id: exercises.id, name: exercises.name }).from(exercises).where(isNull(exercises.userId));
  const nameToId = new Map((await defaults()).map((row) => [row.name, row.id]));

  const toInsert = DEFAULT_EXERCISES.filter((ex) => !nameToId.has(ex.name));
  if (toInsert.length > 0) {
    await db
      .insert(exercises)
      .values(toInsert.map((ex) => ({ name: ex.name, muscleGroup: ex.muscleGroup, equipmentType: ex.equipmentType, isCustom: false, userId: null })))
      .onConflictDoNothing(); // a seed running at the same moment may have inserted them
    for (const row of await defaults()) nameToId.set(row.name, row.id);
  }

  return nameToId;
}

/** Serialises one kind of write per user until the transaction ends (Postgres advisory lock, no migration needed). */
export const lockUser = (tx: Pick<typeof db, "execute">, scope: string, userId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${scope}:${userId}`}))`);

/** A new account's routine (D-051): "My routine", active, with seven rest days and no exercises. */
export async function ensureUserSplit(userId: string): Promise<string> {
  const existingSplits = await db
    .select({ id: workoutSplits.id })
    .from(workoutSplits)
    .where(eq(workoutSplits.userId, userId))
    .limit(1);

  if (existingSplits.length > 0) {
    return existingSplits[0].id;
  }

  // One transaction under a per-user lock: a half-built split never shows, and two first visits at once build one.
  return db.transaction(async (tx) => {
    await lockUser(tx, "split", userId); // scripts/upper-lower-split.cjs takes the same key
    const [again] = await tx.select({ id: workoutSplits.id }).from(workoutSplits).where(eq(workoutSplits.userId, userId)).limit(1);
    if (again) return again.id;

    const [split] = await tx
      .insert(workoutSplits)
      .values({ userId, name: "My routine", isActive: true })
      .returning({ id: workoutSplits.id });

    await tx.insert(workoutSplitDays).values(
      Array.from({ length: 7 }, (_, dayOfWeek) => ({
        splitId: split.id,
        userId,
        dayOfWeek,
        name: "Rest",
        isRest: true,
        orderIndex: dayOfWeek,
      })),
    );

    return split.id;
  });
}
