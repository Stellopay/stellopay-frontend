import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Agreement, AgreementStatus } from "@/lib/soroban/stello-pay-contract";

const mocks = vi.hoisted(() => ({
  id: "7",
  address: "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV" as string | null,
  getAgreement: vi.fn(),
  pauseAgreement: vi.fn(),
  resumeAgreement: vi.fn(),
  cancelAgreement: vi.fn(),
  extendGracePeriod: vi.fn(),
  finalizeGracePeriod: vi.fn(),
  getGracePeriodEnd: vi.fn(),
  isGracePeriodActive: vi.fn(),
  getGraceExtensionPolicy: vi.fn(),
  getGraceExtensionSeconds: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: mocks.id }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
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
  extendGracePeriod: (...args: unknown[]) => mocks.extendGracePeriod(...args),
  finalizeGracePeriod: (...args: unknown[]) => mocks.finalizeGracePeriod(...args),
  getGracePeriodEnd: (...args: unknown[]) => mocks.getGracePeriodEnd(...args),
  isGracePeriodActive: (...args: unknown[]) => mocks.isGracePeriodActive(...args),
  getGraceExtensionPolicy: (...args: unknown[]) =>
    mocks.getGraceExtensionPolicy(...args),
  getGraceExtensionSeconds: (...args: unknown[]) =>
    mocks.getGraceExtensionSeconds(...args),
  normalizeSorobanErrorMessage: (message: string) => message,
}));

import ContractDetailPage from "./page";

const ADDRESS = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

function makeAgreement(status: AgreementStatus): Agreement {
  return {
    id: "7",
    employer: ADDRESS,
    token: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    mode: "Payroll",
    status,
    totalAmount: BigInt(100_000),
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

describe("app/contracts/[id]/page lifecycle controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.id = "7";
    mocks.address = ADDRESS;
    mocks.pauseAgreement.mockResolvedValue(undefined);
    mocks.resumeAgreement.mockResolvedValue(undefined);
    mocks.cancelAgreement.mockResolvedValue(undefined);
    mocks.extendGracePeriod.mockResolvedValue(undefined);
    mocks.finalizeGracePeriod.mockResolvedValue(undefined);
    mocks.getGracePeriodEnd.mockResolvedValue(
      Math.floor(Date.now() / 1000) + 120,
    );
    mocks.isGracePeriodActive.mockResolvedValue(true);
    mocks.getGraceExtensionPolicy.mockResolvedValue({
      maxCumulativeExtensionBps: 10_000,
      maxExtensionPerCallSeconds: 3_600,
    });
    mocks.getGraceExtensionSeconds.mockResolvedValue(0);
  });

  it("pauses and resumes an on-chain agreement from the detail page", async () => {
    let status: AgreementStatus = "Active";
    mocks.getAgreement.mockImplementation(async () => makeAgreement(status));
    mocks.pauseAgreement.mockImplementation(async () => {
      status = "Paused";
    });
    mocks.resumeAgreement.mockImplementation(async () => {
      status = "Active";
    });

    render(<ContractDetailPage />);
    const pauseButton = await screen.findByRole("button", { name: "Pause" });
    fireEvent.click(pauseButton);
    const pauseDialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(pauseDialog).getByRole("button", { name: "Pause agreement" }),
    );
    await waitFor(() => {
      expect(mocks.pauseAgreement).toHaveBeenCalledWith(
        expect.objectContaining({ sourceAddress: ADDRESS }),
        "7",
      );
    });
    expect(await screen.findByText("Paused")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    const resumeDialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(resumeDialog).getByRole("button", { name: "Resume agreement" }),
    );
    await waitFor(() => {
      expect(mocks.resumeAgreement).toHaveBeenCalledWith(
        expect.objectContaining({ sourceAddress: ADDRESS }),
        "7",
      );
    });
    expect(await screen.findByText("Active")).toBeInTheDocument();
  });

  it("cancels an on-chain agreement and shows the grace-period panel", async () => {
    let status: AgreementStatus = "Active";
    mocks.getAgreement.mockImplementation(async () => makeAgreement(status));
    mocks.cancelAgreement.mockImplementation(async () => {
      status = "Cancelled";
    });

    render(<ContractDetailPage />);
    await screen.findByRole("button", { name: "Cancel contract" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel contract" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/Type CANCEL exactly/i), {
      target: { value: "CANCEL" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Cancel contract" }),
    );

    await waitFor(() => {
      expect(mocks.cancelAgreement).toHaveBeenCalledWith(
        expect.objectContaining({ sourceAddress: ADDRESS }),
        "7",
      );
    });
    expect(await screen.findByText("Cancelled")).toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: /Grace period/i }),
    ).toBeInTheDocument();
    expect(await screen.findByTestId("grace-contributor-banner")).toHaveTextContent(
      /Contributors can still claim/i,
    );
    expect(mocks.getGracePeriodEnd).toHaveBeenCalledWith(
      expect.objectContaining({ sourceAddress: ADDRESS }),
      "7",
    );
  });
});
