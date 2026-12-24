"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowUpRight, HandCoins, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useWallet } from "@/context/wallet-context";
import { useCountdown } from "@/hooks/useCountdown";
import { addLocalNotification } from "@/lib/notifications-store";
import { createAccountScope } from "@/lib/realtime-registry";
import {
  getPayrollErrorMessage,
  loadClaims,
  proposePayrollClaim,
  submitClaim,
  type ClaimAgreement,
  type ClaimHistoryEntry,
  type ClaimsData,
} from "@/lib/soroban/claims";
import { formatCountdown, formatTokenAmount } from "@/lib/soroban/claim-math";
import { isMultisigApprovalRequired } from "@/lib/soroban/multisig";

function ClaimCountdown({
  nextClaimAt,
  activated,
  scheduleComplete,
}: {
  nextClaimAt: number | null;
  activated: boolean;
  scheduleComplete: boolean;
}) {
  const { secondsLeft, start } = useCountdown({
    onComplete: () => undefined,
  });

  useEffect(() => {
    if (nextClaimAt === null) return;
    start(Math.ceil((nextClaimAt * 1_000 - Date.now()) / 1_000));
  }, [nextClaimAt, start]);

  if (!activated) return <span>Starts after activation</span>;
  if (scheduleComplete) return <span>Schedule complete</span>;
  if (nextClaimAt === null) return <span>Awaiting next period</span>;
  if (secondsLeft === 0) return <span>Next period is available now</span>;
  return <span>Next period in {formatCountdown(secondsLeft)}</span>;
}

function ClaimAgreementCard({
  agreement,
  busy,
  onClaim,
}: {
  agreement: ClaimAgreement;
  busy: boolean;
  onClaim: (agreement: ClaimAgreement) => void;
}) {
  const eligible =
    agreement.claimablePeriods > 0 && agreement.blockedReason === null;
  const reason =
    agreement.blockedReason ??
    (agreement.claimablePeriods === 0
      ? agreement.totalPeriods !== null &&
        agreement.claimedPeriods >= agreement.totalPeriods
        ? "All payment periods have been claimed."
        : "No payment periods are available to claim yet."
      : null);

  return (
    <article className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              Agreement #{agreement.id}
            </h2>
            <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {agreement.mode}
            </span>
          </div>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {agreement.status}
            <span aria-hidden="true"> · </span>
            <span className="font-mono">
              {agreement.tokenAddress.slice(0, 6)}…
              {agreement.tokenAddress.slice(-5)}
            </span>
          </p>
        </div>
        <Button
          type="button"
          disabled={!eligible || busy}
          onClick={() => onClaim(agreement)}
        >
          <HandCoins aria-hidden />
          {busy ? "Claiming…" : "Claim"}
        </Button>
      </div>

      <dl className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Claimable now
          </dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-white">
            {formatTokenAmount(agreement.claimableAmount, agreement.tokenDecimals)}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Periods
          </dt>
          <dd className="mt-1 text-sm text-zinc-800 dark:text-zinc-200">
            {agreement.elapsedPeriods} elapsed · {agreement.claimedPeriods} claimed
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Available to claim
          </dt>
          <dd className="mt-1 text-sm text-zinc-800 dark:text-zinc-200">
            {agreement.claimablePeriods}{" "}
            {agreement.claimablePeriods === 1 ? "period" : "periods"}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            Next payout
          </dt>
          <dd className="mt-1 text-sm text-zinc-800 dark:text-zinc-200">
            <ClaimCountdown
              nextClaimAt={agreement.nextClaimAt}
              activated={agreement.activatedAt !== null}
              scheduleComplete={
                agreement.totalPeriods !== null &&
                agreement.elapsedPeriods >= agreement.totalPeriods
              }
            />
          </dd>
        </div>
      </dl>

      {reason && (
        <p
          className="mt-4 flex items-start gap-2 text-sm text-amber-700 dark:text-amber-300"
          role="status"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {reason}
        </p>
      )}
    </article>
  );
}

