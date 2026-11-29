import { randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { seedUser } from "./auth";
import { resetDb } from "./db";
import { seedUpperLowerSplit } from "./split-fixture";
import { DEFAULT_EXERCISES, ensureDefaultExercises, ensureUserSplit } from "@/lib/gym-seed";

const admin = new Pool({ connectionString: process.env.DATABASE_URL_MIGRATE });
const exerciseCount = async (userId: string) =>
  Number((await admin.query("SELECT count(*) AS n FROM workout_split_day_exercises x JOIN workout_split_days d ON d.id = x.split_day_id WHERE d.user_id = $1", [userId])).rows[0].n);
const splitsOf = async (userId: string) => (await admin.query("SELECT name FROM workout_splits WHERE user_id = $1", [userId])).rows.map((r) => r.name as string);

describe("the Upper / Lower routine fixture", () => {
  let userA: string;
  let userB: string;

  beforeEach(async () => {
    await resetDb(admin);
    userA = await seedUser(`split-a-${randomUUID()}`);
    userB = await seedUser(`split-b-${randomUUID()}`);
  });

  afterAll(async () => {
    await admin.end();
  });

  it("answers no-catalog and writes nothing while a shared exercise is missing", async () => {
    expect(await seedUpperLowerSplit(admin, userA)).toBe("no-catalog");
    expect(await splitsOf(userA)).toEqual([]);
    await ensureDefaultExercises();
    await admin.query("DELETE FROM exercises WHERE user_id IS NULL AND name = $1", [DEFAULT_EXERCISES[0].name]);
    expect(await seedUpperLowerSplit(admin, userA)).toBe("no-catalog");
    expect(await splitsOf(userA)).toEqual([]);
  });

  it("seeds a new user: 7 days, 32 exercise rows, the empty new-account routine replaced", async () => {
    await ensureDefaultExercises();
    await ensureUserSplit(userA);
    expect(await seedUpperLowerSplit(admin, userA)).toBe("seeded");
    expect(await splitsOf(userA)).toEqual(["Upper / Lower 5-Day"]);
    const days = (await admin.query("SELECT name, is_rest FROM workout_split_days WHERE user_id = $1 ORDER BY order_index", [userA])).rows;
    expect(days.map((d) => d.name)).toEqual(["Upper (chest)", "Legs (hamstrings)", "Rest", "Upper (back)", "Legs (quads)", "Arms", "Rest"]);
    expect(days.map((d) => d.is_rest)).toEqual([false, false, true, false, false, false, true]);
    expect(await exerciseCount(userA)).toBe(7 + 6 + 7 + 6 + 6);
  });

  it("puts the squat and the seated curl in the routine, not the other lift of each pair", async () => {
    await ensureDefaultExercises();
    expect(await seedUpperLowerSplit(admin, userA)).toBe("seeded");
    const { rows } = await admin.query(
      "SELECT DISTINCT e.name FROM workout_split_day_exercises x JOIN workout_split_days d ON d.id = x.split_day_id JOIN exercises e ON e.id = x.exercise_id WHERE d.user_id = $1",
      [userA],
    );
    const names = rows.map((r) => r.name as string);
    expect(names).toEqual(expect.arrayContaining(["Barbell squat", "Seated hamstring curl"]));
    expect(names).not.toContain("Leg press");
    expect(names).not.toContain("Lying hamstring curl");
  });

  it("keeps a routine that has exercises and seeds only once", async () => {
    await ensureDefaultExercises();
    expect(await seedUpperLowerSplit(admin, userA)).toBe("seeded");
    const before = (await admin.query("SELECT id FROM workout_splits WHERE user_id = $1", [userA])).rows;
    expect(await seedUpperLowerSplit(admin, userA)).toBe("kept");
    expect((await admin.query("SELECT id FROM workout_splits WHERE user_id = $1", [userA])).rows).toEqual(before);
  });

  it("seeds through a plain pg Client", async () => {
    await ensureDefaultExercises();
    const client = new Client({ connectionString: process.env.DATABASE_URL_MIGRATE });
    await client.connect();
    try {
      expect(await seedUpperLowerSplit(client, userA)).toBe("seeded");
    } finally {
      await client.end();
    }
    expect((await admin.query("SELECT 1 FROM workout_split_days WHERE user_id = $1", [userA])).rowCount).toBe(7);
  });

  it("leaves another user's routine untouched", async () => {
    await ensureDefaultExercises();
    await ensureUserSplit(userB);
    const other = (await admin.query("SELECT id FROM workout_splits WHERE user_id = $1", [userB])).rows;
    expect(await seedUpperLowerSplit(admin, userA)).toBe("seeded");
    expect((await admin.query("SELECT id FROM workout_splits WHERE user_id = $1", [userB])).rows).toEqual(other);
    expect(await exerciseCount(userB)).toBe(0);
    expect((await admin.query("SELECT 1 FROM workout_split_days WHERE user_id = $1", [userB])).rowCount).toBe(7);
  });
});
