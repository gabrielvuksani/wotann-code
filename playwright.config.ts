import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "tests/e2e/desktop",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: process.env["CI"] ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://127.0.0.1:1420",
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop-renderer-chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: "npm run desktop:e2e:serve",
    url: "http://127.0.0.1:1420",
    reuseExistingServer: !process.env["CI"],
    timeout: 120_000,
  },
});
