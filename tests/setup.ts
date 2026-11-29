import { localTestDatabase, workerUrl } from "./local-db";

if (process.env.CI) {
  // The CI job brings its own database through its env (.github/workflows/ci.yml); there is no default to fall back on.
  if (!process.env.DATABASE_URL || !process.env.DATABASE_URL_MIGRATE) {
    throw new Error("In CI, DATABASE_URL and DATABASE_URL_MIGRATE must come from the job's env.");
  }
} else {
  const { appUrl, ownerUrl } = localTestDatabase();
  process.env.DATABASE_URL = appUrl;
  process.env.DATABASE_URL_MIGRATE = ownerUrl;
}

// A Vitest worker (VITEST_POOL_ID, 1..maxWorkers) uses its own copy of that database, `<name>_w<n>`, made by
// tests/worker-databases.ts. Playwright sets no pool id and keeps the base database (it imports this file too).
// This file runs once per test file and process.env persists within a worker, so the unsuffixed URLs are kept on the
// first run and every worker URL is derived from them.
process.env.TEST_BASE_DATABASE_URL ??= process.env.DATABASE_URL;
process.env.TEST_BASE_DATABASE_URL_MIGRATE ??= process.env.DATABASE_URL_MIGRATE;
const pool = process.env.VITEST_POOL_ID;
if (pool) {
  process.env.DATABASE_URL = workerUrl(process.env.TEST_BASE_DATABASE_URL!, pool);
  process.env.DATABASE_URL_MIGRATE = workerUrl(process.env.TEST_BASE_DATABASE_URL_MIGRATE!, pool);
}
