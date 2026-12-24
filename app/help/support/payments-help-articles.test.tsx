import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import fs from "node:fs";
import path from "node:path";
import TransactionIssues from "./transactionIssues/page";
import PaymentTransfers from "./paymentTransfers/page";
import {
  DEFAULT_BASE_FEE_STROOPS,
  DEFAULT_BASE_FEE_XLM,
  DEFAULT_MIN_XLM_RESERVE,
  STELLAR_BASE_RESERVE_XLM,
  STELLAR_DECIMALS,
} from "@/utils/amountUtils";
import { MAX_BATCH_ROWS } from "@/lib/batch-payments";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/help/support",
  useSearchParams: () => ({ get: () => null }),
}));

vi.mock("@/components/common/support-tabs", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="support-tabs">{children}</div>
  ),
}));

async function openTab(name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("tab", { name }));
  return screen.getByRole("tabpanel");
}

describe("payments help articles (#1428)", () => {
  it("leaves no 'coming soon' placeholders in either page", () => {
    for (const file of ["transactionIssues/page.tsx", "paymentTransfers/page.tsx"]) {
      const source = fs.readFileSync(path.join(__dirname, file), "utf8");
      expect(source.toLowerCase()).not.toContain("coming soon");
    }
  });

  it("Refund Policy explains that payments are final and refunds are new payments", async () => {
    render(<TransactionIssues />);
    const panel = await openTab("Refund Policy");
    expect(panel).toHaveTextContent(/no chargebacks/i);
    expect(panel).toHaveTextContent(/refund is a new payment/i);
    expect(panel).toHaveTextContent(`${DEFAULT_BASE_FEE_XLM} XLM`);
  });

  it("Transaction Fees quotes the base fee and reserves from the code constants", async () => {
    render(<TransactionIssues />);
    const panel = await openTab("Transaction Fees");
    expect(panel).toHaveTextContent(`${DEFAULT_BASE_FEE_STROOPS.toString()} stroops`);
    expect(panel).toHaveTextContent(`${DEFAULT_BASE_FEE_XLM} XLM`);
    expect(panel).toHaveTextContent(`minimum balance of ${DEFAULT_MIN_XLM_RESERVE} XLM`);
    expect(panel).toHaveTextContent(`another ${STELLAR_BASE_RESERVE_XLM} XLM`);
    expect(panel).toHaveTextContent("10,000,000 stroops");
  });

  it("Pending Transactions describes the statuses shown in the transactions table", async () => {
    render(<TransactionIssues />);
    const panel = await openTab("Pending Transactions");
    for (const status of ["Pending", "Completed", "Failed"]) {
      expect(panel).toHaveTextContent(`${status}:`);
    }
  });

  it("Payment Methods covers XLM, issued assets and trustline reserves", async () => {
    render(<PaymentTransfers />);
    const panel = await openTab("Payment Methods");
    expect(panel).toHaveTextContent(/trustline/i);
    expect(panel).toHaveTextContent(/USDC/);
    expect(panel).toHaveTextContent(`locks ${STELLAR_BASE_RESERVE_XLM} XLM`);
    expect(panel).toHaveTextContent(`${DEFAULT_MIN_XLM_RESERVE} XLM minimum balance`);
  });

  it("Transfer Limits quotes the batch row limit and decimal precision from the code", async () => {
    render(<PaymentTransfers />);
    const panel = await openTab("Transfer Limits");
    expect(panel).toHaveTextContent(
      `up to ${MAX_BATCH_ROWS.toLocaleString("en-US")} rows`,
    );
    expect(panel).toHaveTextContent(`up to ${STELLAR_DECIMALS} decimal places`);
  });
});

describe("amountUtils reserve constants", () => {
  it("keeps the minimum balance equal to two base reserves", () => {
    expect(Number(DEFAULT_MIN_XLM_RESERVE)).toBe(2 * Number(STELLAR_BASE_RESERVE_XLM));
  });
});
