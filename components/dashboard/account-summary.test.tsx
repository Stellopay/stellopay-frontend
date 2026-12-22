import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, beforeEach, vi } from "vitest";

import type { AccountSummary as AccountSummaryData } from "@/lib/api/transactions";
import AccountSummary from "./account-summary";

const mockUseAccountSummary = vi.fn();

const baseSummary: AccountSummaryData = {
  balance: "10 XLM",
  balanceRaw: 10,
  paidThisMonth: "$ 0",
  paidThisMonthCount: 0,
  toBePaid: "$ 0",
  toBePaidCount: 0,
  walletAddress: "GCUSTOMADDRESS",
  source: "horizon",
  network: "stellar",
  nativeBalance: "12",
  subentryCount: 2,
  spendableBalance: "10",
  isUnfunded: false,
  balances: [],
  trustlines: [],
};

vi.mock("@/hooks/useAccountSummary", () => ({
  useAccountSummary: () => mockUseAccountSummary(),
}));

// Stub FiatLine so it renders predictably in unit tests without needing a
// WalletProvider or live price oracle.
vi.mock("@/components/dashboard/fiat-line", () => ({
  FiatLine: ({ amount, assetCode }: { amount: string; assetCode: string }) => (
    <span data-testid="fiat-line-stub" data-amount={amount} data-asset={assetCode}>
      ≈ $1.23
    </span>
  ),
vi.mock("@/context/wallet-context", () => ({
  useWallet: () => ({
    address: "GCUSTOMADDRESS",
    network: { id: "stellar", name: "Stellar" },
  }),
}));

describe("AccountSummary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls the hook refetch callback from the dashboard error state", () => {
    const refetch = vi.fn();
    mockUseAccountSummary.mockReturnValue({
      data: null,
      isLoading: false,
      error: "Account summary failed",
      refetch,
    });

    render(<AccountSummary />);

    fireEvent.click(screen.getByRole("button", { name: /try again/i }));

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("renders the unfunded empty state and refreshes on demand", () => {
    const refetch = vi.fn();
    mockUseAccountSummary.mockReturnValue({
      data: { ...baseSummary, isUnfunded: true, balance: "0 XLM" },
      isLoading: false,
      error: null,
      refetch,
    });

    render(<AccountSummary />);

    expect(
      screen.getByText("Account not funded yet"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("renders live Horizon data without a demo badge", () => {
    mockUseAccountSummary.mockReturnValue({
      data: baseSummary,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<AccountSummary />);

    expect(screen.getByText("10 XLM")).toBeInTheDocument();
    expect(screen.getByText("GCUSTOMADDRESS")).toBeInTheDocument();
    expect(screen.queryByTestId("demo-data-badge")).not.toBeInTheDocument();
  });

  it("labels mock data and exposes trustline details", () => {
    mockUseAccountSummary.mockReturnValue({
      data: {
        ...baseSummary,
        source: "mock",
        trustlines: [
          {
            assetCode: "USDC",
            assetType: "credit_alphanum12",
            assetIssuer: "GISSUER",
            balance: "12.5",
            limit: "1000",
            isAuthorized: true,
            buyingLiabilities: "0",
            sellingLiabilities: "0",
          },
        ],
      },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<AccountSummary />);

    expect(screen.getByTestId("demo-data-badge")).toHaveTextContent(
      "Demo data",
    );
    expect(screen.getByText(/1 trustline/)).toBeInTheDocument();
    expect(
      screen.getByLabelText("1 trustline: USDC: 12.5"),
    ).toBeInTheDocument();
  });

  it("renders the fiat line under the account balance card", () => {
    mockUseAccountSummary.mockReturnValue({
      data: baseSummary,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<AccountSummary />);

    // The stubbed FiatLine renders for the balance card (assetCode=XLM)
    const fiatStub = screen.getByTestId("fiat-line-stub");
    expect(fiatStub).toBeInTheDocument();
    expect(fiatStub).toHaveAttribute("data-asset", "XLM");
    expect(fiatStub).toHaveAttribute("data-amount", "10");
  });

  it("does not render a fiat line for the Paid This Month or To be Paid cards", () => {
    mockUseAccountSummary.mockReturnValue({
      data: baseSummary,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<AccountSummary />);

    // Only one FiatLine stub should appear — only for the balance card
    const stubs = screen.getAllByTestId("fiat-line-stub");
    expect(stubs).toHaveLength(1);
  });
});
