"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertCircle, ArrowLeft, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useWallet } from "@/context/wallet-context";
import { loadContracts, transitionContract } from "@/lib/contracts-store";
import { getContractActions } from "@/lib/contracts-state";
import { createAccountScope } from "@/lib/realtime-registry";
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import {
  cancelAgreement,
  getAgreement,
  normalizeSorobanErrorMessage,
  pauseAgreement,
  resumeAgreement,
  type Agreement,
  type AgreementStatus,
  type SorobanCallContext,
} from "@/lib/soroban/stello-pay-contract";
import type { Contract, ContractStatus } from "@/types/contract";
import { formatMinorUnits } from "@/utils/moneyUtils";
import { truncateStellarAddress } from "@/utils/stellarAddress";
import { cn } from "@/utils/commonUtils";
import {
  ContractActionDialog,
  type ContractDialogAction,
} from "../components/contract-action-dialog";
import { GracePeriodPanel } from "../components/grace-period-panel";

const STATUS_LABELS: Record<ContractStatus, string> = {
  draft: "Draft",
  active: "Active",
  paused: "Paused",
  completed: "Completed",
  cancelled: "Cancelled",
};

const STATUS_STYLES: Record<ContractStatus, string> = {
  draft: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
  active: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200",
  paused: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  completed:
    "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200",
  cancelled: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
};

function mapAgreementStatus(status: AgreementStatus): ContractStatus {
  switch (status) {
    case "Created":
      return "draft";
    case "Active":
    case "Disputed":
      return "active";
    case "Paused":
      return "paused";
    case "Cancelled":
      return "cancelled";
    case "Completed":
      return "completed";
  }
}

function getLifecycleActions(status: ContractStatus): ContractDialogAction[] {
  if (status === "active") return ["pause", "cancel"];
  if (status === "paused") return ["resume", "cancel"];
  if (status === "draft") return ["cancel"];
  return [];
}

