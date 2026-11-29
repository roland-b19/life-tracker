import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Builds a scratch database (never the test one, never the live one) at migration 0032, fills it with old-style rows,
// runs 0033 and checks each backfill. It needs the migration URL's role to create databases: the local and CI superuser.
const scratch = `migration_0033_${process.pid}`;
let admin: Pool;
// A Client, not a Pool: Pool.end() resolves before its sockets close, so the DROP … WITH (FORCE) below could kill a
// connection that was still open and pg would throw 57P01 as an uncaught error. Client.end() waits for the close.
let db: Client;
let folder: string;

const ids = {
  u1: "00000000-0000-0000-0000-000000000001",
  u2: "00000000-0000-0000-0000-000000000002",
  ex: "00000000-0000-0000-0000-0000000000e1",
  session: "00000000-0000-0000-0000-0000000000a1",
  doneTodo: "00000000-0000-0000-0000-0000000000b1",
  nightTodo: "00000000-0000-0000-0000-0000000000b2",
  openTodo: "00000000-0000-0000-0000-0000000000b3",
  carriedTodo: "00000000-0000-0000-0000-0000000000b4",
};

function urlFor(database: string) {
  const url = new URL(process.env.DATABASE_URL_MIGRATE!);
  url.pathname = `/${database}`;
  return url.href;
}

