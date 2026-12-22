"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  PlayCircle,
  Plus,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePermission } from "@/context/permissions-context";
import { useWallet } from "@/context/wallet-context";
import { PERMISSIONS } from "@/types/team";
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import {
  activateAgreement,
  addEmployeeToAgreement,
  getAgreementEmployees,
  type EmployeeInfo,
} from "@/lib/soroban/stello-pay-contract";
import {
  SAC_DECIMALS,
  baseUnitsToDecimal,
  decimalToBaseUnits,
  isValidPositiveAmount,
} from "@/lib/soroban/amounts";
import {
  getPayrollCsvTemplate,
  parsePayrollCsvText,
  type PayrollCsvValidationResult,
} from "@/lib/payroll-csv";
import {
  loadPayrollAgreements,
  markPayrollAgreementActivated,
} from "@/lib/payroll-store";
import {
  isValidStellarAddress,
  truncateStellarAddress,
} from "@/utils/stellarAddress";
import { downloadCsvContent } from "@/utils/csvUtils";

type ImportRowStatus = "pending" | "success" | "error";

interface ImportRowResult {
  status: ImportRowStatus;
  message?: string;
}

function formatAddedAt(addedAt: number): string {
  const date = new Date(addedAt > 1e12 ? addedAt : addedAt * 1000);
  return Number.isNaN(date.getTime())
    ? String(addedAt)
    : date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
}

