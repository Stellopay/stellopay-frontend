import path from "node:path";
import fs from "node:fs";
import { test, expect } from "../e2e/fixtures/test";

const screenshotDirectory = path.join(process.cwd(), "design", "screenshots");

function ensureScreenshotDirectory() {
  fs.mkdirSync(screenshotDirectory, { recursive: true });
}

/** Helper to capture a screenshot */
async function capture(
  page: import("@playwright/test").Page,
  name: string,
) {
  await page.screenshot({
    path: path.join(screenshotDirectory, `${name}.png`),
    fullPage: true,
  });
}

/**
 * Notifications tab: toggle channels and save.
 */
test("notifications tab toggles and save flow", async ({ page }) => {
  ensureScreenshotDirectory();
  await page.goto("/settings/preferences?section=notifications");
  await expect(
    page.getByRole("heading", { name: "Notification priorities" }),
  ).toBeVisible();

  const transactionAlerts = page.getByRole("switch", {
    name: /transaction alerts/i,
  });
  await expect(transactionAlerts).toHaveAttribute("aria-checked", "true");
  await transactionAlerts.click();
  await expect(transactionAlerts).toHaveAttribute("aria-checked", "false");

  // Delivery channel toggles live in the collapsible disclosure.
  await page.getByText("Customize delivery channels").click();
  const emailChannel = page.getByRole("switch", { name: /^Email,/i });
  await expect(emailChannel).toHaveAttribute("aria-checked", "true");
  await emailChannel.click();
  await expect(emailChannel).toHaveAttribute("aria-checked", "false");

  const smsFallback = page.getByRole("switch", { name: /SMS fallback/i });
  await expect(smsFallback).toHaveAttribute("aria-checked", "false");
  await smsFallback.click();
  await expect(smsFallback).toHaveAttribute("aria-checked", "true");

  const saveButton = page.getByRole("button", {
    name: /Save notification settings/i,
  });
  await expect(saveButton).toBeEnabled();
  await saveButton.click();

  await expect(
    page.getByText(/Notification preferences updated/i).first(),
  ).toBeVisible({ timeout: 10_000 });

  await capture(page, "settings-notifications-save");
});

/**
 * Security tab: password change validation and success.
 */
test("security tab password change validation and success", async ({
  page,
}) => {
  ensureScreenshotDirectory();

  // The security save handler has a simulated random failure; pin Math.random
  // so the success path is deterministic.
  await page.addInitScript(() => {
    Math.random = () => 0.5;
  });

  await page.goto("/settings/preferences?section=security");
  await expect(
    page.getByRole("heading", { name: /Password and recovery/i }),
  ).toBeVisible();

  const newPwd = page.getByLabel(/^New password$/i);
  const confirmPwd = page.getByLabel(/^Confirm password$/i);
  const submit = page.getByRole("button", { name: /Update password/i });

  // Too-short password is rejected by the shared password schema.
  await newPwd.fill("weak");
  await newPwd.blur();
  await expect(
    page.getByText(/must be at least 8 characters/i).first(),
  ).toBeVisible();
  await expect(submit).toBeDisabled();

  // Mismatched confirmation is rejected.
  await newPwd.fill("StrongPass123!");
  await confirmPwd.fill("DifferentPass123!");
  await confirmPwd.blur();
  await expect(page.getByText(/Passwords don't match/i).first()).toBeVisible();
  await expect(submit).toBeDisabled();

  // Matching strong passwords enable submit and save successfully.
  await confirmPwd.fill("StrongPass123!");
  await confirmPwd.blur();
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(
    page.getByText(/Password policy satisfied/i).first(),
  ).toBeVisible({ timeout: 10_000 });

  await capture(page, "settings-security-password");
});

/**
 * Security tab: 2FA and device-approval toggles.
 */
test("security tab 2FA and device-approval toggles", async ({ page }) => {
  ensureScreenshotDirectory();
  await page.goto("/settings/preferences?section=security");
  await expect(page.getByText("Verification controls")).toBeVisible();

  const twoFAToggle = page.getByRole("switch", {
    name: /Authenticator app verification/i,
  });
  const approvalToggle = page.getByRole("switch", {
    name: /New device approval/i,
  });

  // 2FA starts enabled in settings; turning it off flips aria-checked.
  await expect(twoFAToggle).toHaveAttribute("aria-checked", "true");
  await twoFAToggle.click();
  await expect(twoFAToggle).toHaveAttribute("aria-checked", "false");

  // New-device approval starts enabled; flipping it updates aria-checked.
  await expect(approvalToggle).toHaveAttribute("aria-checked", "true");
  await approvalToggle.click();
  await expect(approvalToggle).toHaveAttribute("aria-checked", "false");

  await capture(page, "settings-security-toggles");
});
