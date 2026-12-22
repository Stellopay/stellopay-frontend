import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  address: "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV" as string | null,
  allowed: true,
  agreementId: "7",
  getEmployees: vi.fn(),
  addEmployee: vi.fn(),
  activate: vi.fn(),
  sign: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: mocks.agreementId }),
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
  getAgreementEmployees: (...args: unknown[]) => mocks.getEmployees(...args),
  addEmployeeToAgreement: (...args: unknown[]) => mocks.addEmployee(...args),
  activateAgreement: (...args: unknown[]) => mocks.activate(...args),
}));

import PayrollAgreementPage from "./page";

const EMPLOYEE_1 = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const EMPLOYEE_2 = "GANPBUQ2AGRNJWMYIGOHYKIOZA2IQKZ4HHXCSMKPAILAI6FX2HTOHMEZ";

describe("app/payroll/[id]/page", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    mocks.address = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
    mocks.allowed = true;
    mocks.getEmployees.mockResolvedValue([
      { address: EMPLOYEE_1, salaryPerPeriod: BigInt(1_005_000_000), addedAt: 1_700_000_000 },
      { address: EMPLOYEE_2, salaryPerPeriod: BigInt(500_000_000), addedAt: 1_700_086_400 },
    ]);
    mocks.addEmployee.mockResolvedValue(undefined);
    mocks.activate.mockResolvedValue(undefined);
  });

  it("renders the on-chain roster and total per-period cost", async () => {
    render(<PayrollAgreementPage />);

    expect(await screen.findByText("100.5")).toBeInTheDocument();
    expect(screen.getByText("50")).toBeInTheDocument();
    expect(screen.getByTestId("total-per-period")).toHaveTextContent("150.5");
    expect(screen.getByText("Payroll agreement #7")).toBeInTheDocument();
    expect(mocks.getEmployees).toHaveBeenCalledWith(
      expect.objectContaining({ sourceAddress: mocks.address }),
      "7",
    );
  });

  it("validates and adds an employee with salary in base units", async () => {
    const user = userEvent.setup();
    mocks.getEmployees.mockResolvedValue([]);
    render(<PayrollAgreementPage />);

    await screen.findByText(/No employees have been added/i);
    fireEvent.change(screen.getByLabelText(/Stellar address/i), {
      target: { value: "bad-address" },
    });
    fireEvent.change(screen.getByLabelText(/Salary per period/i), {
      target: { value: "1500.5" },
    });
    await user.click(screen.getByRole("button", { name: /^Add employee$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/valid Stellar address/i);
    expect(mocks.addEmployee).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Stellar address/i), {
      target: { value: EMPLOYEE_1.toLowerCase() },
    });
    await user.click(screen.getByRole("button", { name: /^Add employee$/i }));

    await waitFor(() => {
      expect(mocks.addEmployee).toHaveBeenCalledWith(
        expect.objectContaining({ sourceAddress: mocks.address }),
        {
          agreementId: "7",
          employee: EMPLOYEE_1,
          salaryPerPeriod: BigInt(15_005_000_000),
        },
      );
    });
  });

  it("validates CSV rows, imports valid rows sequentially, and resumes after failure", async () => {
    const user = userEvent.setup();
    mocks.getEmployees.mockResolvedValue([]);
    let callsForEmployee2 = 0;
    mocks.addEmployee.mockImplementation(
      async (_context: unknown, input: { employee: string }) => {
        if (input.employee === EMPLOYEE_2) {
          callsForEmployee2 += 1;
          if (callsForEmployee2 === 1) throw new Error("RPC unavailable");
        }
      },
    );

    render(<PayrollAgreementPage />);
    await screen.findByText(/No employees have been added/i);

    const csv = [
      "address,salary_per_period",
      `${EMPLOYEE_1},100`,
      `${EMPLOYEE_2},200`,
      "GINVALID,300",
    ].join("\n");
    const file = new File([csv], "roster.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: async () => csv });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    const summary = await screen.findByRole("status");
    expect(summary).toHaveTextContent("Valid rows: 2");
    expect(summary).toHaveTextContent("Invalid rows: 1");
    expect(summary).toHaveTextContent("Duplicates: 0");
    expect(screen.getByText(/Invalid Stellar address/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Import 2 employees/i }));

    expect(await screen.findByText(/Stopped at row 3/i)).toBeInTheDocument();
    expect(mocks.addEmployee).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: /Resume import \(1 remaining\)/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Resume import \(1 remaining\)/i }));

    await waitFor(() => {
      expect(mocks.addEmployee).toHaveBeenCalledTimes(3);
    });
    const employeeCalls = mocks.addEmployee.mock.calls.map(
      (call) => (call[1] as { employee: string }).employee,
    );
    expect(employeeCalls).toEqual([EMPLOYEE_1, EMPLOYEE_2, EMPLOYEE_2]);
    const table = screen.getByRole("table", { name: /CSV roster rows/i });
    expect(within(table).getAllByText("Added")).toHaveLength(2);
  });

  it("activates the payroll agreement and updates local state", async () => {
    const user = userEvent.setup();
    render(<PayrollAgreementPage />);
    await screen.findByText("100.5");

    await user.click(screen.getByRole("button", { name: /Activate payroll/i }));

    await waitFor(() => {
      expect(mocks.activate).toHaveBeenCalledWith(
        expect.objectContaining({ sourceAddress: mocks.address }),
        "7",
      );
    });
    expect(await screen.findByRole("button", { name: /Payroll active/i })).toBeDisabled();
  });

  it("gates add, import, and activate behind PAYROLL_RUN", async () => {
    mocks.allowed = false;
    render(<PayrollAgreementPage />);
    await screen.findByText("100.5");

    expect(screen.getByRole("button", { name: /Activate payroll/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Add employee$/i })).toBeDisabled();
    expect(screen.getByText(/cannot run payroll/i)).toBeInTheDocument();
  });

  it("shows a retryable roster load error", async () => {
    mocks.getEmployees.mockRejectedValueOnce(new Error("network down"));
    const user = userEvent.setup();
    render(<PayrollAgreementPage />);

    expect(await screen.findByText("network down")).toBeInTheDocument();
    mocks.getEmployees.mockResolvedValueOnce([
      { address: EMPLOYEE_1, salaryPerPeriod: BigInt(10_000_000), addedAt: 1_700_000_000 },
    ]);
    await user.click(screen.getByRole("button", { name: /Retry/i }));

    expect(await screen.findByTitle(EMPLOYEE_1)).toBeInTheDocument();
  });
});
