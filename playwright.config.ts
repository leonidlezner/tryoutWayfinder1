import { defineConfig } from "@playwright/test";

// UI tests: a real browser against the real app, started in-process by each spec file.
// The API tests (vitest, tests/*.test.ts) cover the same behaviour through the HTTP seam.
export default defineConfig({
  testDir: "tests/ui",
  testMatch: "**/*.spec.ts",
  workers: 1,
  fullyParallel: false,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [["list"]],
  outputDir: "test-results",
  use: { headless: true, trace: "retain-on-failure", screenshot: "only-on-failure" },
});
