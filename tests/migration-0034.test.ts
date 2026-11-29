import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Builds a scratch database (never the test one, never the live one) at migration 0033, fills it with matching rows,
// runs 0034 and checks that the database itself refuses a child row whose user is not its parent's user.
// It needs the migration URL's role to create databases: the local and CI superuser.
const scratch = `migration_0034_${process.pid}`;
let admin: Pool;
// A Client, not a Pool: Pool.end() resolves before its sockets close, so the DROP … WITH (FORCE) below could kill a
// connection that was still open and pg would throw 57P01 as an uncaught error. Client.end() waits for the close.
let db: Client;
let folder: string;

const ids = {
  u1: "00000000-0000-0000-0000-000000000001",
  u2: "00000000-0000-0000-0000-000000000002",
  ex: "00000000-0000-0000-0000-0000000000e1",
  todo: "00000000-0000-0000-0000-0000000000b1",
  session: "00000000-0000-0000-0000-0000000000a1",
  split: "00000000-0000-0000-0000-0000000000c1",
};

function urlFor(database: string) {
  const url = new URL(process.env.DATABASE_URL_MIGRATE!);
  url.pathname = `/${database}`;
  return url.href;
}

const insertCompletion = (user: string, day: string) =>
  db.query("INSERT INTO todo_completions (todo_id, user_id, day, completed_at) VALUES ($1, $2, $3, now())", [ids.todo, user, day]);
const insertSet = (user: string) =>
  db.query(
    "INSERT INTO workout_sets (session_id, user_id, exercise_id, set_order, reps, load_type, load_value) VALUES ($1, $2, $3, 2, 8, 'kg', 40)",
    [ids.session, user, ids.ex],
  );
const insertDay = (user: string, dayOfWeek: number) =>
  db.query("INSERT INTO workout_split_days (split_id, user_id, day_of_week, name) VALUES ($1, $2, $3, 'Day')", [ids.split, user, dayOfWeek]);

beforeAll(async () => {
  admin = new Pool({ connectionString: urlFor("postgres"), max: 1 });
  await admin.query(`CREATE DATABASE "${scratch}"`);
  db = new Client({ connectionString: urlFor(scratch) });
  await db.connect();

  // A copy of the migrations folder whose journal stops at 0033.
  folder = mkdtempSync(path.join(tmpdir(), "migrations-0033-"));
  cpSync("drizzle", folder, { recursive: true });
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
  journal.entries = journal.entries.filter((e: { tag: string }) => e.tag < "0034");
  writeFileSync(path.join(folder, "meta", "_journal.json"), JSON.stringify(journal));
  await migrate(drizzle(db), { migrationsFolder: folder });

  await db.query(`
    INSERT INTO users (id, issuer, subject) VALUES ('${ids.u1}', 'i', 'one'), ('${ids.u2}', 'i', 'two');
    INSERT INTO exercises (id, name, muscle_group, equipment_type) VALUES ('${ids.ex}', 'Press', 'chest', 'machine');
    INSERT INTO todos (id, user_id, title, due_date) VALUES ('${ids.todo}', '${ids.u1}', 'task', '2026-11-10');
    INSERT INTO todo_completions (todo_id, user_id, day, completed_at) VALUES ('${ids.todo}', '${ids.u1}', '2026-11-10', now());
    INSERT INTO workout_sessions (id, user_id, date) VALUES ('${ids.session}', '${ids.u1}', '2026-11-10');
    INSERT INTO workout_sets (session_id, user_id, exercise_id, set_order, reps, load_type, load_value)
      VALUES ('${ids.session}', '${ids.u1}', '${ids.ex}', 1, 8, 'kg', 40);
    INSERT INTO workout_splits (id, user_id, name) VALUES ('${ids.split}', '${ids.u1}', 'Split');
    INSERT INTO workout_split_days (split_id, user_id, day_of_week, name) VALUES ('${ids.split}', '${ids.u1}', 1, 'Upper');
  `);

  // Run 0034 the way the migrator does: its statements, split at the breakpoints.
  const statements = readFileSync("drizzle/0034_composite_owner_keys.sql", "utf8").split("--> statement-breakpoint");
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

describe("migration 0034", () => {
  it("keeps the rows whose user matches their parent's", async () => {
    for (const table of ["todo_completions", "workout_sets", "workout_split_days"]) {
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0].n).toBe(1);
    }
  });

  it("accepts a child row of the parent's own user", async () => {
    await insertCompletion(ids.u1, "2026-11-11");
    await insertSet(ids.u1);
    await insertDay(ids.u1, 2);
  });

  it("refuses a completion, a set and a split day whose user is not the parent's", async () => {
    await expect(insertCompletion(ids.u2, "2026-11-12")).rejects.toThrow(/todo_completions_todo_owner_fk/);
    await expect(insertSet(ids.u2)).rejects.toThrow(/workout_sets_session_owner_fk/);
    await expect(insertDay(ids.u2, 3)).rejects.toThrow(/workout_split_days_split_owner_fk/);
  });

  it("refuses a child row moved to another user", async () => {
    await expect(db.query("UPDATE todo_completions SET user_id = $1", [ids.u2])).rejects.toThrow(/todo_completions_todo_owner_fk/);
    await expect(db.query("UPDATE workout_sets SET user_id = $1", [ids.u2])).rejects.toThrow(/workout_sets_session_owner_fk/);
    await expect(db.query("UPDATE workout_split_days SET user_id = $1", [ids.u2])).rejects.toThrow(/workout_split_days_split_owner_fk/);
  });

  it("drops the old single-column parent keys, keeping the users keys", async () => {
    const { rows } = await db.query(`
      SELECT conname FROM pg_constraint
      WHERE contype = 'f' AND conrelid IN ('todo_completions'::regclass, 'workout_sets'::regclass, 'workout_split_days'::regclass)
      ORDER BY conname`);
    expect(rows.map((r) => r.conname)).toEqual([
      "todo_completions_todo_owner_fk",
      "todo_completions_user_id_users_id_fk",
      "workout_sets_exercise_id_exercises_id_fk",
      "workout_sets_session_owner_fk",
      "workout_sets_user_id_users_id_fk",
      "workout_split_days_split_owner_fk",
      "workout_split_days_user_id_users_id_fk",
    ]);
  });

  it("still cascades from the parent to its children", async () => {
    await db.query("DELETE FROM todos WHERE id = $1", [ids.todo]);
    await db.query("DELETE FROM workout_sessions WHERE id = $1", [ids.session]);
    await db.query("DELETE FROM workout_splits WHERE id = $1", [ids.split]);
    for (const table of ["todo_completions", "workout_sets", "workout_split_days"]) {
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0].n).toBe(0);
    }
  });
});
