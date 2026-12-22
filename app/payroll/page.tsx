"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertCircle, Loader2, Plus, Wallet } from "lucide-react";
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
import { createPayrollAgreement } from "@/lib/soroban/stello-pay-contract";
import {
  addPayrollAgreement,
  loadPayrollAgreements,
  type PayrollAgreementRecord,
} from "@/lib/payroll-store";
import { truncateStellarAddress } from "@/utils/stellarAddress";

function isValidContractAddress(value: string): boolean {
  return /^C[A-Z2-7]{55}$/.test(value.trim().toUpperCase());
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

export default function PayrollPage() {
  const { address, network } = useWallet();
  const { allowed, reason } = usePermission(PERMISSIONS.PAYROLL_RUN);

  const accountKey = address ? `${network?.id ?? "stellar"}:${address}` : null;

  const [agreements, setAgreements] = useState<PayrollAgreementRecord[]>([]);
  const [token, setToken] = useState("");
  const [gracePeriod, setGracePeriod] = useState("0");
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const refresh = useCallback(() => {
    setAgreements(loadPayrollAgreements(accountKey));
  }, [accountKey]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const sortedAgreements = useMemo(
    () =>
      [...agreements].sort((a, b) =>
        a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
      ),
    [agreements],
  );

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);

    if (!allowed) {
      setFormError(reason || "You do not have permission to create agreements.");
      return;
    }
    if (!address) {
      setFormError("Connect a Stellar wallet before creating an agreement.");
      return;
    }
    const normalizedToken = token.trim().toUpperCase();
    if (!isValidContractAddress(normalizedToken)) {
      setFormError(
        "Enter a valid Stellar contract address for the payroll token (C..., 56 characters).",
      );
      return;
    }
    if (!/^\d+$/.test(gracePeriod.trim())) {
      setFormError("Grace period must be a non-negative whole number of seconds.");
      return;
    }
    const gracePeriodSeconds = Number(gracePeriod.trim());
    if (!Number.isSafeInteger(gracePeriodSeconds)) {
      setFormError("Grace period is too large.");
      return;
    }

    setIsSubmitting(true);
    try {
      const id = await createPayrollAgreement(
        {
          network: network ?? { id: "testnet", name: "Testnet" },
          sourceAddress: address,
          signTransaction: (xdr, passphrase) =>
            signFreighterTransaction(xdr, passphrase, address),
        },
        { token: normalizedToken, gracePeriodSeconds },
      );

      const record: PayrollAgreementRecord = {
        id,
        employer: address,
        token: normalizedToken,
        gracePeriodSeconds,
        networkId: network?.id ?? "stellar",
        createdAt: new Date().toISOString(),
      };
      setAgreements(addPayrollAgreement(accountKey, record));
      setToken("");
      setGracePeriod("0");
      toast.success(`Payroll agreement #${id} created.`);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to create payroll agreement.";
      setFormError(message);
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6 lg:px-8 space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
          Payroll Agreements
        </h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          Create on-chain payroll agreements, add your employee roster, and
          activate payroll.
        </p>
      </div>

      {!address && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
        >
          <Wallet className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <p>Connect a Stellar wallet to view and create payroll agreements.</p>
        </div>
      )}

      <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
        <CardHeader>
          <CardTitle className="text-lg text-zinc-900 dark:text-white">
            Create payroll agreement
          </CardTitle>
          <CardDescription>
            Deploy a new payroll-mode agreement for your employer account. The
            token address is the Stellar Asset Contract used for salaries.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="payroll-token">Token contract address</Label>
                <Input
                  id="payroll-token"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder="C... Stellar Asset Contract address"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={isSubmitting}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="payroll-grace-period">
                  Grace period (seconds)
                </Label>
                <Input
                  id="payroll-grace-period"
                  type="number"
                  min={0}
                  step={1}
                  value={gracePeriod}
                  onChange={(event) => setGracePeriod(event.target.value)}
                  disabled={isSubmitting}
                />
              </div>
            </div>

            {!allowed && (
              <p
                role="status"
                className="text-xs text-amber-700 dark:text-amber-300"
              >
                {reason || "Your role cannot run payroll."}
              </p>
            )}

            {formError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{formError}</span>
              </div>
            )}

            <Button
              type="submit"
              disabled={!allowed || !address || isSubmitting}
              className="gap-2"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Signing & creating...
                </>
              ) : (
                <>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create agreement
                </>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>

      <section aria-labelledby="payroll-agreements-heading" className="space-y-4">
        <h2
          id="payroll-agreements-heading"
          className="text-xl font-semibold text-zinc-900 dark:text-white"
        >
          Your payroll agreements
        </h2>

        {sortedAgreements.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-300 p-10 text-center text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
            No payroll agreements yet. Create one above to get started.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-zinc-200 dark:border-zinc-800">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="sr-only">Payroll agreements</caption>
              <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                <tr>
                  <th scope="col" className="px-4 py-3">Agreement</th>
                  <th scope="col" className="px-4 py-3">Token</th>
                  <th scope="col" className="px-4 py-3 text-right">Grace period</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                  <th scope="col" className="px-4 py-3">Created</th>
                  <th scope="col" className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {sortedAgreements.map((agreement) => (
                  <tr
                    key={agreement.id}
                    className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
                  >
                    <td className="px-4 py-3 font-mono font-medium">
                      #{agreement.id}
                    </td>
                    <td
                      className="px-4 py-3 font-mono text-xs"
                      title={agreement.token}
                    >
                      {truncateStellarAddress(agreement.token, 8, 8)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {agreement.gracePeriodSeconds}s
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${
                          agreement.activatedAt
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                            : "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                        }`}
                      >
                        {agreement.activatedAt ? "Active" : "Draft"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-zinc-500">
                      {formatDate(agreement.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button asChild size="sm" variant="outline">
                        <Link href={`/payroll/${agreement.id}`}>Manage roster</Link>
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
