import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveContracts } from "@/lib/contracts-store";
import { createAccountScope } from "@/lib/realtime-registry";
import type { Agreement, AgreementStatus } from "@/lib/soroban/stello-pay-contract";
import type { Contract } from "@/types/contract";

const mocks = vi.hoisted(() => ({
  address: "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV" as string | null,
  getAgreement: vi.fn(),
  pauseAgreement: vi.fn(),
  resumeAgreement: vi.fn(),
  cancelAgreement: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@/context/wallet-context", () => ({
  useWallet: () => ({
    address: mocks.address,
    network: { id: "testnet", name: "Testnet" },
  }),
}));

vi.mock("@/lib/stellar/freighter", () => ({
  signFreighterTransaction: vi.fn(async (xdr: string) => xdr),
}));

vi.mock("@/lib/soroban/stello-pay-contract", () => ({
  getAgreement: (...args: unknown[]) => mocks.getAgreement(...args),
  pauseAgreement: (...args: unknown[]) => mocks.pauseAgreement(...args),
  resumeAgreement: (...args: unknown[]) => mocks.resumeAgreement(...args),
  cancelAgreement: (...args: unknown[]) => mocks.cancelAgreement(...args),
  normalizeSorobanErrorMessage: (message: string) => message,
}));

import ContractsPage from "./page";

const ADDRESS = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const COUNTERPARTY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ACCOUNT = createAccountScope("testnet", ADDRESS);

function makeContract(overrides: Partial<Contract> = {}): Contract {
  return {
    id: "local-1",
    title: "Design retainer",
    description: "",
    currency: "USD",
    totalAmountMinorUnits: 10_000,
    parties: [
      { name: "Employer", address: ADDRESS, role: "client" },
      { name: "Contributor", address: COUNTERPARTY, role: "contractor" },
    ],
    releaseCondition: "manual",
    milestones: [
      { id: "m1", title: "Milestone 1", amountMinorUnits: 10_000 },
    ],
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    onChainAgreementId: "7",
    gracePeriodSeconds: 86_400,
    ...overrides,
  };
}

function makeAgreement(
  status: AgreementStatus,
  id = "7",
): Agreement {
  return {
    id,
    employer: ADDRESS,
    token: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    mode: "Payroll",
    status,
    totalAmount: BigInt(10_000),
    paidAmount: BigInt(0),
    createdAt: 1_700_000_000,
    activatedAt: 1_700_000_100,
    cancelledAt: status === "Cancelled" ? 1_700_000_200 : null,
    gracePeriodSeconds: 86_400,
    amountPerPeriod: null,
    periodSeconds: null,
    numPeriods: null,
    claimedPeriods: null,
  };
}

describe("app/contracts/page on-chain lifecycle controls", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    mocks.address = ADDRESS;
    mocks.pauseAgreement.mockResolvedValue(undefined);
    mocks.resumeAgreement.mockResolvedValue(undefined);
    mocks.cancelAgreement.mockResolvedValue(undefined);
  });

  it("renders refreshed Paused and Cancelled status badges from chain state", async () => {
    saveContracts(ACCOUNT, [
      makeContract({ id: "local-1", onChainAgreementId: "7" }),
      makeContract({
        id: "local-2",
        title: "Second retainer",
        onChainAgreementId: "8",
      }),
      makeContract({
        id: "local-3",
        title: "Third retainer",
        onChainAgreementId: "9",
      }),
    ]);
    const statuses: Record<string, AgreementStatus> = {
      "7": "Paused",
      "8": "Cancelled",
      "9": "Active",
    };
    mocks.getAgreement.mockImplementation(
      async (_ctx: unknown, id: string) => makeAgreement(statuses[id], id),
    );

    render(<ContractsPage />);

    await waitFor(() => {
      expect(screen.getByText("Paused")).toBeInTheDocument();
    });
    expect(screen.getByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Paused \(1\)/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Cancelled \(1\)/ }),
    ).toBeInTheDocument();
  });

  it("pauses an active on-chain agreement through the confirmation dialog", async () => {
    saveContracts(ACCOUNT, [makeContract()]);
    let status: AgreementStatus = "Active";
    mocks.getAgreement.mockImplementation(async () => makeAgreement(status));

    render(<ContractsPage />);
    const pauseButton = await screen.findByRole("button", { name: "Pause" });
    fireEvent.click(pauseButton);
    const dialog = await screen.findByRole("dialog");
    mocks.pauseAgreement.mockImplementation(async () => {
      status = "Paused";
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Pause agreement" }),
    );

    await waitFor(() => {
      expect(mocks.pauseAgreement).toHaveBeenCalledWith(
        expect.objectContaining({ sourceAddress: ADDRESS }),
        "7",
      );
    });
    expect(await screen.findByText("Paused")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Resume" })).toBeInTheDocument();
  });

  it("resumes a paused on-chain agreement and cancels with typed confirmation", async () => {
    saveContracts(ACCOUNT, [
      makeContract({ id: "local-1", status: "paused", onChainAgreementId: "7" }),
    ]);
    let status: AgreementStatus = "Paused";
    mocks.getAgreement.mockImplementation(async () => makeAgreement(status));

    render(<ContractsPage />);
    const resumeButton = await screen.findByRole("button", { name: "Resume" });
    fireEvent.click(resumeButton);
    const resumeDialog = await screen.findByRole("dialog");
    mocks.resumeAgreement.mockImplementation(async () => {
      status = "Active";
    });
    fireEvent.click(
      within(resumeDialog).getByRole("button", { name: "Resume agreement" }),
    );
    await waitFor(() => {
      expect(mocks.resumeAgreement).toHaveBeenCalledWith(
        expect.objectContaining({ sourceAddress: ADDRESS }),
        "7",
      );
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    });

    mocks.cancelAgreement.mockImplementation(async () => {
      status = "Cancelled";
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel contract" }),
    );
    const cancelDialog = await screen.findByRole("dialog");
    fireEvent.change(
      within(cancelDialog).getByLabelText(/Type CANCEL exactly/i),
      { target: { value: "CANCEL" } },
    );
    fireEvent.click(
      within(cancelDialog).getByRole("button", { name: "Cancel contract" }),
    );
    await waitFor(() => {
      expect(mocks.cancelAgreement).toHaveBeenCalledWith(
        expect.objectContaining({ sourceAddress: ADDRESS }),
        "7",
      );
    });
    expect(await screen.findByText("Cancelled")).toBeInTheDocument();
  });
});
