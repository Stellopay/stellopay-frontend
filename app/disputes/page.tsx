"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Scale } from "lucide-react";
import { toast } from "sonner";
import { useWallet, formatAddress } from "@/context/wallet-context";
import {
  DEFAULT_TOKEN_DECIMALS,
  formatBigIntAmount,
  getRemainingEscrowBalance,
} from "@/lib/soroban/dispute-split";
import {
  filterRaisedDisputesForAddress,
  getArbiter,
  isArbiterAddress,
  type Agreement,
} from "@/lib/soroban/stello-pay-contract";
import type { SorobanClient, SorobanNetworkId } from "@/lib/soroban/client";
import { DisputeBanner } from "./components/dispute-banner";
import { ResolveDisputeForm } from "./components/resolve-dispute-form";

export interface DisputesPageProps {
  /** Optional initial agreements (used by tests or server-hydrated views). */
  initialAgreements?: Agreement[];
  /** Optional pre-resolved arbiter address (bypasses getArbiter RPC if provided). */
  initialArbiter?: string | null;
  /** Optional Soroban client override for RPC calls. */
  client?: SorobanClient;
}

export default function DisputesPage({
  initialAgreements = [],
  initialArbiter,
  client,
}: DisputesPageProps = {}) {
  const { address, network } = useWallet();
  const networkId = (network?.id ?? "testnet") as SorobanNetworkId;

  const [agreements, setAgreements] = useState<Agreement[]>(initialAgreements);
  const [arbiterAddress, setArbiterAddress] = useState<string | null>(
    initialArbiter ?? null,
  );
  const [isLoadingArbiter, setIsLoadingArbiter] = useState<boolean>(
    initialArbiter === undefined,
  );

  useEffect(() => {
    if (initialArbiter !== undefined) {
      setArbiterAddress(initialArbiter);
      setIsLoadingArbiter(false);
      return;
    }

    let cancelled = false;
    setIsLoadingArbiter(true);
    getArbiter({ networkId, client })
      .then((resolved) => {
        if (!cancelled) {
          setArbiterAddress(resolved);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setArbiterAddress(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingArbiter(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialArbiter, networkId, client]);

  const raisedDisputes = useMemo(
    () => filterRaisedDisputesForAddress(agreements, address, arbiterAddress),
    [agreements, address, arbiterAddress],
  );

  const callerIsArbiter = isArbiterAddress(address, arbiterAddress);

  const handleResolved = useCallback((agreementId: string) => {
    setAgreements((current) =>
      current.map((item) =>
        item.id === agreementId
          ? {
              ...item,
              dispute_status: "Resolved",
              status: "Completed",
              dispute_resolved_at: Math.floor(Date.now() / 1000),
            }
          : item,
      ),
    );
    toast.success(`Dispute on ${agreementId} resolved.`);
  }, []);

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-zinc-900 dark:text-white">
            Disputes
          </h1>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            Review active escrow disputes involving your account or resolve
            disputed agreements as the configured arbiter.
          </p>
        </div>

        {callerIsArbiter && (
          <span
            data-testid="arbiter-role-badge"
            className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100 px-3 py-1 text-xs font-semibold text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200"
          >
            <Scale className="h-3.5 w-3.5" aria-hidden="true" />
            Configured Arbiter
          </span>
        )}
      </div>

      {!address ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 p-10 text-center dark:border-zinc-700">
          <Scale className="mx-auto h-10 w-10 text-zinc-400" aria-hidden="true" />
          <h2 className="mt-4 text-lg font-semibold text-zinc-900 dark:text-white">
            Connect your wallet
          </h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Connect a Stellar wallet to view disputes involving your address or
            act as the configured arbiter.
          </p>
        </div>
      ) : isLoadingArbiter ? (
        <div
          role="status"
          className="rounded-2xl border border-zinc-200 p-8 text-center text-sm text-zinc-500 dark:border-zinc-800"
        >
          Loading dispute queue...
        </div>
      ) : raisedDisputes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 p-10 text-center dark:border-zinc-700">
          <Scale className="mx-auto h-10 w-10 text-zinc-400" aria-hidden="true" />
          <h2 className="mt-4 text-lg font-semibold text-zinc-900 dark:text-white">
            No active disputes
          </h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            There are no agreements with a raised dispute for your connected
            address.
          </p>
        </div>
      ) : (
        <ul className="space-y-6" aria-label="Raised disputes">
          {raisedDisputes.map((agreement) => {
            const decimals = agreement.tokenDecimals ?? DEFAULT_TOKEN_DECIMALS;
            const remaining = getRemainingEscrowBalance(
              agreement.total_amount,
              agreement.paid_amount,
            );

            return (
              <li
                key={agreement.id}
                data-testid={`dispute-card-${agreement.id}`}
                className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-950"
              >
                <DisputeBanner
                  agreementId={agreement.id}
                  disputeStatus={agreement.dispute_status}
                  disputeRaisedAt={agreement.dispute_raised_at}
                  className="mb-4"
                />

                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                      {agreement.title ?? `Agreement ${agreement.id}`}
                    </h2>
                    <p className="mt-0.5 font-mono text-xs text-zinc-500">
                      ID: {agreement.id}
                    </p>
                  </div>

                  <div className="text-right text-sm">
                    <div className="text-xs text-zinc-500">Remaining escrow</div>
                    <div className="font-mono font-semibold text-zinc-900 dark:text-white">
                      {formatBigIntAmount(remaining, decimals)} {agreement.token}
                    </div>
                  </div>
                </div>

                <dl className="mt-4 grid gap-3 border-t border-zinc-100 pt-4 text-xs sm:grid-cols-3 dark:border-zinc-800">
                  <div>
                    <dt className="text-zinc-500">Employer</dt>
                    <dd className="mt-0.5 font-mono text-zinc-900 dark:text-zinc-200">
                      {formatAddress(agreement.employer)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Contributor</dt>
                    <dd className="mt-0.5 font-mono text-zinc-900 dark:text-zinc-200">
                      {formatAddress(agreement.contributor)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-zinc-500">Total / Paid</dt>
                    <dd className="mt-0.5 font-mono text-zinc-900 dark:text-zinc-200">
                      {formatBigIntAmount(agreement.total_amount, decimals)} /{" "}
                      {formatBigIntAmount(agreement.paid_amount, decimals)}{" "}
                      {agreement.token}
                    </dd>
                  </div>
                </dl>

                <ResolveDisputeForm
                  agreement={agreement}
                  connectedAddress={address}
                  arbiterAddress={arbiterAddress}
                  networkId={networkId}
                  client={client}
                  onResolved={handleResolved}
                />
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}
