"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { createAccountScope } from "@/lib/realtime-registry";
import {
  AGREEMENT_ROLES,
  AGREEMENT_STATUSES,
  addAgreementById,
  syncAgreementsIndex,
  type AgreementRole,
  type AgreementStatus,
  type IndexedAgreement,
} from "@/lib/soroban/agreements-index";
import {
  createSorobanClient,
  getStelloPayContractId,
} from "@/lib/soroban/client";
import { cn } from "@/utils/commonUtils";

const STATUS_STYLES: Record<AgreementStatus, string> = {
  Created: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
  Active: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200",
  Paused: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  Completed:
    "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200",
  Cancelled: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
};

function progressPercent(paid: bigint, total: bigint): number {
  if (total <= BigInt(0)) return 0;
  const pct = Number((paid * BigInt(100)) / total);
  return Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
}

export interface OnChainAgreementsTabProps {
  address: string | null;
  networkId: string;
}

export function OnChainAgreementsTab({
  address,
  networkId,
}: OnChainAgreementsTabProps) {
  const account = createAccountScope(networkId, address);
  const client = useMemo(() => createSorobanClient(), []);
  const [agreements, setAgreements] = useState<IndexedAgreement[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retentionLimited, setRetentionLimited] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"all" | AgreementStatus>(
    "all",
  );
  const [roleFilter, setRoleFilter] = useState<"all" | AgreementRole>("all");
  const [manualId, setManualId] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const contractId = getStelloPayContractId(networkId);

  const load = useCallback(async () => {
    if (!address || !account) {
      setAgreements([]);
      setError(null);
      setRetentionLimited(false);
      return;
    }
    if (!contractId) {
      setError("Stello Pay contract is not configured for this network.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await syncAgreementsIndex({
        client,
        networkId,
        contractId,
        address,
        scope: account,
      });
      setAgreements(result.agreements);
      setRetentionLimited(result.retentionLimited);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to load on-chain agreements.",
      );
    } finally {
      setLoading(false);
    }
  }, [account, address, client, contractId, networkId]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleAgreements = useMemo(
    () =>
      agreements.filter(
        (agreement) =>
          (statusFilter === "all" || agreement.status === statusFilter) &&
          (roleFilter === "all" || agreement.role === roleFilter),
      ),
    [agreements, roleFilter, statusFilter],
  );

  const handleAddById = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAddError(null);
    const trimmed = manualId.trim();
    if (!/^\d+$/.test(trimmed) || BigInt(trimmed || "0") <= BigInt(0)) {
      setAddError("Agreement ID must be a positive whole number.");
      return;
    }
    if (!address || !account || !contractId) {
      setAddError("Connect a wallet on a configured network first.");
      return;
    }
    setAdding(true);
    try {
      const agreement = await addAgreementById({
        client,
        networkId,
        contractId,
        address,
        scope: account,
        agreementId: trimmed,
      });
      setAgreements((current) => {
        const others = current.filter((item) => item.id !== agreement.id);
        return [agreement, ...others].sort((a, b) => {
          const left = BigInt(a.id);
          const right = BigInt(b.id);
          return left === right ? 0 : left > right ? -1 : 1;
        });
      });
      setManualId("");
      toast.success(`Agreement #${agreement.id} added.`);
    } catch (err) {
      setAddError(
        err instanceof Error ? err.message : "Could not add the agreement.",
      );
    } finally {
      setAdding(false);
    }
  };

  if (!address) {
    return (
      <div className="rounded-2xl border border-dashed border-zinc-300 p-12 text-center dark:border-zinc-700">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
          Connect your wallet
        </h2>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Connect a wallet to load the on-chain agreements you are a party to.
        </p>
      </div>
    );
  }

  return (
    <div>
      {retentionLimited && (
        <div
          role="note"
          className="mb-6 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>
            RPC retention window: only agreements with events inside the RPC
            provider&apos;s retention window are discovered automatically.
            Older agreements can still be added by ID below.
          </p>
        </div>
      )}

      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap gap-4">
          <div
            role="group"
            aria-label="Filter agreements by status"
            className="flex flex-wrap gap-2"
          >
            {(["all", ...AGREEMENT_STATUSES] as const).map((status) => (
              <button
                key={status}
                type="button"
                aria-pressed={statusFilter === status}
                onClick={() => setStatusFilter(status)}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500",
                  statusFilter === status
                    ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200"
                    : "border-zinc-200 text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800",
                )}
              >
                {status === "all" ? "All statuses" : status}
              </button>
            ))}
          </div>
          <div
            role="group"
            aria-label="Filter agreements by role"
            className="flex flex-wrap gap-2"
          >
            {(["all", ...AGREEMENT_ROLES] as const).map((role) => (
              <button
                key={role}
                type="button"
                aria-pressed={roleFilter === role}
                onClick={() => setRoleFilter(role)}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-sm font-medium capitalize transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500",
                  roleFilter === role
                    ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200"
                    : "border-zinc-200 text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800",
                )}
              >
                {role === "all" ? "All roles" : role}
              </button>
            ))}
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => void load()}
          disabled={loading}
        >
          <RefreshCw
            className={cn("h-4 w-4", loading && "animate-spin")}
            aria-hidden
          />
          Refresh
        </Button>
      </div>

      <form
        onSubmit={handleAddById}
        className="mb-6 flex flex-wrap items-end gap-3"
      >
        <div>
          <label
            htmlFor="agreement-id-input"
            className="block text-xs font-medium text-zinc-600 dark:text-zinc-400"
          >
            Add agreement by ID
          </label>
          <input
            id="agreement-id-input"
            name="agreementId"
            inputMode="numeric"
            value={manualId}
            onChange={(event) => setManualId(event.target.value)}
            placeholder="e.g. 42"
            className="mt-1 w-48 rounded-lg border border-zinc-300 bg-transparent px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-zinc-700"
          />
        </div>
        <Button type="submit" variant="outline" disabled={adding || !manualId.trim()}>
          {adding ? "Checking…" : "Add"}
        </Button>
        {addError && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {addError}
          </p>
        )}
      </form>

      {loading ? (
        <div
          role="status"
          className="rounded-2xl border border-zinc-200 p-12 text-center text-sm text-zinc-500 dark:border-zinc-800"
        >
          Loading on-chain agreements…
        </div>
      ) : error ? (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center dark:border-red-900 dark:bg-red-950/40"
        >
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
          <Button
            type="button"
            variant="outline"
            className="mt-4"
            onClick={() => void load()}
          >
            Try again
          </Button>
        </div>
      ) : visibleAgreements.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 p-12 text-center dark:border-zinc-700">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
            No on-chain agreements found
          </h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            {agreements.length === 0
              ? "Agreements where you are the employer or an employee will appear here."
              : "Try a different status or role filter."}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-zinc-200 dark:border-zinc-800">
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">On-chain agreements</caption>
            <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
              <tr>
                <th scope="col" className="px-4 py-3">
                  Agreement
                </th>
                <th scope="col" className="px-4 py-3">
                  Role
                </th>
                <th scope="col" className="px-4 py-3">
                  Status
                </th>
                <th scope="col" className="px-4 py-3">
                  Progress
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Token
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {visibleAgreements.map((agreement) => (
                <tr
                  key={agreement.id}
                  className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
                >
                  <td className="px-4 py-3">
                    <div className="font-medium">#{agreement.id}</div>
                    <div className="text-xs text-zinc-500">
                      {agreement.mode}
                    </div>
                  </td>
                  <td className="px-4 py-3 capitalize">{agreement.role}</td>
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        "inline-flex rounded-full px-2.5 py-1 text-xs font-semibold",
                        STATUS_STYLES[agreement.status],
                      )}
                    >
                      {agreement.status}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="tabular-nums">
                      {agreement.paidAmount.toLocaleString()} /{" "}
                      {agreement.totalAmount.toLocaleString()}
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`Agreement ${agreement.id} payment progress`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={progressPercent(
                        agreement.paidAmount,
                        agreement.totalAmount,
                      )}
                      className="mt-1 h-1.5 w-32 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
                    >
                      <div
                        className="h-full rounded-full bg-blue-600"
                        style={{
                          width: `${progressPercent(
                            agreement.paidAmount,
                            agreement.totalAmount,
                          )}%`,
                        }}
                      />
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right font-medium">
                    {agreement.tokenSymbol}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
