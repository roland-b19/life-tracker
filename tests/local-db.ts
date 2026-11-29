import { readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

// The local test database of this checkout. The main folder uses `life_tracker_test` from .env.example; a worktree
// (.claude/worktrees/<name>) gets its own `life_tracker_test_<name>`, so parallel sessions never truncate each other's data.
// .env.example is the only place the local Docker credentials are written down (D-006): read it, repeat no password in code.
export function localTestDatabase() {
  const local = parseEnv(readFileSync(".env.example", "utf8"));
  const baseUrl = local.DATABASE_URL_TEST;
  if (!baseUrl || !local.POSTGRES_PASSWORD) throw new Error(".env.example must define DATABASE_URL_TEST and POSTGRES_PASSWORD.");

  const cwd = process.cwd().split(path.sep);
  const at = cwd.lastIndexOf("worktrees");
  const worktree = at > 0 && cwd[at - 1] === ".claude" ? cwd[at + 1] : undefined;
  // Postgres names are at most 63 bytes; the base name `life_tracker_test` takes 17, the underscore one, and a Vitest worker's `_wN`
  // suffix 3 (17 + 1 + 40 + 3 = 61).
  const slug = worktree?.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

  const appUrl = new URL(baseUrl);
  const name = slug ? `${appUrl.pathname.slice(1)}_${slug}` : appUrl.pathname.slice(1);
  appUrl.pathname = `/${name}`;
  // The migrations run as the local superuser, on the same database.
  const ownerUrl = new URL(appUrl);
  ownerUrl.username = "postgres";
  ownerUrl.password = local.POSTGRES_PASSWORD;
  return { name, appUrl: appUrl.href, ownerUrl: ownerUrl.href };
}

// Every URL the tests connect to must be on this machine: the tests empty tables and the e2e specs clean up as the owner.
export function assertLocalDatabase(url: string) {
  const parsed = new URL(url);
  // pg lets a `host` or `hostaddr` query parameter override the URL's host, so those are refused too.
  const overridesHost = [...parsed.searchParams.keys()].some((key) => ["host", "hostaddr"].includes(key.toLowerCase()));
  if (overridesHost || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) {
    throw new Error("The tests only run against a local database.");
  }
}

// The database one Vitest worker uses: the base URL with `_w<worker>` added to the database name (tests/worker-databases.ts).
// Always adds the suffix, so pass the unsuffixed base URL (tests/setup.ts keeps it in TEST_BASE_DATABASE_URL).
export function workerUrl(url: string, worker: string | number) {
  const result = new URL(url);
  result.pathname += `_w${worker}`;
  return result.href;
}

// Creates the database named by ownerUrl when it is missing (the Docker init script only makes the main one) and brings
// it up to date; a no-op when it is current. ownerUrl must be a user that may create databases and run migrations.
// Both names are quoted into SQL, so only [a-z0-9_] is accepted.
export async function prepareDatabase(ownerUrl: string, owner?: string) {
  const name = new URL(ownerUrl).pathname.slice(1);
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Refusing database name "${name}": only [a-z0-9_] is allowed.`);
  if (owner !== undefined && !/^[a-z0-9_]+$/.test(owner)) throw new Error(`Refusing owner "${owner}": only [a-z0-9_] is allowed.`);

  const maintenanceUrl = new URL(ownerUrl);
  maintenanceUrl.pathname = "/postgres";
  const admin = new Pool({ connectionString: maintenanceUrl.href, max: 1 });
  try {
    const found = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (found.rowCount === 0) {
      try {
        await admin.query(`CREATE DATABASE "${name}"${owner ? ` OWNER ${owner}` : ""}`);
      } catch (error) {
        // Two sessions preparing the same database at once: the loser finds it already there.
        if ((error as { code?: string }).code !== "42P04") throw error;
      }
    }
  } finally {
    await admin.end();
  }

  const db = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    // Same grants as docker/postgres/init.sh gives the main test database; all of them are idempotent.
    await db.query(`GRANT CONNECT ON DATABASE "${name}" TO life_tracker_app`);
    await db.query("GRANT USAGE ON SCHEMA public TO life_tracker_app");
    await db.query("REVOKE CREATE ON SCHEMA public FROM life_tracker_app");
    await migrate(drizzle(db), { migrationsFolder: "drizzle" });
  } finally {
    await db.end();
  }
}

// The local test database of this checkout; local Docker only: it runs as the local superuser.
export async function prepareLocalTestDatabase() {
  await prepareDatabase(localTestDatabase().ownerUrl, "life_tracker_owner");
}
