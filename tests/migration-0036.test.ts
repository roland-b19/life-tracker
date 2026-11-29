import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Builds a scratch database (never the test one, never the live one) at migration 0035, fills it with the two merged
// catalog entries and sets logged under both, runs 0036 and checks that every set keeps its exercise and gets the
// renamed name, and that the database itself refuses a change row whose user differs from its workout's.
// It needs the migration URL's role to create databases: the local and CI superuser.
const scratch = `migration_0036_${process.pid}`;
let admin: Pool;
// A Client, not a Pool, so DROP … WITH (FORCE) never kills a socket that is still closing (see migration-0035.test.ts).
let db: Client;
let folder: string;

const ids = {
  u1: "00000000-0000-0000-0000-000000000001",
  u2: "00000000-0000-0000-0000-000000000002",
  curl: "00000000-0000-0000-0000-0000000000c1",
  squat: "00000000-0000-0000-0000-0000000000c2",
  other: "00000000-0000-0000-0000-0000000000c3",
  s1: "00000000-0000-0000-0000-0000000000d1",
  set1: "00000000-0000-0000-0000-0000000000e1",
  set2: "00000000-0000-0000-0000-0000000000e2",
};

function urlFor(database: string) {
  const url = new URL(process.env.DATABASE_URL_MIGRATE!);
  url.pathname = `/${database}`;
  return url.href;
}

const insertChange = (userId: string, exerciseId = ids.squat) =>
  db.query("INSERT INTO workout_session_changes (session_id, user_id, exercise_id, swap_exercise_id) VALUES ($1, $2, $3, $4)", [ids.s1, userId, exerciseId, ids.other]);

beforeAll(async () => {
  admin = new Pool({ connectionString: urlFor("postgres"), max: 1 });
  await admin.query(`CREATE DATABASE "${scratch}"`);
  db = new Client({ connectionString: urlFor(scratch) });
  await db.connect();

  // A copy of the migrations folder whose journal stops at 0035.
  folder = mkdtempSync(path.join(tmpdir(), "migrations-0035-"));
  cpSync("drizzle", folder, { recursive: true });
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
  journal.entries = journal.entries.filter((e: { tag: string }) => e.tag < "0036");
  writeFileSync(path.join(folder, "meta", "_journal.json"), JSON.stringify(journal));
  await migrate(drizzle(db), { migrationsFolder: folder });

  await db.query(`
    INSERT INTO users (id, issuer, subject) VALUES ('${ids.u1}', 'i', 'one'), ('${ids.u2}', 'i', 'two');
    INSERT INTO exercises (id, name, muscle_group, equipment_type, user_id) VALUES
      ('${ids.curl}', 'Seated/lying hamstring curl', 'hamstrings', 'machine', NULL),
      ('${ids.squat}', 'Barbell squat / Leg press', 'quads', 'barbell', NULL),
      ('${ids.other}', 'Seated/lying hamstring curl', 'hamstrings', 'machine', '${ids.u1}');
    INSERT INTO workout_sessions (id, user_id, date) VALUES ('${ids.s1}', '${ids.u1}', '2026-11-10');
    INSERT INTO workout_sets (id, session_id, user_id, exercise_id, set_order, reps, load_type, load_value) VALUES
      ('${ids.set1}', '${ids.s1}', '${ids.u1}', '${ids.curl}', 1, 8, 'kg', 40),
      ('${ids.set2}', '${ids.s1}', '${ids.u1}', '${ids.squat}', 1, 5, 'kg', 80);
  `);

  // Run 0036 the way the migrator does: its statements, split at the breakpoints.
  const statements = readFileSync("drizzle/0036_gym_swaps.sql", "utf8").split("--> statement-breakpoint");
  for (const statement of statements) await db.query(statement);
});

afterAll(async () => {
  await db?.end();
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`);
    await admin.end();
  }
  if (folder) rmSync(folder, { recursive: true, force: true });
});

describe("migration 0036", () => {
  it("renames the two shared rows and keeps their ids", async () => {
    const { rows } = await db.query("SELECT id, name FROM exercises WHERE user_id IS NULL ORDER BY id");
    expect(rows).toEqual([
      { id: ids.curl, name: "Seated hamstring curl" },
      { id: ids.squat, name: "Barbell squat" },
    ]);
  });

  it("leaves a user's own exercise alone", async () => {
    const { rows } = await db.query("SELECT name FROM exercises WHERE id = $1", [ids.other]);
    expect(rows[0].name).toBe("Seated/lying hamstring curl");
  });

  it("keeps every set on its exercise id, now under the renamed name", async () => {
    const { rows } = await db.query("SELECT s.id, s.exercise_id, e.name FROM workout_sets s JOIN exercises e ON e.id = s.exercise_id ORDER BY s.id");
    expect(rows).toEqual([
      { id: ids.set1, exercise_id: ids.curl, name: "Seated hamstring curl" },
      { id: ids.set2, exercise_id: ids.squat, name: "Barbell squat" },
    ]);
  });

  it("creates workout_session_changes empty and accepts a change of the workout's own user", async () => {
    expect((await db.query("SELECT count(*)::int AS n FROM workout_session_changes")).rows[0].n).toBe(0);
    await insertChange(ids.u1);
  });

  it("refuses a row whose user differs from its workout's", async () => {
    await expect(insertChange(ids.u2, ids.curl)).rejects.toThrow(/workout_session_changes_session_owner_fk/);
  });

  it("refuses a second row for the same workout and exercise", async () => {
    await expect(insertChange(ids.u1)).rejects.toThrow(/workout_session_changes_session_id_exercise_id_pk/);
  });

  it("keeps a row and its Later mark when the substitute exercise is deleted, with the swap emptied", async () => {
    await db.query("UPDATE workout_session_changes SET moved_at = now() WHERE session_id = $1 AND exercise_id = $2", [ids.s1, ids.squat]);
    await db.query("DELETE FROM exercises WHERE id = $1", [ids.other]);
    const { rows } = await db.query("SELECT swap_exercise_id, moved_at IS NOT NULL AS moved FROM workout_session_changes WHERE session_id = $1 AND exercise_id = $2", [ids.s1, ids.squat]);
    expect(rows).toEqual([{ swap_exercise_id: null, moved: true }]);
  });

  it("deletes its rows with the workout", async () => {
    await db.query("DELETE FROM workout_sessions WHERE id = $1", [ids.s1]);
    expect((await db.query("SELECT count(*)::int AS n FROM workout_session_changes")).rows[0].n).toBe(0);
  });
});
