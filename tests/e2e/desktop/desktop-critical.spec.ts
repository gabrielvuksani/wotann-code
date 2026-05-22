import { expect, test } from "@playwright/test";

test("desktop first launch presents the onboarding splash", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "What would you like to build?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Get Started →" })).toBeVisible();
});

test.describe("desktop critical flows after onboarding", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("wotann-onboarded", "true");
    });
  });

  test("desktop chat send surfaces a real disconnected-engine response", async ({ page }) => {
    await page.goto("/");

    const composer = page.getByLabel("Message composer");
    await composer.fill("E2E desktop disconnected engine check");
    await composer.press("Enter");

    await expect(
      page.getByLabel("Chat messages").getByText("E2E desktop disconnected engine check"),
    ).toBeVisible();
    await expect(page.getByText(/WOTANN Engine is not running/)).toBeVisible();
  });

  test("settings edits persist across desktop renderer reloads", async ({ page }) => {
    await page.goto("/");

    await page.getByRole("main", { name: "Main content" }).getByLabel("Settings").click();
    const budget = page.getByLabel("Monthly budget limit in dollars");
    await budget.fill("77");

    await page.reload();
    await page.getByRole("main", { name: "Main content" }).getByLabel("Settings").click();
    await expect(page.getByLabel("Monthly budget limit in dollars")).toHaveValue("77");
  });

  test("episodes surface is reachable and exposes recall controls", async ({ page }) => {
    await page.goto("/");

    await page.getByLabel("Command palette (Cmd+K)").click();
    await page.getByLabel("Search commands").fill("episodes");
    await page.keyboard.press("Enter");

    await expect(page.getByText("Episodic Memory")).toBeVisible();
    await expect(page.getByLabel("Recall episodes by keyword")).toBeVisible();
    await page.getByLabel("Recall episodes by keyword").fill("auth");
    await page.getByRole("button", { name: "Recall" }).click();
    await expect(page.getByText(/No episodes recorded yet|Recall results|Episodes RPC unavailable/)).toBeVisible();
  });

  test("provider picker reflects unavailable providers honestly", async ({ page }) => {
    await page.goto("/");

    await page.getByRole("button", { name: "Current model: No model. Click to switch." }).click();
    const picker = page.getByRole("listbox", { name: "Select a model" });
    await expect(picker).toBeVisible();
    await expect(picker.getByText('No models match ""')).toBeVisible();
  });
});
