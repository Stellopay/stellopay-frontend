import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { IndexedAgreement } from "@/lib/soroban/agreements-index";
import { saveContracts } from "@/lib/contracts-store";
import { createAccountScope } from "@/lib/realtime-registry";
import type { Agreement, AgreementStatus } from "@/lib/soroban/stello-pay-contract";
import type { Contract } from "@/types/contract";

const { syncMock, addMock, walletState, toastMock } = vi.hoisted(() => ({
  syncMock: vi.fn(),
  addMock: vi.fn(),
  walletState: {
    address: "GEMPLOYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" as
      | string
      | undefined,
    network: { id: "testnet", name: "Testnet" },
  },
  toastMock: { success: vi.fn(), error: vi.fn() },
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
  useWallet: () => walletState,
  useWallet: () => ({
    address: mocks.address,
    network: { id: "testnet", name: "Testnet" },
  }),
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("@/lib/soroban/client", () => ({
  createSorobanClient: () => ({}),
  getStelloPayContractId: () => "CSTELLOPAY",
vi.mock("@/lib/stellar/freighter", () => ({
  signFreighterTransaction: vi.fn(async (xdr: string) => xdr),
}));

vi.mock("@/lib/soroban/agreements-index", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/soroban/agreements-index")>();
  return {
    ...actual,
    syncAgreementsIndex: (...args: unknown[]) => syncMock(...args),
    addAgreementById: (...args: unknown[]) => addMock(...args),
  };
});

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href}>{children}</a>,
}));

vi.mock("./components/contract-action-dialog", () => ({
  ContractActionDialog: ({ action }: { action: string }) => (
    <button type="button">{action}</button>
  ),
vi.mock("@/lib/soroban/stello-pay-contract", () => ({
  getAgreement: (...args: unknown[]) => mocks.getAgreement(...args),
  pauseAgreement: (...args: unknown[]) => mocks.pauseAgreement(...args),
  resumeAgreement: (...args: unknown[]) => mocks.resumeAgreement(...args),
  cancelAgreement: (...args: unknown[]) => mocks.cancelAgreement(...args),
  normalizeSorobanErrorMessage: (message: string) => message,
}));

import ContractsPage from "./page";

const employerAgreement: IndexedAgreement = {
  id: "1",
  employer: walletState.address!,
  token: "CTOKEN",
  mode: "Payroll",
  status: "Active",
  totalAmount: 1000n,
  paidAmount: 250n,
  tokenSymbol: "USDC",
  employees: [],
  role: "employer",
  createdAt: 123,
};
const ADDRESS = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const COUNTERPARTY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ACCOUNT = createAccountScope("testnet", ADDRESS);

const employeeAgreement: IndexedAgreement = {
  id: "2",
  employer: "GOTHEREMPLOYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  token: "CTOKEN",
  mode: "Escrow",
  status: "Completed",
  totalAmount: 2000n,
  paidAmount: 2000n,
  tokenSymbol: "USDC",
  employees: [walletState.address!],
  role: "employee",
  createdAt: 456,
};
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

beforeEach(() => {
  window.localStorage.clear();
  syncMock.mockReset();
  addMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  walletState.address = "GEMPLOYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  walletState.network = { id: "testnet", name: "Testnet" };
});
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

describe("ContractsPage — on-chain agreements", () => {
  it("shows a loading state and then renders indexed agreements", async () => {
    let resolveSync: (value: unknown) => void = () => {};
    syncMock.mockReturnValue(
      new Promise((resolve) => {
        resolveSync = resolve;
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
    expect(screen.getByRole("status")).toHaveTextContent(
      /Loading on-chain agreements/,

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

    resolveSync({
      agreements: [employerAgreement, employeeAgreement],
      lastLedger: 500,
      retentionLimited: false,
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
      expect(screen.getByText("#1")).toBeInTheDocument();
    });
    const table = within(screen.getByRole("table"));
    expect(table.getByText("#2")).toBeInTheDocument();
    expect(table.getByText("employer")).toBeInTheDocument();
    expect(table.getByText("employee")).toBeInTheDocument();
    expect(table.getAllByText("USDC")).toHaveLength(2);
    expect(table.getByText("250 / 1,000")).toBeInTheDocument();
    expect(table.getByText("Active")).toBeInTheDocument();
    expect(table.getByText("Completed")).toBeInTheDocument();

    const progress = screen.getByRole("progressbar", {
      name: "Agreement 1 payment progress",
    });
    expect(progress).toHaveAttribute("aria-valuenow", "25");

    const [call] = syncMock.mock.calls[0];
    expect(call).toMatchObject({
      networkId: "testnet",
      contractId: "CSTELLOPAY",
      address: walletState.address,
      scope: "testnet:GEMPLOYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    });
  });

  it("shows the RPC retention window notice when history may be incomplete", async () => {
    syncMock.mockResolvedValue({
      agreements: [employerAgreement],
      lastLedger: 500,
      retentionLimited: true,
    });

    render(<ContractsPage />);
    await waitFor(() => {
      expect(screen.getByText("#1")).toBeInTheDocument();
    });
    expect(screen.getByRole("note")).toHaveTextContent(/RPC retention window/i);
  });

  it("filters agreements by role and status", async () => {
    syncMock.mockResolvedValue({
      agreements: [employerAgreement, employeeAgreement],
      lastLedger: 500,
      retentionLimited: false,
    });

    render(<ContractsPage />);
    await waitFor(() => {
      expect(screen.getByText("#1")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "employee" }));
    expect(screen.queryByText("#1")).not.toBeInTheDocument();
    expect(screen.getByText("#2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "All roles" }));
    fireEvent.click(screen.getByRole("button", { name: "Completed" }));
    expect(screen.queryByText("#1")).not.toBeInTheDocument();
    expect(screen.getByText("#2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancelled" }));
    expect(screen.getByText("No on-chain agreements found")).toBeInTheDocument();
  });

  it("renders an error state with a retry button", async () => {
    syncMock.mockRejectedValueOnce(new Error("RPC unreachable"));
    syncMock.mockResolvedValueOnce({
      agreements: [],
      lastLedger: 500,
      retentionLimited: false,
    });

    render(<ContractsPage />);
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("RPC unreachable");
    });

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(
        screen.getByText("No on-chain agreements found"),
      ).toBeInTheDocument();
    });
    expect(syncMock).toHaveBeenCalledTimes(2);
  });

  it("renders an empty state when no agreements are returned", async () => {
    syncMock.mockResolvedValue({
      agreements: [],
      lastLedger: 500,
      retentionLimited: false,
    });

    render(<ContractsPage />);
    await waitFor(() => {
      expect(
        screen.getByText("No on-chain agreements found"),
      ).toBeInTheDocument();
    });
  });

  it("validates manual agreement ids and adds valid ones", async () => {
    syncMock.mockResolvedValue({
      agreements: [],
      lastLedger: 500,
      retentionLimited: false,
    });
    addMock.mockResolvedValue({
      ...employerAgreement,
      id: "9",
      tokenSymbol: "XLM",
    });

    render(<ContractsPage />);
    await waitFor(() => {
      expect(
        screen.getByText("No on-chain agreements found"),
      ).toBeInTheDocument();
    });

    const input = screen.getByLabelText("Add agreement by ID");
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(
      screen.getByText("Agreement ID must be a positive whole number."),
    ).toBeInTheDocument();
    expect(addMock).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(screen.getByText("#9")).toBeInTheDocument();
    });
    expect(addMock).toHaveBeenCalledWith(
      expect.objectContaining({ agreementId: "9" }),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Agreement #9 added.");
  });

  it("shows a validation error when manual add fails", async () => {
    syncMock.mockResolvedValue({
      agreements: [],
      lastLedger: 500,
      retentionLimited: false,
    });
    addMock.mockRejectedValue(new Error("Agreement not found on chain."));

    render(<ContractsPage />);
    await waitFor(() => {
      expect(
        screen.getByText("No on-chain agreements found"),
      ).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Add agreement by ID"), {
      target: { value: "404" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Agreement not found on chain.",
      expect(mocks.cancelAgreement).toHaveBeenCalledWith(
        expect.objectContaining({ sourceAddress: ADDRESS }),
        "7",
      );
    });
  });

  it("asks the user to connect a wallet when disconnected", async () => {
    walletState.address = undefined;
    syncMock.mockResolvedValue({
      agreements: [],
      lastLedger: 0,
      retentionLimited: false,
    });

    render(<ContractsPage />);
    expect(screen.getByText("Connect your wallet")).toBeInTheDocument();
    expect(syncMock).not.toHaveBeenCalled();
    expect(await screen.findByText("Cancelled")).toBeInTheDocument();
  });
});

describe("ContractsPage — drafts tab", () => {
  it("keeps local browser drafts under a separate Drafts tab", async () => {
    syncMock.mockResolvedValue({
      agreements: [],
      lastLedger: 500,
      retentionLimited: false,
    });

    render(<ContractsPage />);
    await waitFor(() => {
      expect(screen.getByText("No on-chain agreements found")).toBeInTheDocument();
    });

    expect(screen.getByRole("tab", { name: "On-chain agreements" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.click(screen.getByRole("tab", { name: "Drafts" }));
    expect(screen.getByRole("tab", { name: "Drafts" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("No contracts found")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Contracts are stored in this browser for the connected account.",
      ),
    ).toBeInTheDocument();
  });
});
