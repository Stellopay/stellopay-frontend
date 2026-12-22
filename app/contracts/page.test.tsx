import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { IndexedAgreement } from "@/lib/soroban/agreements-index";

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
}));

vi.mock("@/context/wallet-context", () => ({
  useWallet: () => walletState,
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("@/lib/soroban/client", () => ({
  createSorobanClient: () => ({}),
  getStelloPayContractId: () => "CSTELLOPAY",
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

beforeEach(() => {
  window.localStorage.clear();
  syncMock.mockReset();
  addMock.mockReset();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
  walletState.address = "GEMPLOYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  walletState.network = { id: "testnet", name: "Testnet" };
});

describe("ContractsPage — on-chain agreements", () => {
  it("shows a loading state and then renders indexed agreements", async () => {
    let resolveSync: (value: unknown) => void = () => {};
    syncMock.mockReturnValue(
      new Promise((resolve) => {
        resolveSync = resolve;
      }),
    );

    render(<ContractsPage />);
    expect(screen.getByRole("status")).toHaveTextContent(
      /Loading on-chain agreements/,
    );

    resolveSync({
      agreements: [employerAgreement, employeeAgreement],
      lastLedger: 500,
      retentionLimited: false,
    });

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
