import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Client, Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "./db";
import { APP_TZ } from "@/lib/format-date";

// scripts/purge-history.cjs is the owner's manual tool (D-091); the test calls its function on the local test database only.
type Counts = Record<string, number>;
type PurgeResult = { before: string; dryRun: boolean; keep: string[]; removed: Counts; remaining: Counts };
const script = createRequire(join(process.cwd(), "package.json"))("./scripts/purge-history.cjs") as {
  purgeHistory: (client: Client, options: { before: string; keep: string[]; dryRun?: boolean }) => Promise<PurgeResult>;
  parseArgs: (argv: string[]) => { before: string; keep?: string[]; dryRun: boolean; yes: boolean };
  APP_TZ: string;
  PURGED_TABLES: string[];
  KEPT_TABLES: string[];
  ALL_TABLES: string[];
};

const admin = new Pool({ connectionString: process.env.DATABASE_URL_MIGRATE });
// The cutoff is fixed: the day the owner's history starts. Days are relative to it, never to the clock.
const BEFORE = "2026-11-30";
const OLD = "2026-11-01";
const YESTERDAY = "2026-11-29";
const TODAY = "2026-11-30";

const q = (sql: string, params: unknown[] = []) => admin.query(sql, params);
const id = async (sql: string, params: unknown[]) => (await q(sql, params)).rows[0].id as string;

async function withClient<T>(run: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: process.env.DATABASE_URL_MIGRATE });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
const purge = (options: { before?: string; keep: string[]; dryRun?: boolean }) =>
  withClient((client) => script.purgeHistory(client, { before: BEFORE, ...options }));

