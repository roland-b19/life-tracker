import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addTodoSchema } from "@/lib/validations/todos";

describe("seed-dev", () => {
  // The script runs on load (against a local database only), so its source is read instead of imported.
  it("writes only recurrence patterns the app accepts, so Undo of a deleted seeded habit works", () => {
    const patterns = [...readFileSync("scripts/seed-dev.cjs", "utf8").matchAll(/pattern: "([^"]+)"/g)].map((m) => m[1]);
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) expect(addTodoSchema.shape.recurrencePattern.safeParse(pattern).success, pattern).toBe(true);
  });
});
