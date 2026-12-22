// End-to-end coverage for the cookie-consent banner.
//
// Flows under test:
//   1. Accepting the banner dismisses it and the choice survives a reload.
//   2. Declining behaves the same way for the opposite choice.
//   3. A fresh browser context (no stored choice) shows the banner again.
//   4. The banner stays visible on Escape (there is no dismiss-only control)
//      and writes no preference.
//   5. The banner is accessible via keyboard navigation.
//   6. The banner renders correctly across mobile breakpoints.
//   7. The banner renders correctly in dark mode.
//   8. The banner passes an axe-core accessibility scan.

import { expect, test } from "../e2e/fixtures/test";
import { expectNoSeriousA11yViolations } from "./axe-helper";

const CONSENT_STORAGE_KEY = "stellopay.cookie-consent";

/** Breakpoints matching the Tailwind sm/md/lg/xl defaults plus mobile. */
const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  sm: { width: 640, height: 900 },
  md: { width: 768, height: 1024 },
  lg: { width: 1024, height: 768 },
  xl: { width: 1280, height: 800 },
};

// ---------------------------------------------------------------------------
// Persistence — accept / decline
// ---------------------------------------------------------------------------

test.describe("Cookie consent banner", () => {
  test("accepting the banner dismisses it and the choice survives a reload", async ({
    page,
  }) => {
    await page.goto("/");

    const banner = page.getByTestId("cookie-consent-banner");
    await expect(banner).toBeVisible();

    await banner.getByRole("button", { name: "Accept cookies" }).click();

    await expect(banner).not.toBeVisible();

    // Choice must persist across a full page reload.
    await page.reload();
    await expect(banner).not.toBeVisible();

    // Pass the key as an argument so the function runs in the page context
    // without relying on the outer JS closure, which is not serialised into
    // the browser execution context.
    const stored = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      CONSENT_STORAGE_KEY,
    );
    expect(stored).toBe("accepted");
  });

  test("declining the banner dismisses it and the choice survives a reload", async ({
    page,
  }) => {
    await page.goto("/");

    const banner = page.getByTestId("cookie-consent-banner");
    await expect(banner).toBeVisible();

    await banner.getByRole("button", { name: "Decline cookies" }).click();

    await expect(banner).not.toBeVisible();

    // Choice must persist across a full page reload.
    await page.reload();
    await expect(banner).not.toBeVisible();

    const stored = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      CONSENT_STORAGE_KEY,
    );
    expect(stored).toBe("declined");
  });

  test("a fresh browser context shows the banner again", async ({ page }) => {
    // Each Playwright test runs in a fresh BrowserContext, so localStorage
    // starts empty by default and the consent key is absent.
    await page.goto("/");

    const banner = page.getByTestId("cookie-consent-banner");
    await expect(banner).toBeVisible();
  });

  test("banner has no dismiss-only control: Escape leaves it visible and stores no choice", async ({
    page,
  }) => {
    await page.goto("/");

    const banner = page.getByTestId("cookie-consent-banner");
    await expect(banner).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(banner).toBeVisible();

    await page.reload();
    await expect(banner).toBeVisible();

    const stored = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      CONSENT_STORAGE_KEY,
    );
    expect(stored).toBeNull();
  });

  test("banner exposes exactly the accept and decline actions", async ({
    page,
  }) => {
    await page.goto("/");

    const banner = page.getByTestId("cookie-consent-banner");
    await expect(banner).toBeVisible();

    const buttons = banner.getByRole("button");
    await expect(buttons).toHaveCount(2);
    await expect(
      banner.getByRole("button", { name: "Accept cookies" }),
    ).toBeVisible();
    await expect(
      banner.getByRole("button", { name: "Decline cookies" }),
    ).toBeVisible();
  });

  // -------------------------------------------------------------------------
  // Keyboard navigation
  // -------------------------------------------------------------------------

  test("banner buttons are reachable and operable via keyboard", async ({
    page,
  }) => {
    await page.goto("/");

    const banner = page.getByTestId("cookie-consent-banner");
    await expect(banner).toBeVisible();

    // Focus the Reject button and activate with Enter.
    const declineBtn = banner.getByRole("button", {
      name: "Decline cookies",
    });
    await declineBtn.focus();
    await expect(declineBtn).toBeFocused();
    await declineBtn.press("Enter");

    await expect(banner).not.toBeVisible();

    const stored = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      CONSENT_STORAGE_KEY,
    );
    expect(stored).toBe("declined");
  });

  test("accept button is operable via keyboard (Space)", async ({ page }) => {
    await page.goto("/");

    const banner = page.getByTestId("cookie-consent-banner");
    await expect(banner).toBeVisible();

    const acceptBtn = banner.getByRole("button", { name: "Accept cookies" });
    await acceptBtn.focus();
    await expect(acceptBtn).toBeFocused();
    // HTML buttons respond to both Enter and Space.
    await acceptBtn.press("Space");

    await expect(banner).not.toBeVisible();

    const stored = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      CONSENT_STORAGE_KEY,
    );
    expect(stored).toBe("accepted");
  });

  // -------------------------------------------------------------------------
  // Responsive layout
  // -------------------------------------------------------------------------

  for (const [label, viewport] of Object.entries(VIEWPORTS)) {
    test(`banner is visible and interactive at ${label} viewport (${viewport.width}×${viewport.height})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto("/");

      const banner = page.getByTestId("cookie-consent-banner");
      await expect(banner).toBeVisible();

      // Both controls must be visible at every breakpoint.
      await expect(
        banner.getByRole("button", { name: "Accept cookies" }),
      ).toBeVisible();
      await expect(
        banner.getByRole("button", { name: "Decline cookies" }),
      ).toBeVisible();

      // Interaction must work at every breakpoint.
      await banner.getByRole("button", { name: "Accept cookies" }).click();
      await expect(banner).not.toBeVisible();
    });
  }

  // -------------------------------------------------------------------------
  // Dark mode
  // -------------------------------------------------------------------------

  test("banner is visible and interactive in dark colour scheme", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");

    const banner = page.getByTestId("cookie-consent-banner");
    await expect(banner).toBeVisible();

    await banner.getByRole("button", { name: "Accept cookies" }).click();
    await expect(banner).not.toBeVisible();

    await page.reload();
    await expect(banner).not.toBeVisible();
  });

  // -------------------------------------------------------------------------
  // Accessibility scans
  // -------------------------------------------------------------------------

  test("has no serious or critical a11y violations on the landing page", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await expectNoSeriousA11yViolations(page);
  });

  test("has no serious or critical a11y violations on the landing page in dark mode", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    await expectNoSeriousA11yViolations(page);
  });

  test("has no serious or critical a11y violations on the dashboard", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    await page.waitForLoadState("networkidle");
    await expectNoSeriousA11yViolations(page);
  });
});
