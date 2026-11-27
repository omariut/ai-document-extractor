import { configDefaults, defineConfig } from "vitest/config";

// Unit tests only: no Docker. Integration suites (*.int.test.ts) run via
// vitest.integration.config.ts (`pnpm test:integration`).
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "**/*.int.test.ts"],
  },
});
