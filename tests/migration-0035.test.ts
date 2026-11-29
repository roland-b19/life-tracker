import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Builds a scratch database (never the test one, never the live one) at migration 0034, fills it with todos,
// runs 0035 and checks that every row is kept and that the database itself refuses a day with done > total.
// It needs the migration URL's role to create databases: the local and CI superuser.
const scratch = `migration_0035_${process.pid}`;
let admin: Pool;
// A Client, not a Pool: Pool.end() resolves before its sockets close, so the DROP … WITH (FORCE) below could kill a
// connection that was still open and pg would throw 57P01 as an uncaught error. Client.end() waits for the close.
let db: Client;
let folder: string;

const ids = {
  u1: "00000000-0000-0000-0000-000000000001",
  todo1: "00000000-0000-0000-0000-0000000000b1",
  todo2: "00000000-0000-0000-0000-0000000000b2",
};

function urlFor(database: string) {
  const url = new URL(process.env.DATABASE_URL_MIGRATE!);
  url.pathname = `/${database}`;
  return url.href;
}

const insertStats = (done: number, total: number, day = "2026-11-10") =>
  db.query("INSERT INTO todo_day_stats (user_id, space, day, done, total) VALUES ($1, 'personal', $2, $3, $4)", [ids.u1, day, done, total]);

beforeAll(async () => {
  admin = new Pool({ connectionString: urlFor("postgres"), max: 1 });
  await admin.query(`CREATE DATABASE "${scratch}"`);
  db = new Client({ connectionString: urlFor(scratch) });
  await db.connect();

  // A copy of the migrations folder whose journal stops at 0034.
  folder = mkdtempSync(path.join(tmpdir(), "migrations-0034-"));
  cpSync("drizzle", folder, { recursive: true });
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
  journal.entries = journal.entries.filter((e: { tag: string }) => e.tag < "0035");
  writeFileSync(path.join(folder, "meta", "_journal.json"), JSON.stringify(journal));
  await migrate(drizzle(db), { migrationsFolder: folder });

  await db.query(`
    INSERT INTO users (id, issuer, subject) VALUES ('${ids.u1}', 'i', 'one');
    INSERT INTO todos (id, user_id, title, due_date, is_recurring, recurrence_pattern) VALUES
      ('${ids.todo1}', '${ids.u1}', 'daily', '2026-11-10', true, 'daily'),
      ('${ids.todo2}', '${ids.u1}', 'one-off', '2026-11-11', false, 'none');
  `);

  // Run 0035 the way the migrator does: its statements, split at the breakpoints.
  const statements = readFileSync("drizzle/0035_tasks_history.sql", "utf8").split("--> statement-breakpoint");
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

describe("migration 0035", () => {
  it("keeps every todo and leaves deleted_on empty", async () => {
    const { rows } = await db.query("SELECT id, deleted_on FROM todos ORDER BY id");
    expect(rows).toEqual([
      { id: ids.todo1, deleted_on: null },
      { id: ids.todo2, deleted_on: null },
    ]);
  });

  it("creates todo_day_stats empty and accepts a valid day", async () => {
    expect((await db.query("SELECT count(*)::int AS n FROM todo_day_stats")).rows[0].n).toBe(0);
    await insertStats(2, 3);
    await insertStats(0, 0, "2026-11-11");
    await insertStats(3, 3, "2026-11-12");
  });

  it("refuses done > total and a negative done", async () => {
    await expect(insertStats(4, 3, "2026-11-13")).rejects.toThrow(/todo_day_stats_done_total/);
    await expect(insertStats(-1, 3, "2026-11-14")).rejects.toThrow(/todo_day_stats_done_total/);
  });

  it("refuses a second row for the same user, space and day", async () => {
    await expect(insertStats(1, 1)).rejects.toThrow(/todo_day_stats_user_id_space_day_pk/);
  });

  it("deletes a user's rows with the user", async () => {
    await db.query("DELETE FROM users WHERE id = $1", [ids.u1]);
    expect((await db.query("SELECT count(*)::int AS n FROM todo_day_stats")).rows[0].n).toBe(0);
  });
});
