// The owner's Upper / Lower 5-Day routine, as a fixture: the dev seed and the tests give a user this routine through
// seedUpperLowerSplit. The app never builds it; a new account starts with an empty routine (D-051).
// Plain CommonJS with no app imports, so `npm run seed:dev` (plain node) and the TypeScript tests load the same spec.

const SPLIT_NAME = "Upper / Lower 5-Day";

// The seven days, Sunday (0) first; every exercise is a shared catalog exercise, named as the catalog names it.
const DAYS = [
  {
    dayOfWeek: 0,
    name: "Upper (chest)",
    isRest: false,
    exercises: [
      { name: "Incline barbell press", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Cable fly (push down)", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Weighted pull-ups", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Lateral raise (high)", targetSets: 2, minReps: 8, maxReps: 12 },
      { name: "Chest-supported row", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Cable overhead extension (high)", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Bayesian curl (high)", targetSets: 2, minReps: 5, maxReps: 8 },
    ],
  },
  {
    dayOfWeek: 1,
    name: "Legs (hamstrings)",
    isRest: false,
    exercises: [
      { name: "Seated/lying hamstring curl", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Barbell squat / Leg press", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "RDL (Romanian Deadlift)", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Leg extension", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Abductors (outside)", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Standing calf raise", targetSets: 2, minReps: 8, maxReps: 10 },
    ],
  },
  { dayOfWeek: 2, name: "Rest", isRest: true, exercises: [] },
  {
    dayOfWeek: 3,
    name: "Upper (back)",
    isRest: false,
    exercises: [
      { name: "Incline barbell press", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Cable fly (push down)", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Weighted pull-ups", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Lateral raise (high)", targetSets: 2, minReps: 8, maxReps: 12 },
      { name: "Chest-supported row", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Cable overhead extension (high)", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Bayesian curl (high)", targetSets: 2, minReps: 8, maxReps: 10 },
    ],
  },
  {
    dayOfWeek: 4,
    name: "Legs (quads)",
    isRest: false,
    exercises: [
      { name: "Seated/lying hamstring curl", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Barbell squat / Leg press", targetSets: 2, minReps: 5, maxReps: 8 },
      { name: "Hip thrust", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Leg extension", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Adductors (inside)", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Standing calf raise", targetSets: 2, minReps: 8, maxReps: 10 },
    ],
  },
  {
    dayOfWeek: 5,
    name: "Arms",
    isRest: false,
    exercises: [
      { name: "Incline curl", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Dumbbell curl", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Cable pushdown (low)", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Cable overhead extension (high)", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Overhead press", targetSets: 2, minReps: 8, maxReps: 10 },
      { name: "Lateral raise (high)", targetSets: 2, minReps: 8, maxReps: 12 },
    ],
  },
  { dayOfWeek: 6, name: "Rest", isRest: true, exercises: [] },
];

/**
 * Gives the user the Upper / Lower routine, in one transaction.
 * `client` is a pg Pool, or a pg Client with no transaction open (it opens its own).
 * Answers "kept" (the user's routine already has an exercise: nothing written), "no-catalog" (an exercise the routine
 * names is not a shared catalog exercise yet: nothing written; open the Gym page once) or "seeded" (the user's empty
 * routine, if any, was replaced by this one).
 */
async function seedUpperLowerSplit(client, userId) {
  const isPool = typeof client.totalCount === "number";
  const db = isPool ? await client.connect() : client;
  let brokenBy;
  try {
    await db.query("BEGIN");
    try {
      const result = await seed(db, userId);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await db.query("ROLLBACK");
      } catch (rollbackError) {
        brokenBy = rollbackError; // a connection that cannot roll back must not go back to the pool
      }
      throw error;
    }
  } finally {
    if (isPool) db.release(brokenBy);
  }
}

async function seed(db, userId) {
  // The key `split:<userId>` is the one lockUser(tx, "split", userId) takes in src/lib/gym-seed.ts while the app builds a new
  // account's routine, so a first page load at the same moment waits.
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`split:${userId}`]);
  const { rowCount: has } = await db.query(
    `SELECT 1 FROM workout_split_day_exercises x JOIN workout_split_days d ON d.id = x.split_day_id
      WHERE d.user_id = $1 LIMIT 1`,
    [userId],
  );
  if (has) return "kept";

  const names = [...new Set(DAYS.flatMap((day) => day.exercises.map((exercise) => exercise.name)))];
  const { rows } = await db.query("SELECT id, name FROM exercises WHERE user_id IS NULL AND name = ANY($1)", [names]);
  const ids = new Map(rows.map((row) => [row.name, row.id]));
  if (names.some((name) => !ids.has(name))) return "no-catalog";

  // The routine a new account gets has no exercises (D-051): this fixture replaces it.
  await db.query("DELETE FROM workout_splits WHERE user_id = $1", [userId]);
  const { rows: [split] } = await db.query(
    "INSERT INTO workout_splits (user_id, name, is_active) VALUES ($1, $2, true) RETURNING id",
    [userId, SPLIT_NAME],
  );
  for (const [order, day] of DAYS.entries()) {
    const { rows: [created] } = await db.query(
      `INSERT INTO workout_split_days (split_id, user_id, day_of_week, name, is_rest, order_index)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [split.id, userId, day.dayOfWeek, day.name, day.isRest, order],
    );
    for (const [index, exercise] of day.exercises.entries()) {
      await db.query(
        `INSERT INTO workout_split_day_exercises (split_day_id, exercise_id, order_index, target_sets, min_reps, max_reps)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [created.id, ids.get(exercise.name), index, exercise.targetSets, exercise.minReps, exercise.maxReps],
      );
    }
  }
  return "seeded";
}

module.exports = { seedUpperLowerSplit };
