import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Builds a scratch database (never the test one, never the live one) at migration 0036 with two session rows, runs
// 0037 and checks that both rows keep working with no device. It needs the migration URL's role to create databases:
// the local and CI superuser.
const scratch = `migration_0037_${process.pid}`;
let admin: Pool;
// A Client, not a Pool, so DROP … WITH (FORCE) never kills a socket that is still closing (see migration-0035.test.ts).
let db: Client;
let folder: string;

const ids = {
  user: "00000000-0000-0000-0000-000000000001",
  s1: "00000000-0000-0000-0000-0000000000a1",
  s2: "00000000-0000-0000-0000-0000000000a2",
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

  // A copy of the migrations folder whose journal stops at 0036.
  folder = mkdtempSync(path.join(tmpdir(), "migrations-0036-"));
  cpSync("drizzle", folder, { recursive: true });
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
  journal.entries = journal.entries.filter((e: { tag: string }) => e.tag < "0037");
  writeFileSync(path.join(folder, "meta", "_journal.json"), JSON.stringify(journal));
  await migrate(drizzle(db), { migrationsFolder: folder });

  await db.query(`
    INSERT INTO users (id, issuer, subject) VALUES ('${ids.user}', 'i', 'one');
    INSERT INTO user_sessions (id, user_id, created_at, last_seen_at) VALUES
      ('${ids.s1}', '${ids.user}', now() - interval '30 days', now() - interval '2 days'),
      ('${ids.s2}', '${ids.user}', now() - interval '1 day', now());
  `);

  // Run 0037 the way the migrator does: its statements, split at the breakpoints.
  const statements = readFileSync("drizzle/0037_session_device.sql", "utf8").split("--> statement-breakpoint");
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

describe("migration 0037", () => {
  it("keeps every session row, with no device", async () => {
    const { rows } = await db.query("SELECT id, device FROM user_sessions ORDER BY id");
    expect(rows).toEqual([
      { id: ids.s1, device: null },
      { id: ids.s2, device: null },
    ]);
  });

  it("keeps the rows working: the session check still finds them", async () => {
    const { rows } = await db.query("SELECT 1 FROM user_sessions WHERE id = $1 AND user_id = $2", [ids.s1, ids.user]);
    expect(rows).toHaveLength(1);
  });

  it("stores a device name of up to 80 characters and refuses a longer one", async () => {
    await db.query("UPDATE user_sessions SET device = $1 WHERE id = $2", ["x".repeat(80), ids.s1]);
    await expect(db.query("UPDATE user_sessions SET device = $1 WHERE id = $2", ["x".repeat(81), ids.s2])).rejects.toThrow();
  });
});