async function countAll(): Promise<Counts> {
  const counts: Counts = {};
  for (const table of script.ALL_TABLES) counts[table] = (await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
  return counts;
}

/** One user with a row on both sides of the cutoff in every history table, and a row in every table that stays. */
async function seedUser(subject: string, sharedExercise: string) {
  const userId = await id("INSERT INTO users (issuer, subject) VALUES ('test', $1) RETURNING id", [subject]);
  const custom = await id(
    "INSERT INTO exercises (user_id, name, muscle_group, equipment_type, is_custom, created_at) VALUES ($1, 'Custom', 'chest', 'barbell', true, '2026-10-01') RETURNING id",
    [userId],
  );

  // Gym: sessions by day, every set and change created long ago so created_at can not be what decides.
  const session = (date: string, minutes: number | null, label: string) =>
    id("INSERT INTO workout_sessions (user_id, date, duration_minutes, notes) VALUES ($1, $2, $3, $4) RETURNING id", [userId, date, minutes, label]);
  const sessions = {
    old: await session(OLD, 60, "old"),
    yesterday: await session(YESTERDAY, 60, "yesterday"),
    todayDone: await session(TODAY, 45, "today-done"),
    todayOpen: await session(TODAY, null, "today-open"),
  };
  for (const [index, sessionId] of Object.values(sessions).entries()) {
    await q(
      "INSERT INTO workout_sets (session_id, user_id, exercise_id, set_order, reps, load_type, load_value, created_at) VALUES ($1, $2, $3, $4, 8, 'kg', 50, '2026-11-01')",
      [sessionId, userId, custom, index],
    );
  }
  await q(
    "INSERT INTO workout_sets (session_id, user_id, exercise_id, set_order, reps, load_type, load_value, created_at) VALUES ($1, $2, $3, 9, 8, 'kg', 50, '2026-11-01')",
    [sessions.old, userId, sharedExercise],
  );
  for (const sessionId of [sessions.old, sessions.todayOpen]) {
    await q("INSERT INTO workout_session_changes (session_id, user_id, exercise_id, swap_exercise_id) VALUES ($1, $2, $3, $4)", [sessionId, userId, custom, sharedExercise]);
  }

  // Tasks.
  const todo = (
    title: string,
    o: { recurring?: boolean; due: string; deletedOn?: string; completed?: boolean; completedAt?: string | null; createdAt?: string; carried?: boolean },
  ) =>
    id(
      `INSERT INTO todos (user_id, title, is_recurring, recurrence_pattern, due_date, deleted_on, is_completed, completed_at, is_carried_over, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [userId, title, o.recurring ?? false, o.recurring ? "daily" : "none", o.due, o.deletedOn ?? null, o.completed ?? false, o.completedAt ?? null, o.carried ?? false, o.createdAt ?? "2026-11-20"],
    );
  const tick = (todoId: string, day: string) =>
    q("INSERT INTO todo_completions (todo_id, user_id, day, completed_at) VALUES ($1, $2, $3::date, $3::date::timestamptz)", [todoId, userId, day]);
  const liveDaily = await todo("liveDaily", { recurring: true, due: TODAY, createdAt: "2026-10-30" });
  for (const day of [OLD, YESTERDAY, TODAY]) await tick(liveDaily, day);
  await tick(await todo("doneYesterday", { due: YESTERDAY, completed: true, completedAt: "2026-11-29T12:00:00Z" }), YESTERDAY);
  await todo("doneNoTime", { due: OLD, completed: true });
  await todo("doneToday", { due: TODAY, completed: true, completedAt: "2026-11-30T08:00:00Z" });
  // 23:59:59 and 00:00:00 in Europe/Bucharest (UTC+2 in November).
  await todo("doneJustBefore", { due: YESTERDAY, completed: true, completedAt: "2026-11-29T21:59:59Z" });
  await todo("doneJustAfter", { due: TODAY, completed: true, completedAt: "2026-11-29T22:00:00Z" });
  await todo("openOld", { due: TODAY, createdAt: "2026-10-30", carried: true });
  await tick(await todo("deletedOld", { recurring: true, due: "2026-11-20", deletedOn: "2026-11-20" }), OLD);
  await tick(await todo("deletedToday", { recurring: true, due: TODAY, deletedOn: TODAY }), OLD);
  for (const day of [OLD, YESTERDAY, TODAY]) {
    await q("INSERT INTO todo_day_stats (user_id, space, day, done, total) VALUES ($1, 'personal', $2, 1, 2)", [userId, day]);
    await q("INSERT INTO weight_entries (user_id, date, kilograms) VALUES ($1, $2, 80)", [userId, day]);
    await q("INSERT INTO daily_metrics (user_id, date, water_ml, steps) VALUES ($1, $2, 1000, 2000)", [userId, day]);
    await q("INSERT INTO meals (user_id, date, name) VALUES ($1, $2::date, 'meal ' || $2::text)", [userId, day]);
  }
  // Deload weeks (each starts on a Sunday): ended long ago, ended the day before the cutoff, the running one.
  for (const week of ["2026-11-15", "2026-11-23", "2026-11-29"]) await q("INSERT INTO deload_weeks (user_id, week_start) VALUES ($1, $2)", [userId, week]);

  // Shopping: history by when it was cleared (the pair at 23:59:59 and 00:00:00 Bucharest), the live list, a bought item not cleared.
  const history = (name: string, clearedAt: string) =>
    q("INSERT INTO shopping_items (user_id, name, is_bought, is_history, cleared_at, created_at) VALUES ($1, $2, true, true, $3, '2026-10-30')", [userId, name, clearedAt]);
  await history("histYesterday", "2026-11-29T12:00:00Z");
  await history("histToday", "2026-11-30T09:00:00Z");
  await history("histJustBefore", "2026-11-29T21:59:59Z");
  await history("histJustAfter", "2026-11-29T22:00:00Z");
  await q("INSERT INTO shopping_items (user_id, name, created_at) VALUES ($1, 'live', '2026-10-30')", [userId]);
  await q("INSERT INTO shopping_items (user_id, name, is_bought, checked_at, created_at) VALUES ($1, 'boughtOld', true, '2026-11-01', '2026-10-30')", [userId]);

  // What stays whatever its age.
  await q("INSERT INTO wishlist_items (user_id, name, estimated_price, created_at) VALUES ($1, 'wish', 10, '2026-10-01')", [userId]);
  await q("INSERT INTO shopping_categories (user_id, name) VALUES ($1, 'aisle')", [userId]);
  await q("INSERT INTO shopping_units (user_id, name) VALUES ($1, 'pack')", [userId]);
  await q("INSERT INTO item_categories (user_id, scope, name) VALUES ($1, 'wishlist', 'tech')", [userId]);
  const recipe = await id("INSERT INTO recipes (user_id, name, created_at) VALUES ($1, 'soup', '2026-10-01') RETURNING id", [userId]);
  await q('INSERT INTO recipe_ingredients ("recipeId", name) VALUES ($1, \'water\')', [recipe]);
  const split = await id("INSERT INTO workout_splits (user_id, name, created_at) VALUES ($1, 'Split', '2026-10-01') RETURNING id", [userId]);
  const splitDay = await id("INSERT INTO workout_split_days (split_id, user_id, day_of_week, name) VALUES ($1, $2, 1, 'Day') RETURNING id", [split, userId]);
  await q("INSERT INTO workout_split_day_exercises (split_day_id, exercise_id, order_index) VALUES ($1, $2, 0)", [splitDay, custom]);
  await q("INSERT INTO exercise_plate_weights (user_id, exercise_id, kg) VALUES ($1, $2, 20)", [userId, custom]);
  await q("INSERT INTO nutrition_targets (user_id) VALUES ($1)", [userId]);
  await q("INSERT INTO user_sessions (user_id) VALUES ($1)", [userId]);
  await q("INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key) VALUES ($1, $2, 'p', 'a')", [userId, `https://fcm.googleapis.com/${userId}`]);
  await q("INSERT INTO claude_connections (user_id, token_encrypted) VALUES ($1, 'x')", [userId]);
  return userId;
}

/** What one user has left, as sorted labels per table. */
async function survivors(userId: string) {
  const queries: Record<string, string> = {
    workout_sessions: "SELECT notes AS v FROM workout_sessions WHERE user_id = $1",
    workout_sets: "SELECT s.notes AS v FROM workout_sets x JOIN workout_sessions s ON s.id = x.session_id WHERE x.user_id = $1",
    workout_session_changes: "SELECT s.notes AS v FROM workout_session_changes x JOIN workout_sessions s ON s.id = x.session_id WHERE x.user_id = $1",
    todos: "SELECT title AS v FROM todos WHERE user_id = $1",
    todo_completions: "SELECT t.title || '|' || to_char(c.day, 'YYYY-MM-DD') AS v FROM todo_completions c JOIN todos t ON t.id = c.todo_id WHERE c.user_id = $1",
    todo_day_stats: "SELECT to_char(day, 'YYYY-MM-DD') AS v FROM todo_day_stats WHERE user_id = $1",
    weight_entries: "SELECT to_char(date, 'YYYY-MM-DD') AS v FROM weight_entries WHERE user_id = $1",
    daily_metrics: "SELECT to_char(date, 'YYYY-MM-DD') AS v FROM daily_metrics WHERE user_id = $1",
    meals: "SELECT to_char(date, 'YYYY-MM-DD') AS v FROM meals WHERE user_id = $1",
    deload_weeks: "SELECT to_char(week_start, 'YYYY-MM-DD') AS v FROM deload_weeks WHERE user_id = $1",
    shopping_items: "SELECT name AS v FROM shopping_items WHERE user_id = $1",
    // Kept on purpose: counts.
    wishlist_items: "SELECT name AS v FROM wishlist_items WHERE user_id = $1",
    shopping_categories: "SELECT name AS v FROM shopping_categories WHERE user_id = $1",
    shopping_units: "SELECT name AS v FROM shopping_units WHERE user_id = $1",
    item_categories: "SELECT name AS v FROM item_categories WHERE user_id = $1",
    recipes: "SELECT name AS v FROM recipes WHERE user_id = $1",
    recipe_ingredients: "SELECT i.name AS v FROM recipe_ingredients i JOIN recipes r ON r.id = i.\"recipeId\" WHERE r.user_id = $1",
    exercises: "SELECT name AS v FROM exercises WHERE user_id = $1",
    exercise_plate_weights: "SELECT kg::text AS v FROM exercise_plate_weights WHERE user_id = $1",
    workout_splits: "SELECT name AS v FROM workout_splits WHERE user_id = $1",
    workout_split_days: "SELECT name AS v FROM workout_split_days WHERE user_id = $1",
    workout_split_day_exercises: "SELECT x.order_index::text AS v FROM workout_split_day_exercises x JOIN workout_split_days d ON d.id = x.split_day_id WHERE d.user_id = $1",
    nutrition_targets: "SELECT calories::text AS v FROM nutrition_targets WHERE user_id = $1",
    user_sessions: "SELECT 's' AS v FROM user_sessions WHERE user_id = $1",
    push_subscriptions: "SELECT 'p' AS v FROM push_subscriptions WHERE user_id = $1",
    claude_connections: "SELECT 'c' AS v FROM claude_connections WHERE user_id = $1",
    users: "SELECT subject AS v FROM users WHERE id = $1",
  };
  const out: Record<string, string[]> = {};
  for (const [table, sql] of Object.entries(queries)) out[table] = (await q(sql, [userId])).rows.map((r) => r.v as string).sort();
  return out;
}

// What a kept user has left: today and the open workout, the live tasks and list, everything that is not history.
const KEPT_USER_LEFT = {
  workout_sessions: ["today-done", "today-open"],
  workout_sets: ["today-done", "today-open"],
  workout_session_changes: ["today-open"],
  todos: ["deletedToday", "doneJustAfter", "doneToday", "liveDaily", "openOld"],
  todo_completions: ["liveDaily|2026-11-30"],
  todo_day_stats: [TODAY],
  weight_entries: [TODAY],
  daily_metrics: [TODAY],
  meals: [TODAY],
  deload_weeks: ["2026-11-29"],
  shopping_items: ["boughtOld", "histJustAfter", "histToday", "live"],
  wishlist_items: ["wish"],
  shopping_categories: ["aisle"],
  shopping_units: ["pack"],
  item_categories: ["tech"],
  recipes: ["soup"],
  recipe_ingredients: ["water"],
  exercises: ["Custom"],
  exercise_plate_weights: ["20.00"],
  workout_splits: ["Split"],
  workout_split_days: ["Day"],
  workout_split_day_exercises: ["0"],
  nutrition_targets: ["3350"],
  user_sessions: ["s"],
  push_subscriptions: ["p"],
  claude_connections: ["c"],
};

describe("purge-history script", () => {
  let a: string;
  let b: string;
  let c: string;
  let shared: string;

  beforeEach(async () => {
    await resetDb(admin);
    shared = await id("INSERT INTO exercises (user_id, name, muscle_group, equipment_type) VALUES (NULL, 'Shared bench', 'chest', 'barbell') RETURNING id", []);
    a = await seedUser("purge-a", shared);
    b = await seedUser("purge-b", shared);
    c = await seedUser("purge-c", shared);
  });

  afterAll(async () => {
    await admin.end();
  });

  it("keeps two users' living data and today, removes history before the cutoff and the third user entirely", async () => {
    const result = await purge({ keep: [a, b] });

    for (const userId of [a, b]) {
      expect(await survivors(userId)).toEqual({ ...KEPT_USER_LEFT, users: [userId === a ? "purge-a" : "purge-b"] });
    }
    // The third user and everything of theirs is gone, by cascade.
    const left = await survivors(c);
    for (const rows of Object.values(left)) expect(rows).toEqual([]);
    // The shared exercise (no owner) is never touched, and its swap and routine references are intact.
    expect((await q("SELECT name FROM exercises WHERE user_id IS NULL")).rows).toEqual([{ name: "Shared bench" }]);
    expect((await q("SELECT count(*)::int AS n FROM workout_session_changes WHERE swap_exercise_id = $1", [shared])).rows[0].n).toBe(2);

    // Rows removed per table = the three users' rows before, minus what is left, hand-counted: 2 kept users x history + the third's all.
    expect(result.dryRun).toBe(false);
    expect(result.keep).toEqual([a, b]);
    expect(result.removed).toMatchObject({
      users: 1,
      workout_sessions: 8,
      workout_sets: 11,
      workout_session_changes: 4,
      todo_completions: 16,
      todo_day_stats: 7,
      todos: 17,
      weight_entries: 7,
      daily_metrics: 7,
      meals: 7,
      deload_weeks: 7,
      shopping_items: 10,
      // Only the third user's: kept tables lose rows only by the cascade of an account that goes.
      user_sessions: 1,
      push_subscriptions: 1,
      claude_connections: 1,
      nutrition_targets: 1,
      wishlist_items: 1,
      shopping_categories: 1,
      shopping_units: 1,
      item_categories: 1,
      recipes: 1,
      recipe_ingredients: 1,
      exercises: 1,
      exercise_plate_weights: 1,
      workout_splits: 1,
      workout_split_days: 1,
      workout_split_day_exercises: 1,
    });
    expect(result.remaining).toEqual(await countAll());
  });

  it("a dry run changes nothing and returns the same counts as the real run", async () => {
    const before = await countAll();
    const dry = await purge({ keep: [a, b], dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(await countAll()).toEqual(before);
    expect((await q("SELECT count(*)::int AS n FROM users")).rows[0].n).toBe(3);

    const real = await purge({ keep: [a, b] });
    expect(real.removed).toEqual(dry.removed);
    expect(real.remaining).toEqual(dry.remaining);
  });

  it("is safe to run twice: the second run removes nothing", async () => {
    await purge({ keep: [a, b] });
    const second = await purge({ keep: [a, b] });
    expect(Object.values(second.removed).every((n) => n === 0)).toBe(true);
  });

  it("keeps a single user when only one id is given", async () => {
    const result = await purge({ keep: [a] });
    expect(result.removed.users).toBe(2);
    expect((await q("SELECT id FROM users")).rows).toEqual([{ id: a }]);
  });

  it("refuses an empty keep list, an unknown id, a bad id, a future date and a bad date, and changes nothing", async () => {
    const before = await countAll();
    await expect(purge({ keep: [] })).rejects.toThrow(/at least one/);
    await expect(purge({ keep: [a, randomUUID()] })).rejects.toThrow(/No such user/);
    await expect(purge({ keep: ["not-an-id"] })).rejects.toThrow(/Not a user id/);
    await expect(purge({ before: "2999-01-01", keep: [a] })).rejects.toThrow(/after today/);
    await expect(purge({ before: "2026-02-30", keep: [a] })).rejects.toThrow(/real date/);
    await expect(purge({ before: "30.11.2026", keep: [a] })).rejects.toThrow(/real date/);
    expect(await countAll()).toEqual(before);
  });

  it("reads its command line strictly: --before is required and a mistyped flag is an error, not a real run", () => {
    expect(script.parseArgs(["--before", BEFORE])).toEqual({ before: BEFORE, keep: undefined, dryRun: false, yes: false });
    expect(script.parseArgs(["--before", BEFORE, "--keep", `${a},${b}`, "--dry-run"])).toEqual({ before: BEFORE, keep: [a, b], dryRun: true, yes: false });
    expect(script.parseArgs(["--before", BEFORE, "--keep", `${a},${b}`, "--yes"])).toEqual({ before: BEFORE, keep: [a, b], dryRun: false, yes: true });
    // A real run is refused without --yes, with a pointer to the dry run.
    expect(() => script.parseArgs(["--before", BEFORE, "--keep", a])).toThrow(/--dry-run first/);
    expect(() => script.parseArgs([])).toThrow(/--before/);
    expect(() => script.parseArgs(["--before", BEFORE, "--dryrun"])).toThrow(/Unknown argument/);
    expect(() => script.parseArgs(["--before", BEFORE, "--keep"])).toThrow(/needs a value/);
    expect(() => script.parseArgs(["--before", "2999-01-01"])).toThrow(/after today/);
  });

  it("rolls everything back when a step fails after the accounts were already deleted", async () => {
    const before = await countAll();
    // Fails only for a kept user's meal, so the cascade of the third user (the first step) passes and the failure comes later.
    await q(`CREATE FUNCTION purge_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.user_id = '${a}' THEN RAISE EXCEPTION 'purge test failure'; END IF; RETURN OLD; END $$`);
    await q("CREATE TRIGGER purge_test_fail BEFORE DELETE ON meals FOR EACH ROW EXECUTE FUNCTION purge_test_fail()");
    try {
      await expect(purge({ keep: [a, b] })).rejects.toThrow(/purge test failure/);
    } finally {
      await q("DROP TRIGGER purge_test_fail ON meals");
      await q("DROP FUNCTION purge_test_fail()");
    }
    expect(await countAll()).toEqual(before);
    // The failed run left nothing behind: the next one works.
    expect((await purge({ keep: [a, b] })).removed.users).toBe(1);
  });

  it("uses the summer offset (UTC+3) for a July cutoff: 23:59:59 goes, 00:00:00 stays", async () => {
    const history = (name: string, clearedAt: string) =>
      q("INSERT INTO shopping_items (user_id, name, is_bought, is_history, cleared_at) VALUES ($1, $2, true, true, $3)", [a, name, clearedAt]);
    await history("summerBefore", "2026-06-30T20:59:59Z");
    await history("summerAfter", "2026-06-30T21:00:00Z");
    const doneOneOff = (title: string, completedAt: string) =>
      q("INSERT INTO todos (user_id, title, due_date, is_completed, completed_at) VALUES ($1, $2, '2026-06-30', true, $3)", [a, title, completedAt]);
    await doneOneOff("doneSummerBefore", "2026-06-30T20:59:59Z");
    await doneOneOff("doneSummerAfter", "2026-06-30T21:00:00Z");

    await purge({ before: "2026-07-01", keep: [a] });
    const names = async (sql: string) => (await q(sql, [a])).rows.map((r) => r.v as string).sort();
    expect(await names("SELECT name AS v FROM shopping_items WHERE user_id = $1 AND name LIKE 'summer%'")).toEqual(["summerAfter"]);
    expect(await names("SELECT title AS v FROM todos WHERE user_id = $1 AND title LIKE 'doneSummer%'")).toEqual(["doneSummerAfter"]);
    // Nothing of the November data is before July, so every one of its tasks stays.
    expect(await names("SELECT title AS v FROM todos WHERE user_id = $1 AND title NOT LIKE 'doneSummer%'")).toHaveLength(9);
  });

  it("uses the app's time zone", () => {
    expect(script.APP_TZ).toBe(APP_TZ);
  });

  it("knows every table of the public schema: a new table must be listed as purged or kept on purpose", async () => {
    const { rows } = await q("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name");
    const inDatabase = rows.map((r) => r.table_name as string);
    const listed = [...script.ALL_TABLES].sort();
    expect(new Set(listed).size, "a table is listed twice in scripts/purge-history.cjs").toBe(listed.length);
    const unknown = inDatabase.filter((t) => !listed.includes(t));
    expect(unknown, `new table(s) ${unknown.join(", ")}: add to PURGED_TABLES (with its delete) or KEPT_TABLES in scripts/purge-history.cjs`).toEqual([]);
    const stale = listed.filter((t) => !inDatabase.includes(t));
    expect(stale, `scripts/purge-history.cjs lists table(s) that no longer exist: ${stale.join(", ")}`).toEqual([]);
  });
});
