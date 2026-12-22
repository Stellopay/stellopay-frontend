import fs from "node:fs";
import path from "node:path";
import { expect, test } from "../e2e/fixtures/test";

const screenshotDirectory = path.join(process.cwd(), "design", "screenshots");

function ensureScreenshotDirectory() {
  fs.mkdirSync(screenshotDirectory, { recursive: true });
}

test("desktop settings navigation and destructive confirmation stay clear", async ({
  page,
}) => {
  ensureScreenshotDirectory();

  await page.goto("/settings/preferences?section=account");

  await expect(
    page.getByRole("heading", { name: "Settings that stay easy to scan" }),
  ).toBeVisible();

  await page.getByRole("tab", { name: /notifications/i }).click();
  await expect(page.getByText("Notification priorities")).toBeVisible();

  await page.getByRole("tab", { name: /wallets/i }).click();
  await expect(page.getByText("Connected Wallets")).toBeVisible();

  await page.getByRole("tab", { name: /security/i }).click();
  await page.getByRole("button", { name: "Sign out all sessions" }).click();

  const confirmButton = page.getByRole("button", {
    name: "Force sign-out",
  });

  await expect(confirmButton).toBeDisabled();
  await page.getByLabel('Type "LOGOUT" to continue').fill("LOGOUT");
  await expect(confirmButton).toBeEnabled();

  await page.screenshot({
    path: path.join(screenshotDirectory, "settings-desktop.png"),
    fullPage: true,
  });
});

test("destructive confirmation dialog is labeled and focus-managed", async ({
  page,
}) => {
  await page.goto("/settings/preferences?section=security");

  const trigger = page.getByRole("button", { name: "Sign out all sessions" });
  await trigger.click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();

  const input = page.getByLabel('Type "LOGOUT" to continue');
  const confirmButton = page.getByRole("button", {
    name: "Force sign-out",
  });

  // Auto-focus: the field the user must fill is focused on open.
  await expect(input).toBeFocused();

  // ARIA wiring is present and starts in a valid, required state.
  await expect(input).toHaveAttribute("aria-required", "true");
  await expect(input).toHaveAttribute("aria-invalid", "false");
  await expect(confirmButton).toBeDisabled();

  // Wrong token -> inline error, aria-invalid flips, error is described.
  await input.fill("nope");
  await expect(confirmButton).toBeDisabled();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  const errorMessage = dialog.getByRole("alert");
  await expect(errorMessage).toBeVisible();
  await expect(errorMessage).toContainText("doesn't match");
  const errorId = await errorMessage.getAttribute("id");
  expect(errorId).toBeTruthy();
  await expect(input).toHaveAttribute(
    "aria-describedby",
    new RegExp(errorId as string),
  );

  // Trailing-space token -> still rejected, with a whitespace-specific hint.
  await input.fill("LOGOUT ");
  await expect(confirmButton).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("extra spaces");

  // Wrong casing -> rejected, with a capitalization hint (case-sensitive match).
  await input.fill("logout");
  await expect(confirmButton).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("capitalization");

  // Exact token -> valid: error clears and confirm is enabled.
  await input.fill("LOGOUT");
  await expect(input).toHaveAttribute("aria-invalid", "false");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(confirmButton).toBeEnabled();

  // Escape cancels the dialog and restores focus to the trigger.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("wallets tab edits nicknames and confirms wallet removal", async ({
  page,
}) => {
  ensureScreenshotDirectory();

  await page.goto("/settings/preferences?section=wallets");

  await expect(
    page.getByRole("heading", { name: "Connected Wallets" }),
  ).toBeVisible();
  await expect(page.getByText("Primary Treasury")).toBeVisible();
  await expect(page.getByText("GAYO...3X92")).toBeVisible();

  // Edit a nickname and save it.
  await page
    .getByRole("button", { name: "Edit nickname for Primary Treasury" })
    .click();
  const nicknameInput = page.getByLabel("Nickname for wallet GAYO...3X92");
  await expect(nicknameInput).toHaveValue("Primary Treasury");
  await nicknameInput.fill("Treasury Ops");
  await page.getByRole("button", { name: "Save nickname" }).click();
  await expect(
    page.getByRole("button", { name: "Edit nickname for Treasury Ops" }),
  ).toBeVisible();

  // Removing asks for confirmation; cancel keeps the wallet, confirming removes it.
  await page.getByRole("button", { name: /Remove Treasury Ops/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Remove Connected Wallet" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Treasury Ops")).toBeVisible();

  await page.getByRole("button", { name: /Remove Treasury Ops/ }).click();
  await page.getByRole("button", { name: "Remove Wallet" }).click();
  await expect(page.getByText("Treasury Ops")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Edit nickname for Secondary Operations" }),
  ).toBeVisible();

  await page.screenshot({
    path: path.join(screenshotDirectory, "settings-wallets.png"),
    fullPage: true,
  });
});

test("mobile settings nav remains reachable", async ({ page }) => {
  ensureScreenshotDirectory();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings/preferences?section=security");

  await expect(
    page.getByRole("tablist", { name: "Settings sections" }),
  ).toBeVisible();
  await expect(page.getByText("Verification controls")).toBeVisible();

  await page.screenshot({
    path: path.join(screenshotDirectory, "settings-mobile.png"),
    fullPage: true,
  });
});
