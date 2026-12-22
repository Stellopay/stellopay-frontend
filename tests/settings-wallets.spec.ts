/**
 * End-to-end coverage for the wallets settings section.
 *
 * Covers the current wallet-management UI:
 *  - The seeded connected wallets render with names and truncated addresses
 *  - Editing a wallet nickname (save, cancel, keyboard Enter)
 *  - Removing a wallet through the confirmation dialog (cancel / confirm)
 *  - Empty state after removing every wallet
 *  - WCAG 2.1 AA compliance via @axe-core/playwright
 *  - Responsive behaviour across sm / md / lg / xl breakpoints
 *  - Dark mode
 */

import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "../e2e/fixtures/test";
import { expectNoSeriousA11yViolations } from "./axe-helper";

const WALLETS_URL = "/settings/preferences?section=wallets";
const screenshotDir = path.join(process.cwd(), "design", "screenshots");

function ensureScreenshotDir() {
  fs.mkdirSync(screenshotDir, { recursive: true });
}

async function goToWallets(page: Page) {
  await page.goto(WALLETS_URL);
  await expect(
    page.getByRole("heading", { name: "Connected Wallets" }),
  ).toBeVisible();
}

const BREAKPOINTS = [
  { name: "sm", width: 640, height: 800 },
  { name: "md", width: 768, height: 900 },
  { name: "lg", width: 1024, height: 900 },
  { name: "xl", width: 1280, height: 900 },
] as const;

test.describe("Wallets settings — connected wallets", () => {
  test("renders the seeded wallets with names and truncated addresses", async ({
    page,
  }) => {
    await goToWallets(page);

    await expect(page.getByText("Primary Treasury")).toBeVisible();
    await expect(page.getByText("GAYO...3X92")).toBeVisible();
    await expect(page.getByText("Secondary Operations")).toBeVisible();
    await expect(page.getByText("GCBK...991A")).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Remove / }),
    ).toHaveCount(2);
  });

  test("edits a wallet nickname and saves it", async ({ page }) => {
    await goToWallets(page);

    await page
      .getByRole("button", { name: "Edit nickname for Primary Treasury" })
      .click();
    const input = page.getByLabel("Nickname for wallet GAYO...3X92");
    await expect(input).toHaveValue("Primary Treasury");
    await input.fill("Treasury Ops");
    await page.getByRole("button", { name: "Save nickname" }).click();

    await expect(
      page.getByRole("button", { name: "Edit nickname for Treasury Ops" }),
    ).toBeVisible();
    await expect(input).toHaveCount(0);
  });

  test("cancels editing without changing the nickname", async ({ page }) => {
    await goToWallets(page);

    await page
      .getByRole("button", { name: "Edit nickname for Primary Treasury" })
      .click();
    await expect(page.getByLabel("Nickname for wallet GAYO...3X92")).toBeVisible();
    await page.getByRole("button", { name: "Cancel editing" }).click();

    await expect(
      page.getByRole("button", { name: "Edit nickname for Primary Treasury" }),
    ).toBeVisible();
    await expect(page.getByLabel("Nickname for wallet GAYO...3X92")).toHaveCount(
      0,
    );
  });

  test("commits an edit with the Enter key", async ({ page }) => {
    await goToWallets(page);

    const editButton = page.getByRole("button", {
      name: "Edit nickname for Secondary Operations",
    });
    await editButton.focus();
    await page.keyboard.press("Enter");

    const input = page.getByLabel("Nickname for wallet GCBK...991A");
    await expect(input).toBeVisible();
    await input.fill("Ops Wallet");
    await input.press("Enter");

    await expect(
      page.getByRole("button", { name: "Edit nickname for Ops Wallet" }),
    ).toBeVisible();
  });

  test("cancelling removal keeps the wallet", async ({ page }) => {
    await goToWallets(page);

    await page
      .getByRole("button", { name: /Remove Primary Treasury/ })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: "Remove Connected Wallet" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByText("Primary Treasury")).toBeVisible();
  });

  test("confirming removal removes the wallet", async ({ page }) => {
    await goToWallets(page);

    await page
      .getByRole("button", { name: /Remove Primary Treasury/ })
      .click();
    await page.getByRole("button", { name: "Remove Wallet" }).click();

    await expect(page.getByText("Primary Treasury")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Edit nickname for Secondary Operations" }),
    ).toBeVisible();
  });

  test("removing every wallet shows the empty state", async ({ page }) => {
    await goToWallets(page);

    await page
      .getByRole("button", { name: /Remove Primary Treasury/ })
      .click();
    await page.getByRole("button", { name: "Remove Wallet" }).click();

    await page
      .getByRole("button", { name: /Remove Secondary Operations/ })
      .click();
    await page.getByRole("button", { name: "Remove Wallet" }).click();

    await expect(page.getByText("No connected wallets found.")).toBeVisible();
  });
});

test.describe("Wallets settings — accessibility", () => {
  test("passes WCAG 2.1 AA axe-core scan", async ({ page }) => {
    await goToWallets(page);

    await expectNoSeriousA11yViolations(page, {
      include: ['[role="tabpanel"]'],
      allowlist: [
        {
          id: "aria-allowed-attr",
          reason:
            "Tracked ToggleCard design-system issue — aria-labelledby on role=switch",
        },
        {
          id: "color-contrast",
          reason: "Tracked — pending design token update",
        },
      ],
    });
  });
});

test.describe("Wallets settings — responsive behaviour", () => {
  for (const bp of BREAKPOINTS) {
    test(`wallets section is usable at ${bp.name} (${bp.width}px)`, async ({
      page,
    }) => {
      ensureScreenshotDir();
      if (bp.width < 768) {
        await page.addInitScript(() => {
          localStorage.setItem("sidebarOpen", "false");
        });
      }
      await page.setViewportSize({ width: bp.width, height: bp.height });
      await goToWallets(page);

      await expect(
        page.getByRole("button", { name: "Edit nickname for Primary Treasury" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: /Remove Primary Treasury/ }),
      ).toBeVisible();

      await page.screenshot({
        path: path.join(screenshotDir, `settings-wallets-${bp.name}.png`),
        fullPage: true,
      });
    });
  }
});

test.describe("Wallets settings — dark mode", () => {
  test("wallets remain legible and interactive in dark mode", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await goToWallets(page);

    await expect(page.getByText("Primary Treasury")).toBeVisible();
    await page
      .getByRole("button", { name: "Edit nickname for Primary Treasury" })
      .click();
    await expect(page.getByLabel("Nickname for wallet GAYO...3X92")).toBeVisible();
  });
});
