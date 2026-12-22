"use client";

import { useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWallet } from "@/context/wallet-context";
import { createAccountScope } from "@/lib/realtime-registry";
import { cn } from "@/utils/commonUtils";
import { ContractActionDialog } from "./components/contract-action-dialog";
import { DisputeBanner } from "@/app/disputes/components/dispute-banner";
import { RaiseDisputeDialog } from "@/app/disputes/components/raise-dispute-dialog";
import type { SorobanNetworkId } from "@/lib/soroban/client";
import { DraftsContractsTab } from "./components/drafts-contracts-tab";
import { OnChainAgreementsTab } from "./components/onchain-agreements-tab";

type ContractsTab = "onchain" | "drafts";

const TABS: Array<{ id: ContractsTab; label: string }> = [
  { id: "onchain", label: "On-chain agreements" },
  { id: "drafts", label: "Drafts" },
];
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import {
  cancelAgreement,
  getAgreement,
  normalizeSorobanErrorMessage,
  pauseAgreement,
  resumeAgreement,
  type AgreementStatus,
  type SorobanCallContext,
} from "@/lib/soroban/stello-pay-contract";
import type { Contract, ContractAction, ContractStatus } from "@/types/contract";
import { formatMinorUnits } from "@/utils/moneyUtils";
import { cn } from "@/utils/commonUtils";
import {
  ContractActionDialog,
  type ContractDialogAction,
} from "./components/contract-action-dialog";
import { ContractActionDialog } from "./components/contract-action-dialog";
import { useContractWriteGuard } from "@/hooks/useContractWriteGuard";

const STATUS_FILTERS: Array<"all" | ContractStatus> = [
  "all",
  "draft",
  "active",
  "paused",
  "completed",
  "cancelled",
];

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

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
}

function getOnChainRowActions(status: ContractStatus): ContractDialogAction[] {
  if (status === "active") return ["pause", "cancel"];
  if (status === "paused") return ["resume", "cancel"];
  if (status === "draft") return ["cancel"];
  return [];
}

function resolveOnChainAgreementId(contract: Contract): string | null {
  if (contract.onChainAgreementId) return contract.onChainAgreementId;
  return /^\d+$/.test(contract.id) ? contract.id : null;
}

