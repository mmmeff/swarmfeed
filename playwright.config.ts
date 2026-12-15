import { defineConfig } from "@playwright/test";

export default defineConfig({
  fullyParallel: false,
  reporter: "list",
  retries: 0,
  testDir: "./verify",
  testMatch: "**/*.e2e.test.ts",
  timeout: 60_000,
  use: {
    headless: true,
    viewport: { height: 900, width: 1440 },
  },
  workers: 1,
});