export default function PayrollAgreementPage() {
  const params = useParams<{ id: string }>();
  const agreementId = decodeURIComponent(String(params?.id ?? ""));
  const { address, network } = useWallet();
  const networkId = network?.id ?? "testnet";
  const networkPassphrase = network?.passphrase;
  const { allowed, reason } = usePermission(PERMISSIONS.PAYROLL_RUN);
  const accountKey = address ? `${networkId}:${address}` : null;

  const [employees, setEmployees] = useState<EmployeeInfo[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isActivated, setIsActivated] = useState(false);
  const [isActivating, setIsActivating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [employeeAddress, setEmployeeAddress] = useState("");
  const [salary, setSalary] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  const [csvResult, setCsvResult] =
    useState<PayrollCsvValidationResult | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvResults, setCsvResults] = useState<Record<number, ImportRowResult>>(
    {},
  );
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState({
    completed: 0,
    total: 0,
  });
  const fileInputRef = useRef<HTMLInputElement>(null);

  const makeContext = useCallback(() => {
    if (!address) throw new Error("Connect a Stellar wallet first.");
    return {
      network: { id: networkId, name: networkId, passphrase: networkPassphrase },
      sourceAddress: address,
      signTransaction: (xdr: string, passphrase: string) =>
        signFreighterTransaction(xdr, passphrase, address),
    };
  }, [address, networkId, networkPassphrase]);

  const refreshRoster = useCallback(async () => {
    if (!address || !agreementId) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const roster = await getAgreementEmployees(makeContext(), agreementId);
      setEmployees(roster);
    } catch (err: unknown) {
      setLoadError(
        err instanceof Error ? err.message : "Failed to load employee roster.",
      );
    } finally {
      setIsLoading(false);
    }
  }, [address, agreementId, makeContext]);

  useEffect(() => {
    const record = loadPayrollAgreements(accountKey).find(
      (item) => item.id === agreementId,
    );
    setIsActivated(Boolean(record?.activatedAt));
  }, [accountKey, agreementId]);

  useEffect(() => {
    void refreshRoster();
  }, [refreshRoster]);

  const totalPerPeriod = useMemo(
    () => employees.reduce((sum, item) => sum + item.salaryPerPeriod, BigInt(0)),
    [employees],
  );

  async function handleAddEmployee(event: React.FormEvent) {
    event.preventDefault();
    setAddError(null);

    if (!allowed) {
      setAddError(reason || "You do not have permission to manage payroll.");
      return;
    }
    const normalizedAddress = employeeAddress.trim().toUpperCase();
    if (!isValidStellarAddress(normalizedAddress)) {
      setAddError(
        "Enter a valid Stellar address (public G... or muxed M...). Secret keys are not allowed.",
      );
      return;
    }
    if (!isValidPositiveAmount(salary, SAC_DECIMALS)) {
      setAddError(
        `Enter a positive salary with at most ${SAC_DECIMALS} decimal places.`,
      );
      return;
    }
    if (
      employees.some(
        (item) => item.address.trim().toUpperCase() === normalizedAddress,
      )
    ) {
      setAddError("This employee is already in the agreement.");
      return;
    }

    setIsAdding(true);
    try {
      await addEmployeeToAgreement(makeContext(), {
        agreementId,
        employee: normalizedAddress,
        salaryPerPeriod: decimalToBaseUnits(salary, SAC_DECIMALS),
      });
      setEmployeeAddress("");
      setSalary("");
      toast.success("Employee added to the agreement.");
      await refreshRoster();
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to add employee.";
      setAddError(message);
      toast.error(message);
    } finally {
      setIsAdding(false);
    }
  }

  async function handleActivate() {
    setActionError(null);
    if (!allowed) {
      setActionError(reason || "You do not have permission to activate payroll.");
      return;
    }
    setIsActivating(true);
    try {
      await activateAgreement(makeContext(), agreementId);
      markPayrollAgreementActivated(accountKey, agreementId);
      setIsActivated(true);
      toast.success("Payroll agreement activated.");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to activate agreement.";
      setActionError(message);
      toast.error(message);
    } finally {
      setIsActivating(false);
    }
  }

  async function handleCsvFile(file: File) {
    setCsvError(null);
    setCsvResults({});
    setCsvResult(null);
    try {
      const text = await file.text();
      const result = parsePayrollCsvText(
        text,
        employees.map((item) => item.address),
      );
      if (result.rows.length === 0) {
        setCsvError("The uploaded CSV contains no employee rows.");
        return;
      }
      setCsvResult(result);
    } catch (err: unknown) {
      setCsvError(
        err instanceof Error ? err.message : "Failed to parse CSV file.",
      );
    }
  }

  async function handleImportCsv() {
    if (!csvResult) return;
    if (!allowed) {
      setCsvError(
        reason || "You do not have permission to manage payroll employees.",
      );
      return;
    }

    const validRows = csvResult.rows.filter((row) => row.isValid);
    const remaining = validRows.filter(
      (row) => csvResults[row.rowNumber]?.status !== "success",
    );
    if (remaining.length === 0) return;

    setCsvError(null);
    setIsImporting(true);
    setImportProgress({ completed: 0, total: remaining.length });

    let completed = 0;
    const context = makeContext();
    for (const row of remaining) {
      setCsvResults((previous) => ({
        ...previous,
        [row.rowNumber]: { status: "pending" },
      }));
      try {
        await addEmployeeToAgreement(context, {
          agreementId,
          employee: row.address,
          salaryPerPeriod: decimalToBaseUnits(row.salary, SAC_DECIMALS),
        });
        completed += 1;
        setCsvResults((previous) => ({
          ...previous,
          [row.rowNumber]: { status: "success" },
        }));
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : "Failed to add employee.";
        setCsvResults((previous) => ({
          ...previous,
          [row.rowNumber]: { status: "error", message },
        }));
        setCsvError(
          `Stopped at row ${row.rowNumber}: ${message}. Fix the issue and resume to import the remaining rows.`,
        );
        break;
      }
      setImportProgress({ completed, total: remaining.length });
    }

    setIsImporting(false);
    await refreshRoster();
  }

  const importableCount = csvResult
    ? csvResult.rows.filter(
        (row) => row.isValid && csvResults[row.rowNumber]?.status !== "success",
      ).length
    : 0;
  const hasImportFailures = Object.values(csvResults).some(
    (result) => result.status === "error",
  );

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6 lg:px-8 space-y-8">
      <div className="space-y-2">
        <Link
          href="/payroll"
          className="inline-flex items-center gap-1 text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to payroll agreements
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
              Payroll agreement #{agreementId}
            </h1>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
              Manage the employee roster and activate on-chain payroll.
            </p>
          </div>
          <Button
            type="button"
            onClick={() => void handleActivate()}
            disabled={!allowed || !address || isActivating || isActivated}
            className="gap-2"
          >
            {isActivating ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Activating...
              </>
            ) : (
              <>
                <PlayCircle className="h-4 w-4" aria-hidden="true" />
                {isActivated ? "Payroll active" : "Activate payroll"}
              </>
            )}
          </Button>
        </div>
      </div>

      {!address && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
        >
          Connect a Stellar wallet to load and manage this agreement.
        </div>
      )}

      {!allowed && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
        >
          {reason || "Your role cannot run payroll."}
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
          <CardContent className="p-5">
            <p className="text-xs font-medium text-zinc-500">Employees</p>
            <p className="mt-1 text-2xl font-bold text-zinc-900 dark:text-white">
              {employees.length}
            </p>
          </CardContent>
        </Card>
        <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
          <CardContent className="p-5">
            <p className="text-xs font-medium text-zinc-500">
              Total per-period cost
            </p>
            <p
              data-testid="total-per-period"
              className="mt-1 font-mono text-2xl font-bold text-zinc-900 dark:text-white"
            >
              {baseUnitsToDecimal(totalPerPeriod, SAC_DECIMALS)}
            </p>
          </CardContent>
        </Card>
        <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
          <CardContent className="p-5">
            <p className="text-xs font-medium text-zinc-500">Status</p>
            <p className="mt-1 text-2xl font-bold text-zinc-900 dark:text-white">
              {isActivated ? "Active" : "Draft"}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
        <CardHeader>
          <CardTitle className="text-lg text-zinc-900 dark:text-white">
            Employee roster
          </CardTitle>
          <CardDescription>
            Roster loaded from the payroll agreement on-chain.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading && (
            <p className="flex items-center gap-2 text-sm text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Loading roster...
            </p>
          )}

          {loadError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="flex-1">
                <p>{loadError}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => void refreshRoster()}
                >
                  Retry
                </Button>
              </div>
            </div>
          )}

          {!isLoading && !loadError && employees.length === 0 && (
            <p className="text-sm text-zinc-500">
              No employees have been added to this agreement yet.
            </p>
          )}

          {employees.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">Agreement employee roster</caption>
                <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                  <tr>
                    <th scope="col" className="px-4 py-3">Employee</th>
                    <th scope="col" className="px-4 py-3 text-right">
                      Salary per period
                    </th>
                    <th scope="col" className="px-4 py-3">Added at</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {employees.map((employee) => (
                    <tr key={employee.address}>
                      <td
                        className="px-4 py-3 font-mono text-xs"
                        title={employee.address}
                      >
                        {truncateStellarAddress(employee.address, 8, 8)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">
                        {baseUnitsToDecimal(
                          employee.salaryPerPeriod,
                          SAC_DECIMALS,
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-500">
                        {formatAddedAt(employee.addedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
        <CardHeader>
          <CardTitle className="text-lg text-zinc-900 dark:text-white">
            Add employee
          </CardTitle>
          <CardDescription>
            Each employee is added with its own signed on-chain invocation.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleAddEmployee} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="employee-address">Stellar address</Label>
                <Input
                  id="employee-address"
                  value={employeeAddress}
                  onChange={(event) => setEmployeeAddress(event.target.value)}
                  placeholder="G... or M..."
                  autoComplete="off"
                  spellCheck={false}
                  disabled={isAdding}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="employee-salary">Salary per period</Label>
                <Input
                  id="employee-salary"
                  value={salary}
                  onChange={(event) => setSalary(event.target.value)}
                  placeholder="e.g. 1500.50"
                  inputMode="decimal"
                  disabled={isAdding}
                />
              </div>
            </div>

            {addError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{addError}</span>
              </div>
            )}

            <Button
              type="submit"
              disabled={!allowed || !address || isAdding}
              className="gap-2"
            >
              {isAdding ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Signing & adding...
                </>
              ) : (
                <>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add employee
                </>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
        <CardHeader>
          <CardTitle className="text-lg text-zinc-900 dark:text-white">
            Import roster from CSV
          </CardTitle>
          <CardDescription>
            Columns: <code>address</code> and <code>salary_per_period</code>.
            Invalid rows are reported and skipped; valid rows are submitted one
            by one with progress and can be resumed after a failure.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleCsvFile(file);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="gap-2"
              onClick={() => fileInputRef.current?.click()}
              disabled={isImporting}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              Choose CSV file
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                downloadCsvContent(
                  "stellopay-payroll-roster-template.csv",
                  getPayrollCsvTemplate(),
                )
              }
            >
              Download template
            </Button>
          </div>

          {csvError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{csvError}</span>
            </div>
          )}

          {csvResult && (
            <div className="space-y-4">
              <div
                role="status"
                className="grid gap-3 text-sm sm:grid-cols-3"
              >
                <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  Valid rows:{" "}
                  <strong className="text-emerald-600 dark:text-emerald-400">
                    {csvResult.validCount}
                  </strong>
                </div>
                <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  Invalid rows:{" "}
                  <strong className="text-red-600 dark:text-red-400">
                    {csvResult.invalidCount}
                  </strong>
                </div>
                <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  Duplicates:{" "}
                  <strong className="text-amber-600 dark:text-amber-400">
                    {csvResult.duplicateCount}
                  </strong>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
                <table className="w-full border-collapse text-left text-sm">
                  <caption className="sr-only">CSV roster rows</caption>
                  <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                    <tr>
                      <th scope="col" className="px-4 py-3">Row</th>
                      <th scope="col" className="px-4 py-3">Employee</th>
                      <th scope="col" className="px-4 py-3 text-right">Salary</th>
                      <th scope="col" className="px-4 py-3">Validation</th>
                      <th scope="col" className="px-4 py-3">Import</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {csvResult.rows.map((row) => {
                      const importResult = csvResults[row.rowNumber];
                      return (
                        <tr key={row.rowNumber}>
                          <td className="px-4 py-3 font-mono text-xs text-zinc-500">
                            #{row.rowNumber}
                          </td>
                          <td
                            className="px-4 py-3 font-mono text-xs"
                            title={row.address}
                          >
                            {row.address
                              ? truncateStellarAddress(row.address, 8, 8)
                              : "—"}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs">
                            {row.salary || "—"}
                          </td>
                          <td className="px-4 py-3 text-xs">
                            {row.isValid ? (
                              <span className="text-emerald-600 dark:text-emerald-400">
                                Valid
                              </span>
                            ) : (
                              <ul className="space-y-0.5 text-red-600 dark:text-red-400">
                                {row.errors.map((error, index) => (
                                  <li key={index}>{error}</li>
                                ))}
                              </ul>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs">
                            {importResult?.status === "success" && (
                              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Added
                              </span>
                            )}
                            {importResult?.status === "error" && (
                              <span className="text-red-600 dark:text-red-400">
                                {importResult.message || "Failed"}
                              </span>
                            )}
                            {importResult?.status === "pending" && (
                              <span className="inline-flex items-center gap-1 text-zinc-500">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                Submitting
                              </span>
                            )}
                            {!importResult && row.isValid && (
                              <span className="text-zinc-400">Ready</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {isImporting && (
                <p role="status" className="text-sm text-zinc-600 dark:text-zinc-400">
                  Importing {importProgress.completed} of {importProgress.total}...
                </p>
              )}

              <Button
                type="button"
                disabled={
                  !allowed ||
                  !address ||
                  isImporting ||
                  importableCount === 0
                }
                onClick={() => void handleImportCsv()}
                className="gap-2"
              >
                {isImporting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Importing...
                  </>
                ) : (
                  <>
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    {hasImportFailures
                      ? `Resume import (${importableCount} remaining)`
                      : `Import ${importableCount} employees`}
                  </>
                )}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
