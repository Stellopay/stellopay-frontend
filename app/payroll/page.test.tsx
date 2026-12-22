import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  address: "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV" as string | null,
  allowed: true,
  create: vi.fn(),
  sign: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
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

vi.mock("@/context/permissions-context", () => ({
  usePermission: () => ({
    allowed: mocks.allowed,
    reason: mocks.allowed ? "" : "Your current role (Viewer) cannot run payroll.",
  }),
}));

vi.mock("@/lib/stellar/freighter", () => ({
  signFreighterTransaction: (...args: unknown[]) => mocks.sign(...args),
}));

vi.mock("@/lib/soroban/stello-pay-contract", () => ({
  createPayrollAgreement: (...args: unknown[]) => mocks.create(...args),
}));

import PayrollPage from "./page";

const TOKEN = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

describe("app/payroll/page", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    mocks.address = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
    mocks.allowed = true;
  });

  it("shows an empty state and creates a payroll agreement", async () => {
    mocks.create.mockResolvedValue("7");
    const user = userEvent.setup();
    render(<PayrollPage />);

    expect(screen.getByText(/No payroll agreements yet/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Token contract address/i), {
      target: { value: TOKEN },
    });
    fireEvent.change(screen.getByLabelText(/Grace period/i), {
      target: { value: "3600" },
    });
    await user.click(screen.getByRole("button", { name: /Create agreement/i }));

    await waitFor(() => {
      expect(mocks.create).toHaveBeenCalledTimes(1);
    });
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceAddress: mocks.address,
        network: expect.objectContaining({ id: "testnet" }),
      }),
      { token: TOKEN, gracePeriodSeconds: 3600 },
    );

    expect(await screen.findByText("#7")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Manage roster/i })).toHaveAttribute(
      "href",
      "/payroll/7",
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      expect.stringContaining("#7"),
    );
  });

  it("validates the token contract address before invoking the contract", async () => {
    const user = userEvent.setup();
    render(<PayrollPage />);

    fireEvent.change(screen.getByLabelText(/Token contract address/i), {
      target: { value: "not-a-contract" },
    });
    await user.click(screen.getByRole("button", { name: /Create agreement/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/valid Stellar contract address/i);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("gates creation behind the payroll permission", async () => {
    mocks.allowed = false;
    render(<PayrollPage />);

    expect(screen.getByRole("button", { name: /Create agreement/i })).toBeDisabled();
    expect(screen.getByText(/cannot run payroll/i)).toBeInTheDocument();
  });

  it("reports contract creation errors", async () => {
    mocks.create.mockRejectedValue(new Error("Simulation failed"));
    const user = userEvent.setup();
    render(<PayrollPage />);

    fireEvent.change(screen.getByLabelText(/Token contract address/i), {
      target: { value: TOKEN },
    });
    await user.click(screen.getByRole("button", { name: /Create agreement/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Simulation failed");
    expect(mocks.toastError).toHaveBeenCalledWith("Simulation failed");
    expect(screen.getByText(/No payroll agreements yet/i)).toBeInTheDocument();
  });
});
