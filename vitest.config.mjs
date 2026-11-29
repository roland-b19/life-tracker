import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Four files at once; each worker has its own database (tests/worker-databases.ts).
    maxWorkers: 4,
    testTimeout: 20000,
    globalSetup: ["./tests/worker-databases.ts"],
    setupFiles: ["./tests/setup.ts"],
    // Other worktrees live under .claude/worktrees; their copies of the tests are not ours. tests/e2e is Playwright's (npm run e2e).
    exclude: [...configDefaults.exclude, ".claude/worktrees/**", "tests/e2e/**"],
  },
  resolve: {
    alias: { "@": path.resolve(".", "src") },
  },
});