export default function ContractsPage() {
  const { address, network } = useWallet();
  const writeGuard = useContractWriteGuard();
  const account = createAccountScope(network.id, address);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [disputedIds, setDisputedIds] = useState<Record<string, number>>({});
  const [chainStatuses, setChainStatuses] = useState<
    Record<string, ContractStatus>
  >({});
  const [statusFilter, setStatusFilter] = useState<"all" | ContractStatus>(
    "all",
  );

  const refresh = useCallback(() => {
    setContracts(loadContracts(account));
  }, [account]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const makeContext = useCallback((): SorobanCallContext => {
    if (!address) throw new Error("Connect a Stellar wallet first.");
    return {
      network: { id: network.id, passphrase: network.passphrase },
      sourceAddress: address,
      signTransaction: (xdr: string, passphrase: string) =>
        signFreighterTransaction(xdr, passphrase, address),
    };
  }, [address, network.id, network.passphrase]);

  const loadChainStatus = useCallback(
    async (agreementId: string): Promise<ContractStatus | null> => {
      if (!address) return null;
      const agreement = await getAgreement(makeContext(), agreementId);
      return agreement ? mapAgreementStatus(agreement.status) : null;
    },
    [address, makeContext],
  );

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    const onChainContracts = contracts.flatMap((contract) => {
      const agreementId = resolveOnChainAgreementId(contract);
      return agreementId ? [{ contract, agreementId }] : [];
    });
    if (onChainContracts.length === 0) return;
    const load = async () => {
      const entries = await Promise.all(
        onChainContracts.map(async ({ contract, agreementId }) => {
          try {
            const status = await loadChainStatus(agreementId);
            return status ? ([contract.id, status] as const) : null;
          } catch {
            return null;
          }
        }),
      );
      if (cancelled) return;
      setChainStatuses((previous) => {
        const next = { ...previous };
        for (const entry of entries) {
          if (entry) next[entry[0]] = entry[1];
        }
        return next;
      });
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [address, contracts, loadChainStatus]);

  const contractsWithStatus = useMemo(
    () =>
      contracts.map((contract) => ({
        contract,
        onChainAgreementId: resolveOnChainAgreementId(contract),
        status: resolveOnChainAgreementId(contract)
          ? (chainStatuses[contract.id] ?? contract.status)
          : contract.status,
      })),
    [contracts, chainStatuses],
  );

  const counts = useMemo(() => {
    const result: Record<"all" | ContractStatus, number> = {
      all: contractsWithStatus.length,
      draft: 0,
      active: 0,
      paused: 0,
      completed: 0,
      cancelled: 0,
    };
    for (const item of contractsWithStatus) result[item.status] += 1;
    return result;
  }, [contractsWithStatus]);

  const visibleContracts = useMemo(
    () =>
      statusFilter === "all"
        ? contractsWithStatus
        : contractsWithStatus.filter((item) => item.status === statusFilter),
    [contractsWithStatus, statusFilter],
  );

  const handleAction = async (
    contract: Contract,
    action: ContractDialogAction,
  ) => {
  const handleAction = (contract: Contract, action: ContractAction) => {
    if (writeGuard.disabled) {
      toast.error(writeGuard.reason ?? "Contract writes are disabled.");
      return;
    }
    try {
      const onChainAgreementId = resolveOnChainAgreementId(contract);
      if (
        onChainAgreementId &&
        (action === "pause" || action === "resume" || action === "cancel")
      ) {
        const context = makeContext();
        if (action === "pause") {
          await pauseAgreement(context, onChainAgreementId);
        } else if (action === "resume") {
          await resumeAgreement(context, onChainAgreementId);
        } else {
          await cancelAgreement(context, onChainAgreementId);
        }
        const status = await loadChainStatus(onChainAgreementId);
        if (status) {
          setChainStatuses((previous) => ({
            ...previous,
            [contract.id]: status,
          }));
        }
        toast.success(`Agreement ${CONTRACT_ACTION_PAST[action]}.`);
        return;
      }
      if (action === "finalize") return;
      transitionContract(account, contract.id, action);
      refresh();
      toast.success(`Contract marked as ${CONTRACT_ACTION_PAST[action]}.`);
    } catch (error) {
      const message =
        error instanceof Error
          ? normalizeSorobanErrorMessage(error.message)
          : "Update failed.";
      toast.error(message);
      throw new Error(message);
    }
  };
  const [tab, setTab] = useState<ContractsTab>("onchain");

  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-zinc-900 dark:text-white">
            Contracts
          </h1>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            Track your on-chain agreements and manage local escrow drafts.
          </p>
        </div>
        {writeGuard.disabled ? (
          <Button disabled title={writeGuard.reason ?? undefined}>
            <Plus aria-hidden />
            New contract
          </Button>
        ) : (
          <Button asChild>
            <Link href="/contracts/new">
              <Plus aria-hidden />
              New contract
            </Link>
          </Button>
        )}
      </div>

      <div
        role="tablist"
        aria-label="Contracts views"
        className="mb-6 flex gap-1 border-b border-zinc-200 dark:border-zinc-800"
      >
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`contracts-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`contracts-panel-${item.id}`}
            onClick={() => setTab(item.id)}
            className={cn(
              "-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500",
              tab === item.id
                ? "border-blue-600 text-blue-700 dark:text-blue-300"
                : "border-transparent text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100",
            )}
          >
            {item.label}
            {status === "all" ? "all" : STATUS_LABELS[status]} ({counts[status]})
          </button>
        ))}
      </div>

      {visibleContracts.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 p-12 text-center dark:border-zinc-700">
          <FileText className="mx-auto h-10 w-10 text-zinc-400" aria-hidden />
          <h2 className="mt-4 text-lg font-semibold text-zinc-900 dark:text-white">
            No contracts found
          </h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            {contracts.length === 0
              ? "Create your first escrow contract to get started."
              : "Try a different status filter."}
          </p>
          {contracts.length === 0 && (
            writeGuard.disabled ? (
              <Button
                disabled
                title={writeGuard.reason ?? undefined}
                className="mt-6"
              >
                Create contract
              </Button>
            ) : (
              <Button asChild className="mt-6">
                <Link href="/contracts/new">Create contract</Link>
              </Button>
            )
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-zinc-200 dark:border-zinc-800">
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">Escrow contracts</caption>
            <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
              <tr>
                <th scope="col" className="px-4 py-3">
                  Contract
                </th>
                <th scope="col" className="px-4 py-3">
                  Parties
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Total
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Milestones
                </th>
                <th scope="col" className="px-4 py-3">
                  Status
                </th>
                <th scope="col" className="px-4 py-3">
                  Created
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {visibleContracts.map((contract) => (
                <tr
                  key={contract.id}
                  className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
                >
                  <td className="px-4 py-3">
                    <div className="font-medium">{contract.title}</div>
                    <div className="max-w-[12rem] truncate text-xs text-zinc-500">
                      {contract.id}
                    </div>
                    {disputedIds[contract.id] !== undefined && (
                      <DisputeBanner
                        agreementId={contract.id}
                        disputeStatus="Raised"
                        disputeRaisedAt={disputedIds[contract.id]}
                        compact
                        showDisputesLink
                        className="mt-2"
                      />
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium">
                      {contract.parties.map((party) => party.name).join(" / ")}
                    </div>
                    <div className="text-xs text-zinc-500">
                      {contract.releaseCondition.replace(/_/g, " ")}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {contract.currency}{" "}
                    {formatMinorUnits(contract.totalAmountMinorUnits)}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {contract.milestones.length}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        "inline-flex rounded-full px-2.5 py-1 text-xs font-semibold capitalize",
                        STATUS_STYLES[contract.status],
                      )}
                    >
                      {contract.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                    {formatDate(contract.createdAt)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap justify-end gap-2">
                      {getContractActions(contract.status).map((action) => (
                        <ContractActionDialog
                          key={action}
                          contract={contract}
                          action={action}
                          onConfirm={() => handleAction(contract, action)}
                          disabled={writeGuard.disabled}
                          disabledReason={writeGuard.reason ?? undefined}
                        />
                      ))}
                      {contract.status === "active" &&
                        disputedIds[contract.id] === undefined && (
                          <RaiseDisputeDialog
                            agreement={{
                              id: contract.id,
                              title: contract.title,
                              employer:
                                contract.parties.find((p) => p.role === "client")
                                  ?.address ?? "",
                              contributor:
                                contract.parties.find(
                                  (p) => p.role === "contractor",
                                )?.address ?? "",
                              status: "Active",
                              dispute_status: "None",
                            }}
                            callerAddress={address}
                            networkId={network.id as SorobanNetworkId}
                            onDisputeRaised={(id) => {
                              setDisputedIds((prev) => ({
                                ...prev,
                                [id]: Math.floor(Date.now() / 1000),
                              }));
                              toast.success("Dispute raised on-chain.");
                            }}
                          />
                        )}
                      {getContractActions(contract.status).length === 0 && (
                        <span className="text-xs text-zinc-500">Final state</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {visibleContracts.map(
                ({ contract, status, onChainAgreementId }) => {
                  const actions = onChainAgreementId
                    ? getOnChainRowActions(status)
                    : getContractActions(status);
                  return (
                  <tr
                    key={contract.id}
                    className="hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
                  >
                    <td className="px-4 py-3">
                      <Link
                        href={`/contracts/${contract.id}`}
                        className="font-medium hover:underline"
                      >
                        {contract.title}
                      </Link>
                      <div className="max-w-[12rem] truncate text-xs text-zinc-500">
                        {onChainAgreementId
                          ? `Agreement #${onChainAgreementId}`
                          : contract.id}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium">
                        {contract.parties
                          .map((party) => party.name)
                          .join(" / ")}
                      </div>
                      <div className="text-xs text-zinc-500">
                        {contract.releaseCondition.replace(/_/g, " ")}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {contract.currency}{" "}
                      {formatMinorUnits(contract.totalAmountMinorUnits)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {contract.milestones.length}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "inline-flex rounded-full px-2.5 py-1 text-xs font-semibold",
                          STATUS_STYLES[status],
                        )}
                      >
                        {STATUS_LABELS[status]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                      {formatDate(contract.createdAt)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap justify-end gap-2">
                        {actions.map((action) => (
                          <ContractActionDialog
                            key={action}
                            contract={{ ...contract, status }}
                            action={action}
                            disabled={!address}
                            onConfirm={() => handleAction(contract, action)}
                          />
                        ))}
                        {actions.length === 0 && (
                          <span className="text-xs text-zinc-500">
                            Final state
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
                },
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
        Contracts are stored in this browser for the connected account.
      </p>
      <div
        role="tabpanel"
        id={`contracts-panel-${tab}`}
        aria-labelledby={`contracts-tab-${tab}`}
      >
        {tab === "onchain" ? (
          <OnChainAgreementsTab
            address={address ?? null}
            networkId={network.id}
          />
        ) : (
          <DraftsContractsTab account={account} />
        )}
      </div>
    </main>
  );
}

const CONTRACT_ACTION_PAST: Record<ContractAction, string> = {
  activate: "active",
  complete: "completed",
  pause: "paused",
  resume: "active",
  cancel: "cancelled",
};