beforeAll(async () => {
  admin = new Pool({ connectionString: urlFor("postgres"), max: 1 });
  await admin.query(`CREATE DATABASE "${scratch}"`);
  db = new Client({ connectionString: urlFor(scratch) });
  await db.connect();

  // A copy of the migrations folder whose journal stops at 0032.
  folder = mkdtempSync(path.join(tmpdir(), "migrations-0032-"));
  cpSync("drizzle", folder, { recursive: true });
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
  journal.entries = journal.entries.filter((e: { tag: string }) => e.tag < "0033");
  writeFileSync(path.join(folder, "meta", "_journal.json"), JSON.stringify(journal));
  await migrate(drizzle(db), { migrationsFolder: folder });

  await db.query(`
    INSERT INTO users (id, issuer, subject) VALUES ('${ids.u1}', 'i', 'one'), ('${ids.u2}', 'i', 'two');
    INSERT INTO exercises (id, name, muscle_group, equipment_type) VALUES ('${ids.ex}', 'Press', 'chest', 'machine');
    INSERT INTO todos (id, user_id, title, due_date, is_completed, completed_at, is_carried_over) VALUES
      ('${ids.doneTodo}', '${ids.u1}', 'done', '2026-11-10', true, '2026-11-10T09:00:00Z', false),
      ('${ids.nightTodo}', '${ids.u2}', 'late', '2026-11-10', true, '2026-11-10T22:30:00Z', false),
      ('${ids.openTodo}', '${ids.u1}', 'open', '2026-11-11', false, NULL, false),
      ('${ids.carriedTodo}', '${ids.u1}', 'carried', '2026-11-12', false, NULL, true);
    INSERT INTO shopping_items (user_id, name, is_bought, cleared_at) VALUES
      ('${ids.u1}', 'bought-cleared', true, now()),
      ('${ids.u1}', 'unbought-cleared', false, now()),
      ('${ids.u1}', 'bought-listed', true, NULL),
      ('${ids.u2}', 'open', false, NULL);
    INSERT INTO workout_sessions (id, user_id, date) VALUES ('${ids.session}', '${ids.u1}', '2026-11-10');
    INSERT INTO exercise_plate_weights (user_id, exercise_id, kg) VALUES ('${ids.u1}', '${ids.ex}', 12.5);
    INSERT INTO workout_sets (session_id, user_id, exercise_id, set_order, reps, load_type, load_value) VALUES
      ('${ids.session}', '${ids.u1}', '${ids.ex}', 1, 8, 'plates', 3),
      ('${ids.session}', '${ids.u1}', '${ids.ex}', 2, 8, 'kg', 40);
    INSERT INTO workout_sessions (user_id, date) VALUES ('${ids.u2}', '2026-11-10');
    INSERT INTO workout_sets (session_id, user_id, exercise_id, set_order, reps, load_type, load_value)
      SELECT id, user_id, '${ids.ex}', 1, 8, 'plates', 2 FROM workout_sessions WHERE user_id = '${ids.u2}';
    INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key, created_at) VALUES
      ('${ids.u1}', 'https://push.example/shared', 'k', 'a', '2026-11-01T00:00:00Z'),
      ('${ids.u2}', 'https://push.example/shared', 'k', 'a', '2026-11-02T00:00:00Z'),
      ('${ids.u1}', 'https://push.example/own', 'k', 'a', '2026-11-01T00:00:00Z');
  `);

  // Run 0033 the way the migrator does: its statements, split at the breakpoints.
  const statements = readFileSync("drizzle/0033_keep_history.sql", "utf8").split("--> statement-breakpoint");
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

describe("migration 0033", () => {
  it("makes one completion per ticked task, its day in Europe/Bucharest", async () => {
    const { rows } = await db.query("SELECT todo_id, to_char(day, 'YYYY-MM-DD') AS day FROM todo_completions ORDER BY day");
    expect(rows).toEqual([
      { todo_id: ids.doneTodo, day: "2026-11-10" },
      { todo_id: ids.nightTodo, day: "2026-11-11" },
    ]);
  });

  it("leaves the todos as they were, with no original due date", async () => {
    const { rows } = await db.query("SELECT title, is_completed, is_carried_over, original_due_date FROM todos ORDER BY title");
    expect(rows.map((r) => r.original_due_date)).toEqual([null, null, null, null]);
    expect(rows.find((r) => r.title === "carried")).toMatchObject({ is_carried_over: true, is_completed: false });
    expect(rows.find((r) => r.title === "done")).toMatchObject({ is_completed: true });
  });

  it("marks only the bought, cleared shopping rows as history", async () => {
    const { rows } = await db.query("SELECT name, is_history FROM shopping_items ORDER BY name");
    expect(rows).toEqual([
      { name: "bought-cleared", is_history: true },
      { name: "bought-listed", is_history: false },
      { name: "open", is_history: false },
      { name: "unbought-cleared", is_history: false },
    ]);
  });

  it("copies the plate weight to the plate sets of the same user and exercise only", async () => {
    const { rows } = await db.query("SELECT user_id, load_type, plate_kg FROM workout_sets ORDER BY user_id, set_order");
    expect(rows).toEqual([
      { user_id: ids.u1, load_type: "plates", plate_kg: "12.50" },
      { user_id: ids.u1, load_type: "kg", plate_kg: null },
      { user_id: ids.u2, load_type: "plates", plate_kg: null },
    ]);
  });

  it("keeps the newest push subscription of a shared endpoint and rejects a new duplicate", async () => {
    const { rows } = await db.query("SELECT user_id, endpoint FROM push_subscriptions ORDER BY endpoint");
    expect(rows).toEqual([
      { user_id: ids.u1, endpoint: "https://push.example/own" },
      { user_id: ids.u2, endpoint: "https://push.example/shared" },
    ]);
    await expect(
      db.query("INSERT INTO push_subscriptions (user_id, endpoint, p256dh_key, auth_key) VALUES ($1, 'https://push.example/own', 'k', 'a')", [ids.u2]),
    ).rejects.toThrow(/push_subscriptions_endpoint_uniq/);
  });

  it("grants the app role its rights on the new table", async () => {
    const { rows } = await db.query(
      "SELECT privilege_type FROM information_schema.role_table_grants WHERE table_name = 'todo_completions' AND grantee = 'life_tracker_app' ORDER BY 1",
    );
    expect(rows.map((r) => r.privilege_type)).toEqual(["DELETE", "INSERT", "SELECT"]);
  });
});
