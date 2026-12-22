import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Transaction } from "@/types/transaction";

const mocks = vi.hoisted(() => ({
  useTransactions: vi.fn(),
  downloadCsvContent: vi.fn(),
}));

vi.mock("@/hooks/useTransactions", () => ({
  useTransactions: mocks.useTransactions,
}));

vi.mock("@/utils/csvUtils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/csvUtils")>();
  return { ...actual, downloadCsvContent: mocks.downloadCsvContent };
});

vi.mock("next/dynamic", () => ({
  default: () => () => null,
}));

vi.mock("@/components/common/breadcrumb", () => ({
  Breadcrumb: () => null,
}));

import ReportsPage from "./page";

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "transaction-1",
    type: "Payment",
    txId: "hash-1",
    address: "GABC123",
    date: new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
    }),
    time: "10:00 AM",
    token: "XLM",
    amount: 125,
    status: "Completed",
    statusColor: "success",
    counterparty: "Alice",
    fee: "0.5",
    ...overrides,
  };
}

describe("ReportsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useTransactions.mockReturnValue({
      data: {
        data: [
          transaction(),
          transaction({
            id: "transaction-2",
            txId: "hash-2",
            amount: -25,
            counterparty: "Bob",
          }),
        ],
        total: 2,
        page: 1,
        pageSize: 100,
        totalPages: 1,
      },
      isLoading: false,
      error: null,
    });
  });

  it("renders transaction totals and exports the transaction rows", () => {
    render(<ReportsPage />);

    expect(
      within(screen.getByRole("region", { name: "Summary totals" })).getByText(
        "+$125.00",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download CSV report" }));

    expect(mocks.downloadCsvContent).toHaveBeenCalledWith(
      expect.stringMatching(/^stellopay-report-/),
      expect.stringContaining("Alice"),
    );
    expect(mocks.downloadCsvContent.mock.calls[0][1]).toContain("125");
    expect(mocks.downloadCsvContent.mock.calls[0][1]).toContain("-25");
    expect(mocks.downloadCsvContent.mock.calls[0][1]).toContain("Bob");
  });

  it("calls the browser print dialog", () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<ReportsPage />);

    fireEvent.click(screen.getByRole("button", { name: "Print report" }));

    expect(print).toHaveBeenCalledOnce();
  });
});
