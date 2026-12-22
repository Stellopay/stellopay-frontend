import { expect, test } from "@playwright/test";

/**
 * Route smoke spec.
 *
 * Most app routes sit behind the session check in middleware.ts, so a spec
 * without a session cookie only ever sees the login redirect and runtime
 * failures on the real pages go unnoticed. This spec visits every sidebar
 * route from components/common/nav-link.tsx with the session cookie set,
 * plus the public routes below, and fails on any 5xx response, uncaught
 * page error, or Next.js error overlay.
 *
 * It makes no assertions about page content on purpose. Each route gets
 * its own test so a failure names the route that broke.
 */
const ROUTES = [
  // Sidebar routes from components/common/nav-link.tsx.
  "/dashboard",
  "/account-summary",
  "/transactions",
  "/recipients",
  "/notifications",
  "/approvals",
  "/requests",
  "/reports",
  "/help/support",
  "/settings/preferences",
  // Public routes.
  "/",
  "/auth/login",
  "/offline",
] as const;

test.describe("route smoke", () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await context.addCookies([
      {
        name: "stellopay:session",
        value: "e2e",
        url: baseURL ?? "http://127.0.0.1:3000",
      },
    ]);
  });

  for (const route of ROUTES) {
    test(`${route} loads without a 5xx, page error, or error overlay`, async ({
      page,
    }) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));

      const response = await page.goto(route);

      expect(response, `no response received for ${route}`).not.toBeNull();
      expect(
        response?.status(),
        `${route} returned ${response?.status()}`,
      ).toBeLessThan(500);
      await expect(page.locator("body")).toBeVisible();
      // Let hydration finish so client errors surface before asserting.
      await page.waitForLoadState("networkidle");
      // The nextjs-portal host is always mounted in dev. The error
      // overlay itself is the dialog rendered inside it.
      await expect(page.locator("[data-nextjs-dialog]")).toHaveCount(0);
      expect(pageErrors).toEqual([]);
    });
  }

  test("an unknown route returns 404, not 500", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const response = await page.goto("/route-smoke-unknown-route");

    expect(
      response,
      "no response received for the unknown route",
    ).not.toBeNull();
    expect(response?.status()).toBe(404);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("[data-nextjs-dialog]")).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
});
