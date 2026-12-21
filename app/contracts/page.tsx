"use client";

import { useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWallet } from "@/context/wallet-context";
import { createAccountScope } from "@/lib/realtime-registry";
import { cn } from "@/utils/commonUtils";
import { DraftsContractsTab } from "./components/drafts-contracts-tab";
import { OnChainAgreementsTab } from "./components/onchain-agreements-tab";

type ContractsTab = "onchain" | "drafts";

const TABS: Array<{ id: ContractsTab; label: string }> = [
  { id: "onchain", label: "On-chain agreements" },
  { id: "drafts", label: "Drafts" },
];

export default function ContractsPage() {
  const { address, network } = useWallet();
  const account = createAccountScope(network.id, address);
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
        <Button asChild>
          <Link href="/contracts/new">
            <Plus aria-hidden />
            New contract
          </Link>
        </Button>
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
          </button>
        ))}
      </div>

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