function ClaimHistory({
  entries,
  agreements,
  networkId,
}: {
  entries: ClaimHistoryEntry[];
  agreements: ClaimAgreement[];
  networkId: string;
}) {
  const decimalsByAgreement = useMemo(
    () => new Map(agreements.map((agreement) => [agreement.id, agreement.tokenDecimals])),
    [agreements],
  );

  return (
    <section className="mt-10">
      <h2 className="text-xl font-semibold text-zinc-900 dark:text-white">
        Claim history
      </h2>
      {entries.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-500 dark:text-zinc-400">
          Confirmed payroll claims will appear here.
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-zinc-200 rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {entries.map((entry) => {
            const decimals = decimalsByAgreement.get(entry.agreementId);
            const amount =
              decimals === undefined
                ? `${entry.amount.toString()} base units`
                : formatTokenAmount(entry.amount, decimals);
            const date = new Date(entry.timestamp);
            const formattedDate = Number.isNaN(date.getTime())
              ? `Ledger ${entry.ledger}`
              : date.toLocaleString();
            return (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div>
                  <p className="font-medium text-zinc-900 dark:text-white">
                    Agreement #{entry.agreementId}
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {formattedDate} · Ledger {entry.ledger}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-medium tabular-nums">{amount}</span>
                  <a
                    href={`https://stellar.expert/explorer/${networkId === "stellar" ? "public" : networkId}/tx/${entry.transactionHash}`}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`View claim transaction ${entry.transactionHash}`}
                    className="rounded p-1 text-zinc-500 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:text-white"
                  >
                    <ArrowUpRight className="h-4 w-4" aria-hidden />
                  </a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default function ClaimsPage() {
  const { address, network } = useWallet();
  const [claims, setClaims] = useState<ClaimsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [multisigRequired, setMultisigRequired] = useState(false);
  const [multisigAgreement, setMultisigAgreement] =
    useState<ClaimAgreement | null>(null);
  const [busyAgreement, setBusyAgreement] = useState<string | null>(null);
  const [claimingAll, setClaimingAll] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  useEffect(() => {
    if (!address) {
      setClaims(null);
      setLoadError(null);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    setLoadError(null);
    loadClaims(address, network)
      .then((data) => {
        if (active) setClaims(data);
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadError(
            error instanceof Error ? error.message : "Could not load claims.",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [address, network, refreshKey]);

  const claimableAgreements = useMemo(
    () =>
      claims?.agreements.filter(
        (agreement) =>
          agreement.claimablePeriods > 0 && agreement.blockedReason === null,
      ) ?? [],
    [claims],
  );

  const claimAgreement = useCallback(
    async (agreement: ClaimAgreement, batchPayroll = false) => {
      if (!address) return;
      setBusyAgreement(agreement.id);
      setActionError(null);
      setMultisigRequired(false);
      setMultisigAgreement(null);
      try {
        const transactionHash = await submitClaim({
          address,
          network,
          agreementId: agreement.id,
          batchPayroll,
        });
        addLocalNotification(
          {
            id: `claim-${transactionHash}`,
            title: "Claim confirmed",
            message: `Your claim for agreement #${agreement.id} was confirmed on Stellar.`,
            category: "payments",
            read: false,
            timestamp: new Date().toISOString(),
          },
          createAccountScope(network.id, address),
        );
        toast.success(`Claim confirmed for agreement #${agreement.id}.`);
        refresh();
      } catch (error) {
        const message = getPayrollErrorMessage(error);
        setActionError(message);
        const requiresMultisig = isMultisigApprovalRequired(error);
        setMultisigRequired(requiresMultisig);
        setMultisigAgreement(requiresMultisig ? agreement : null);
        toast.error(message);
      } finally {
        setBusyAgreement(null);
      }
    },
    [address, network, refresh],
  );

  const proposeClaim = async () => {
    if (!address || !multisigAgreement || busyAgreement) return;
    setBusyAgreement(multisigAgreement.id);
    setActionError(null);
    try {
      const transactionHash = await proposePayrollClaim({
        address,
        network,
        agreementId: multisigAgreement.id,
      });
      setActionError(
        `Payroll claim proposal confirmed on Stellar (${transactionHash}).`,
      );
      setMultisigRequired(false);
      setMultisigAgreement(null);
      toast.success("Payroll claim proposal submitted.");
      refresh();
    } catch (error) {
      const message = getPayrollErrorMessage(error);
      setActionError(message);
      toast.error(message);
    } finally {
      setBusyAgreement(null);
    }
  };

  const claimAll = async () => {
    if (claimableAgreements.length === 0 || claimingAll) return;
    setClaimingAll(true);
    setActionError(null);
    try {
      for (const agreement of claimableAgreements) {
        await claimAgreement(agreement, agreement.mode === "Payroll");
      }
    } finally {
      setClaimingAll(false);
      refresh();
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-zinc-900 dark:text-white">
            Claims
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
            Review elapsed payroll and escrow periods, then claim available
            payouts to your connected wallet.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={refresh}
          disabled={loading || !address}
        >
          <RefreshCw aria-hidden />
          Refresh
        </Button>
      </div>

      {!address ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 p-10 text-center dark:border-zinc-700">
          <HandCoins className="mx-auto h-9 w-9 text-zinc-400" aria-hidden />
          <h2 className="mt-3 text-lg font-semibold text-zinc-900 dark:text-white">
            Connect a wallet to view claims
          </h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Only agreements associated with your connected public address are
            shown here.
          </p>
        </div>
      ) : (
        <>
          {loadError && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
            >
              {loadError}
            </div>
          )}
          {actionError && (
            <div
              role="alert"
              className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
            >
              {actionError}
              {multisigRequired && (
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  {multisigAgreement?.mode === "Payroll" && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busyAgreement !== null}
                      onClick={() => void proposeClaim()}
                    >
                      {busyAgreement === multisigAgreement.id
                        ? "Submitting proposal…"
                        : "Propose payroll claim"}
                    </Button>
                  )}
                  <Link
                    href="/approvals?tab=on-chain"
                    className="font-medium underline underline-offset-2"
                  >
                    Open the on-chain approvals queue
                  </Link>
                </div>
              )}
            </div>
          )}
          {claims && claims.oldestAvailableLedger > claims.historyStartLedger && (
            <p className="mb-5 text-xs text-amber-700 dark:text-amber-300">
              This RPC endpoint only retains event history from ledger{" "}
              {claims.oldestAvailableLedger}. Use an archival Soroban RPC
              endpoint to discover older agreements and claims.
            </p>
          )}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold text-zinc-900 dark:text-white">
              Agreements
            </h2>
            <Button
              type="button"
              onClick={claimAll}
              disabled={
                loading ||
                claimingAll ||
                claimableAgreements.length === 0
              }
            >
              {claimingAll ? "Claiming available payouts…" : "Claim all"}
            </Button>
          </div>
          {loading && (
            <p role="status" className="py-8 text-center text-sm text-zinc-500">
              Loading on-chain agreements…
            </p>
          )}
          {!loading && !loadError && claims?.agreements.length === 0 && (
            <div className="rounded-2xl border border-dashed border-zinc-300 p-10 text-center dark:border-zinc-700">
              <h3 className="font-semibold text-zinc-900 dark:text-white">
                No agreements found
              </h3>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                No active payroll or time-based escrow agreements were found
                for this address.
              </p>
            </div>
          )}
          <div className="space-y-4">
            {claims?.agreements.map((agreement) => (
              <ClaimAgreementCard
                key={agreement.id}
                agreement={agreement}
                busy={claimingAll || busyAgreement === agreement.id}
                onClaim={(item) => void claimAgreement(item)}
              />
            ))}
          </div>
          {claims && (
            <ClaimHistory
              entries={claims.history}
              agreements={claims.agreements}
              networkId={network.id}
            />
          )}
        </>
      )}
    </div>
  );
}
