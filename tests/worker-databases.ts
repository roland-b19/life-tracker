import type { TestProject } from "vitest/node";
import { assertLocalDatabase, localTestDatabase, prepareDatabase, workerUrl } from "./local-db";

// Vitest global setup. Each worker (VITEST_POOL_ID 1..maxWorkers) gets a database of its own, `<base name>_w<n>`
// (tests/setup.ts points the worker at it), so test files that empty the database never touch each other's data.
// Playwright does not use this file: it keeps the base database and prepares it with tests/global-setup.ts.
export default async function setup(project: TestProject) {
  let appUrl: string;
  let ownerUrl: string;
  if (process.env.CI) {
    // The CI job brings its own database through its env (.github/workflows/ci.yml); the workers' databases are made next to it.
    if (!process.env.DATABASE_URL || !process.env.DATABASE_URL_MIGRATE) {
      throw new Error("In CI, DATABASE_URL and DATABASE_URL_MIGRATE must come from the job's env.");
    }
    appUrl = process.env.DATABASE_URL;
    ownerUrl = process.env.DATABASE_URL_MIGRATE;
  } else {
    ({ appUrl, ownerUrl } = localTestDatabase());
  }
  // The tests empty tables; CI=1 with a remote DATABASE_URL must not reach a real database.
  assertLocalDatabase(appUrl);
  assertLocalDatabase(ownerUrl);

  const workers = Array.from({ length: project.config.maxWorkers }, (_, i) => i + 1);
  await Promise.all(workers.map((n) => prepareDatabase(workerUrl(ownerUrl, n), process.env.CI ? undefined : "life_tracker_owner")));
}
