import { defineConfig } from "vitest/config";

// Testcontainers Postgres (migrated + seeded) and Redis, started once per run
// (src/test/global-setup.ts). Files share them, so they run one at a time.
export default defineConfig({
  test: {
    include: ["src/**/*.int.test.ts"],
    globalSetup: ["src/test/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
