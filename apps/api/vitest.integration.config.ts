import { defineConfig } from "vitest/config";

// Testcontainers Postgres, migrated and seeded once per run (src/test/global-setup.ts).
// Files share that database, so they run one at a time.
export default defineConfig({
  test: {
    include: ["src/**/*.int.test.ts"],
    globalSetup: ["src/test/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 120_000,
  },
});
