import { test, expect } from "../e2e/fixtures/test";

test.describe("Account Summary Page", () => {
  test("renders the account summary and shows the disconnected wallet state", async ({
    page,
  }) => {
    await page.goto("/account-summary");

    await expect(
      page.getByRole("heading", { name: /account summary/i }),
    ).toBeVisible();
    await expect(page.getByTestId("no-wallet-message")).toBeVisible();
    await expect(page.getByText("No wallet connected")).toBeVisible();
  });

  test("shows the connected Stellar address and copies it", async ({ page }) => {
    // Stub the Clipboard API so the copy affordance works deterministically
    // in headless Chromium regardless of clipboard permissions.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async () => undefined,
        },
      });
    });

    await page.goto("/dashboard");

    // Connect the demo wallet, then navigate client-side (via the sidebar)
    // so the WalletProvider state is preserved into /account-summary.
    await page.getByTestId("account-overview-connect").click();

    const sidebar = page.getByLabel("Application sidebar");
    await sidebar.getByRole("link", { name: "Account Summary" }).click();

    await expect(page).toHaveURL(/\/account-summary$/);
    await expect(
      page.getByRole("heading", { name: /account summary/i }),
    ).toBeVisible();

    // formatAddress produces GXXX...XXXX for the synthetic Stellar address.
    const address = page.getByText(/^G[A-Z0-9]{3}\.\.\.[A-Z0-9]{4}$/);
    await expect(address).toBeVisible();
    await expect(address).toHaveText(/^G[A-Z0-9]{3}\.\.\.[A-Z0-9]{4}$/);

    // The copy icon lives next to the truncated address in the balance card.
    const copyRow = page.getByText("Copy Address:").locator("..");
    await copyRow.locator("svg").click();
    await expect(page.getByText("Copied!")).toBeVisible();
  });
});
