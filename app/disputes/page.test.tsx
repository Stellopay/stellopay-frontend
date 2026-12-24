import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Agreement } from "@/lib/soroban/stello-pay-contract";
import type { SorobanClient } from "@/lib/soroban/client";

const mockWallet = vi.hoisted(() => ({
  address: null as string | null,
  network: { id: "testnet", name: "Testnet" },
}));

vi.mock("next/link", () => ({
  default: ({ children, ...props }: ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/context/wallet-context", () => ({
  useWallet: () => ({
    address: mockWallet.address,
    isConnected: mockWallet.address !== null,
    network: mockWallet.network,
  }),
  formatAddress: (addr: string | null) =>
    addr ? `${addr.slice(0, 4)}...${addr.slice(-4)}` : "",
}));

import DisputesPage from "./page";
import { RaiseDisputeDialog } from "./components/raise-dispute-dialog";

const EMPLOYER = "GEMPLOYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1";
const CONTRIBUTOR = "GCONTRIBUTORAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2";
const ARBITER = "GARBITERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA3";
const OUTSIDER = "GOUTSIDERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4";

const RAISED_AGREEMENT: Agreement = {
  id: "agr-101",
  title: "Backend Escrow",
  employer: EMPLOYER,
  contributor: CONTRIBUTOR,
  token: "USDC",
  tokenDecimals: 7,
  total_amount: BigInt("1000000000"), // 100 USDC
  paid_amount: BigInt("200000000"), // 20 USDC -> 80 USDC remaining
  status: "Disputed",
  dispute_status: "Raised",
  dispute_raised_at: 1700000000,
};

const ACTIVE_AGREEMENT: Agreement = {
  id: "agr-202",
  title: "Design Retainer",
  employer: EMPLOYER,
  contributor: CONTRIBUTOR,
  token: "USDC",
  tokenDecimals: 7,
  total_amount: BigInt("500000000"),
  paid_amount: BigInt(0),
  status: "Active",
  dispute_status: "None",
  dispute_raised_at: null,
};

afterEach(() => {
  mockWallet.address = null;
  vi.clearAllMocks();
});

describe("DisputesPage", () => {
  it("lists raised disputes with status banner and timestamp, and hides resolve form for non-arbiter", () => {
    mockWallet.address = EMPLOYER;

    render(
      <DisputesPage
        initialAgreements={[RAISED_AGREEMENT, ACTIVE_AGREEMENT]}
        initialArbiter={ARBITER}
      />,
    );

    expect(screen.getByTestId("dispute-card-agr-101")).toBeInTheDocument();
    expect(screen.queryByTestId("dispute-card-agr-202")).not.toBeInTheDocument();

    const banner = screen.getByTestId("dispute-banner-agr-101");
    expect(banner).toHaveTextContent("Dispute active");
    expect(banner).toHaveTextContent("Raised");
    expect(banner).toHaveTextContent("Nov 14, 2023");

    // Arbiter-only gating: employer must not see resolve form
    expect(
      screen.queryByTestId("resolve-dispute-form-agr-101"),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId("arbiter-role-badge")).not.toBeInTheDocument();
  });

  it("shows resolve form for configured arbiter, updates live remainder, and invokes resolve_dispute with bigint args", async () => {
    mockWallet.address = ARBITER;
    const client: SorobanClient = {
      simulate: vi.fn().mockResolvedValue({ result: undefined }),
      invoke: vi.fn().mockResolvedValue({ result: undefined, txHash: "tx-resolve" }),
    };

    render(
      <DisputesPage
        initialAgreements={[RAISED_AGREEMENT]}
        initialArbiter={ARBITER}
        client={client}
      />,
    );

    expect(screen.getByTestId("arbiter-role-badge")).toBeInTheDocument();
    expect(screen.getByTestId("resolve-dispute-form-agr-101")).toBeInTheDocument();

    const payInput = screen.getByLabelText(/Pay employee/i);
    const refundInput = screen.getByLabelText(/Refund employer/i);
    const submitButton = screen.getByRole("button", { name: /Resolve dispute/i });

    // Under-allocated split -> live remainder shows 10 USDC and submit is disabled
    fireEvent.change(payInput, { target: { value: "30" } });
    fireEvent.change(refundInput, { target: { value: "40" } });

    expect(screen.getByTestId("live-remainder-agr-101")).toHaveTextContent("10 USDC");
    expect(submitButton).toBeDisabled();

    // Exact split (30 + 50 = 80 USDC) -> remainder 0 USDC and submit enabled
    fireEvent.change(refundInput, { target: { value: "50" } });
    expect(screen.getByTestId("live-remainder-agr-101")).toHaveTextContent("0 USDC");
    expect(submitButton).toBeEnabled();

    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(client.invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "resolve_dispute",
          args: [ARBITER, "agr-101", BigInt("300000000"), BigInt("500000000")],
        }),
      );
    });
  });

  it("surfaces contract InvalidPayout error when simulation fails", async () => {
    mockWallet.address = ARBITER;
    const client: SorobanClient = {
      simulate: vi
        .fn()
        .mockRejectedValue(new Error("InvalidPayout: escrow balance changed")),
      invoke: vi.fn(),
    };

    render(
      <DisputesPage
        initialAgreements={[RAISED_AGREEMENT]}
        initialArbiter={ARBITER}
        client={client}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Resolve dispute/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(/InvalidPayout/i);
    });
  });

  it("surfaces MultisigRequired error with a link to /approvals", async () => {
    mockWallet.address = ARBITER;
    const client: SorobanClient = {
      simulate: vi
        .fn()
        .mockRejectedValue(new Error("MultisigRequired: use resolve_dispute_multisig")),
      invoke: vi.fn(),
    };

    render(
      <DisputesPage
        initialAgreements={[RAISED_AGREEMENT]}
        initialArbiter={ARBITER}
        client={client}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Resolve dispute/i }));

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent(/MultisigRequired/i);
      expect(
        screen.getByRole("button", {
          name: /Propose for multisig approval/i,
        }),
      ).toBeInTheDocument();
      const link = screen.getByRole("link", { name: /Open Approvals queue/i });
      expect(link).toHaveAttribute("href", "/approvals?tab=on-chain");
    });
  });
});

describe("RaiseDisputeDialog", () => {
  it("hides trigger for outsiders and calls raise_dispute(caller, agreement_id) for parties", async () => {
    const client: SorobanClient = {
      simulate: vi.fn().mockResolvedValue({ result: undefined }),
      invoke: vi.fn().mockResolvedValue({ result: undefined, txHash: "tx-raise" }),
    };

    const { rerender } = render(
      <RaiseDisputeDialog
        agreement={ACTIVE_AGREEMENT}
        callerAddress={OUTSIDER}
        client={client}
      />,
    );
    expect(
      screen.queryByRole("button", { name: /Raise dispute/i }),
    ).not.toBeInTheDocument();

    const onRaised = vi.fn();
    rerender(
      <RaiseDisputeDialog
        agreement={ACTIVE_AGREEMENT}
        callerAddress={CONTRIBUTOR}
        client={client}
        onDisputeRaised={onRaised}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Raise dispute/i }));
    fireEvent.click(
      screen.getByRole("button", { name: /Confirm raise dispute/i }),
    );

    await waitFor(() => {
      expect(client.invoke).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "raise_dispute",
          args: [CONTRIBUTOR, "agr-202"],
        }),
      );
      expect(onRaised).toHaveBeenCalledWith("agr-202");
    });
  });
});
