import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { axe } from "vitest-axe";
import ApprovalsPage, { buildApprovalHistoryCsv } from "./page";
import {
  setApprovalThreshold,
  requestApprovalIfNeeded,
} from "@/lib/approvals-store";
import { WalletProvider } from "@/context/wallet-context";

const multisigMocks = vi.hoisted(() => ({
  approve: vi.fn(),
  cancel: vi.fn(),
  load: vi.fn(),
}));

vi.mock("@/lib/soroban/multisig", () => ({
  approveMultisigOperation: multisigMocks.approve,
  cancelMultisigOperation: multisigMocks.cancel,
  loadMultisigState: multisigMocks.load,
}));

const payment = {
  id: "pay-page-1",
  asset: "USDC",
  amountMinorUnits: 12500,
  requesterId: "requester",
  requesterName: "Riley Requester",
  approverIds: ["approver-1", "approver-2"],
  requiredApprovals: 1,
};

describe("approvals page", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("crypto", { randomUUID: () => "approval-page-1" });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the queue accessibly and announces an empty state", async () => {
    const { container } = render(<ApprovalsPage />);
    expect(
      await screen.findByText(/no approval requests/i),
    ).toBeInTheDocument();
    const accessibilityResults = await axe(container);
    expect(accessibilityResults.violations).toHaveLength(0);
  });

  it("shows on-chain operations read-only to a non-signer", async () => {
    multisigMocks.load.mockResolvedValue({
      contractId: "C".padEnd(56, "A"),
      signers: ["GSignerOne", "GSignerTwo"],
      threshold: 2,
      pendingSignerChange: null,
      signerChangeDelay: 604800,
      operations: [
        {
          id: "9",
          kind: "LargePayment",
          kindValues: [],
          creator: "GSignerOne",
          status: "Pending",
          createdAt: 1_767_225_600,
          expiresAt: null,
          approvals: ["GSignerOne"],
          threshold: 2,
        },
      ],
    });

    render(
      <WalletProvider initialAddress="GNotASigner">
        <ApprovalsPage />
      </WalletProvider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "On-chain" }));

    expect(await screen.findByText("Large payment")).toBeInTheDocument();
    expect(
      screen.getByText("This wallet is not in the signer set. Operations are read-only."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Approve" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("1 / 2 approvals")).toBeInTheDocument();
  });

  it("filters requests, opens keyboard-accessible details, and updates after approval", async () => {
    setApprovalThreshold("USDC", 10000);
    requestApprovalIfNeeded(payment);
    render(<ApprovalsPage />);

    const row = await screen.findByRole("row", { name: /pay-page-1/i });
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });
    expect(
      screen.getByRole("dialog", { name: /pay-page-1/i }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Reviewer ID"), {
      target: { value: "approver-1" },
    });
    fireEvent.change(screen.getByLabelText("Reviewer name"), {
      target: { value: "Alex Approver" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() => {
      expect(screen.getByText("approved by Alex Approver")).toBeInTheDocument();
    });
    expect(
      within(screen.getByRole("dialog")).getByText("Decision history"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    fireEvent.change(screen.getByLabelText("Filter by status"), {
      target: { value: "approved" },
    });
    expect(
      screen.getByRole("row", { name: /pay-page-1/i }),
    ).toBeInTheDocument();
  });

  it("exports the recorded decision trail in escaped CSV", () => {
    const csv = buildApprovalHistoryCsv([
      {
        id: "approval",
        paymentId: "pay-1",
        asset: "USDC",
        amountMinorUnits: 101,
        requesterId: "requester",
        requesterName: 'Riley "R" Requester',
        approverIds: ["approver"],
        requiredApprovals: 1,
        status: "approved",
        createdAt: "2026-01-01",
        expiresAt: "2026-01-08",
        history: [
          {
            decision: "approved",
            actorId: "approver",
            actorName: "Alex",
            at: "2026-01-02T00:00:00.000Z",
            comment: '=HYPERLINK("https://example.invalid")',
          },
        ],
      },
    ]);
    expect(csv).toContain('"Riley ""R"" Requester"');
    expect(csv).toContain(`"'=HYPERLINK(""https://example.invalid"")"`);
  });
});