export default function ContractDetailPage() {
  const params = useParams<{ id: string }>();
  const routeId = decodeURIComponent(String(params?.id ?? ""));
  const { address, network } = useWallet();
  const account = createAccountScope(network.id, address);

  const [localContract, setLocalContract] = useState<Contract | null>(null);
  const [agreement, setAgreement] = useState<Agreement | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refreshLocal = useCallback(() => {
    setLocalContract(
      loadContracts(account).find(
        (contract) =>
          contract.id === routeId ||
          contract.onChainAgreementId === routeId,
      ) ?? null,
    );
  }, [account, routeId]);

  useEffect(() => {
    refreshLocal();
  }, [refreshLocal]);

  const agreementId =
    localContract?.onChainAgreementId ??
    (/^\d+$/.test(routeId) ? routeId : null);

  const makeContext = useCallback((): SorobanCallContext => {
    if (!address) throw new Error("Connect a Stellar wallet first.");
    return {
      network: { id: network.id, passphrase: network.passphrase },
      sourceAddress: address,
      signTransaction: (xdr: string, passphrase: string) =>
        signFreighterTransaction(xdr, passphrase, address),
    };
  }, [address, network.id, network.passphrase]);

  const loadChainAgreement = useCallback(async () => {
    if (!agreementId || !address) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const loaded = await getAgreement(makeContext(), agreementId);
      setAgreement(loaded);
    } catch (error) {
      setLoadError(
        error instanceof Error
          ? normalizeSorobanErrorMessage(error.message)
          : "Failed to load agreement from chain.",
      );
    } finally {
      setIsLoading(false);
    }
  }, [address, agreementId, makeContext]);

  useEffect(() => {
    if (!agreementId || !address) {
      setAgreement(null);
      return;
    }
    void loadChainAgreement();
  }, [address, agreementId, loadChainAgreement]);

  const status: ContractStatus | null = agreement
    ? mapAgreementStatus(agreement.status)
    : localContract?.status ?? null;

  const employerAddress = useMemo(() => {
    if (agreement?.employer) return agreement.employer;
    const client = localContract?.parties.find(
      (party) => party.role === "client",
    );
    return client?.address;
  }, [agreement?.employer, localContract?.parties]);

  const isEmployer = useMemo(() => {
    if (!address) return false;
    if (!employerAddress) return true;
    return (
      address.trim().toUpperCase() === employerAddress.trim().toUpperCase()
    );
  }, [address, employerAddress]);

  async function handleOnChainAction(action: ContractDialogAction) {
    if (!agreementId) return;
    try {
      const context = makeContext();
      if (action === "pause") {
        await pauseAgreement(context, agreementId);
        toast.success("Agreement paused.");
      } else if (action === "resume") {
        await resumeAgreement(context, agreementId);
        toast.success("Agreement resumed.");
      } else if (action === "cancel") {
        await cancelAgreement(context, agreementId);
        toast.success("Agreement cancelled. Grace period started.");
      } else {
        return;
      }
      const loaded = await getAgreement(context, agreementId);
      setAgreement(loaded);
    } catch (error) {
      const message =
        error instanceof Error
          ? normalizeSorobanErrorMessage(error.message)
          : "Agreement update failed.";
      toast.error(message);
      throw new Error(message);
    }
  }

  async function handleLocalAction(action: ContractDialogAction) {
    if (!localContract || action === "finalize") return;
    try {
      const updated = transitionContract(account, localContract.id, action);
      setLocalContract(updated);
      toast.success(`Contract marked as ${action === "activate" ? "active" : action === "complete" ? "completed" : action === "pause" ? "paused" : action === "resume" ? "active" : "cancelled"}.`);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Update failed.";
      toast.error(message);
      throw new Error(message);
    }
  }

  const actions: ContractDialogAction[] = agreementId
    ? agreement
      ? getLifecycleActions(status ?? "draft")
      : []
    : localContract
      ? [...getContractActions(localContract.status)]
      : [];

  const notFound = !localContract && !agreementId;

  if (notFound) {
    return (
      <main className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="rounded-2xl border border-dashed border-zinc-300 p-12 text-center dark:border-zinc-700">
          <FileText className="mx-auto h-10 w-10 text-zinc-400" aria-hidden />
          <h1 className="mt-4 text-lg font-semibold text-zinc-900 dark:text-white">
            Contract not found
          </h1>
          <Button asChild className="mt-6">
            <Link href="/contracts">Back to contracts</Link>
          </Button>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-10 sm:px-6 lg:px-8">
      <div className="space-y-2">
        <Link
          href="/contracts"
          className="inline-flex items-center gap-1 text-sm text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Back to contracts
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold text-zinc-900 dark:text-white">
              {localContract?.title ?? `Agreement #${agreementId ?? routeId}`}
            </h1>
            {agreementId && (
              <p className="mt-1 font-mono text-xs text-zinc-500">
                On-chain agreement #{agreementId}
              </p>
            )}
          </div>
          {status && (
            <span
              className={cn(
                "inline-flex rounded-full px-3 py-1 text-xs font-semibold",
                STATUS_STYLES[status],
              )}
            >
              {STATUS_LABELS[status]}
            </span>
          )}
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

      {isLoading && (
        <p className="flex items-center gap-2 text-sm text-zinc-500">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Loading agreement from chain...
        </p>
      )}

      {loadError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div className="flex-1">
            <p>{loadError}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void loadChainAgreement()}
            >
              Retry
            </Button>
          </div>
        </div>
      )}

      {agreementId && agreement && !isEmployer && (
        <div
          role="status"
          className="rounded-xl border border-blue-300 bg-blue-50 p-4 text-sm text-blue-950 dark:border-blue-500/40 dark:bg-blue-950/30 dark:text-blue-200"
        >
          You are viewing this agreement as a contributor. Only the employer can
          pause, resume, cancel, extend or finalize it.
        </div>
      )}

      <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
        <CardHeader>
          <CardTitle className="text-lg text-zinc-900 dark:text-white">
            {agreementId ? "On-chain agreement" : "Contract details"}
          </CardTitle>
          <CardDescription>
            {agreementId
              ? "Lifecycle state is read from the StelloPay contract."
              : "This contract is stored in this browser for the connected account."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {agreement ? (
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Employer
                </dt>
                <dd className="mt-1 font-mono text-xs" title={agreement.employer}>
                  {truncateStellarAddress(agreement.employer, 8, 8)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Token
                </dt>
                <dd className="mt-1 font-mono text-xs" title={agreement.token}>
                  {truncateStellarAddress(agreement.token, 8, 8)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Mode
                </dt>
                <dd className="mt-1">{agreement.mode}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                  Grace period
                </dt>
                <dd className="mt-1">{agreement.gracePeriodSeconds} seconds</dd>
              </div>
            </dl>
          ) : localContract ? (
            <>
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                    Parties
                  </dt>
                  <dd className="mt-1">
                    {localContract.parties
                      .map((party) => party.name)
                      .join(" / ")}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                    Total
                  </dt>
                  <dd className="mt-1 tabular-nums">
                    {localContract.currency}{" "}
                    {formatMinorUnits(localContract.totalAmountMinorUnits)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                    Milestones
                  </dt>
                  <dd className="mt-1">{localContract.milestones.length}</dd>
                </div>
                <div>
                  <dt className="text-xs font-medium uppercase tracking-wide text-zinc-500">
                    Created
                  </dt>
                  <dd className="mt-1">
                    {new Date(localContract.createdAt).toLocaleDateString()}
                  </dd>
                </div>
              </dl>
              {localContract.description && (
                <p className="text-sm text-zinc-600 dark:text-zinc-400">
                  {localContract.description}
                </p>
              )}
            </>
          ) : null}

          {actions.length > 0 && (
            <div className="flex flex-wrap gap-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
              {actions.map((action) => (
                <ContractActionDialog
                  key={action}
                  contract={
                    localContract ?? {
                      id: agreementId ?? routeId,
                      status: status ?? "draft",
                    }
                  }
                  action={action}
                  disabled={!address || (Boolean(agreementId) && !isEmployer)}
                  onConfirm={() =>
                    agreementId
                      ? handleOnChainAction(action)
                      : handleLocalAction(action)
                  }
                />
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {agreementId && status === "cancelled" && (
        <GracePeriodPanel
          agreementId={agreementId}
          gracePeriodSeconds={
            agreement?.gracePeriodSeconds ??
            localContract?.gracePeriodSeconds ??
            0
          }
          employerAddress={employerAddress}
          onChanged={loadChainAgreement}
        />
      )}
    </main>
  );
}
