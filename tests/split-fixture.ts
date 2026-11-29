import { createRequire } from "node:module";
import { join } from "node:path";
import type { Client, Pool } from "pg";

/**
 * The Upper / Lower routine as a fixture (`scripts/upper-lower-split.cjs`), typed for the unit and browser specs: the one
 * way to give a test user the owner's routine. Loaded from the repo root, so it works in Vitest (ESM) and Playwright (CJS).
 */
export const seedUpperLowerSplit: (client: Pool | Client, userId: string) => Promise<"seeded" | "kept" | "no-catalog"> =
  createRequire(join(process.cwd(), "package.json"))("./scripts/upper-lower-split.cjs").seedUpperLowerSplit;
