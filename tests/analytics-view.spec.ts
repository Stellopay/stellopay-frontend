import { test, expect } from "../e2e/fixtures/test";

test.describe("Analytics View Page", () => {
  test("renders analytics chart without errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.goto("/analytics-view");

    // Heading rendered by the AnalyticsViews card.
    await expect(
      page.getByRole("heading", { name: /analytics views/i }),
    ).toBeVisible();

    // The date-range presets come from ClientAnalyticsView.
    await expect(
      page.getByRole("button", { name: "Select 30d date range" }),
    ).toBeVisible();

    // The chart itself is loaded via next/dynamic; wait for the recharts
    // responsive container to mount instead of asserting a stale aria-label.
    await expect(
      page.locator(".recharts-responsive-container").first(),
    ).toBeVisible({ timeout: 30_000 });

    await page.waitForLoadState("networkidle");
    expect(errors).toEqual([]);
  });
});
