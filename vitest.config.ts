import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // server.ts is the stdio entry point; it runs in child processes in the
      // E2E/setup tests, which in-process coverage cannot see.
      exclude: ["src/server.ts"],
      reporter: ["text", "json-summary"],
      // CI fails if coverage drops below these (actual: ~96% lines, ~89% branches).
      thresholds: { lines: 95, statements: 95, functions: 95, branches: 85 },
    },
  },
});
