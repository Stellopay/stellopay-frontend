"use client";

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useWallet } from "@/context/wallet-context";
import { useCountdown } from "@/hooks/useCountdown";
import { useEmergencyPause } from "@/hooks/useEmergencyPause";
import { submitEmergencyPauseAction } from "@/lib/soroban";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export interface GuardiansSectionProps {
  highlightedSearchLabel?: string | null;
}

export default function GuardiansSection({
  highlightedSearchLabel,
}: GuardiansSectionProps) {
  const { address, network } = useWallet();
  const emergencyPause = useEmergencyPause();
  const { state, isPaused, isGuardian, isUnknown, refetch } = emergencyPause;
  const [timelockSeconds, setTimelockSeconds] = useState("3600");
  const [pending, setPending] = useState<"propose" | "approve" | "unpause" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const countdown = useCountdown();

  useEffect(() => {
    const remaining = state?.timelockEnd
      ? Math.max(0, state.timelockEnd - Math.floor(Date.now() / 1000))
      : 0;
    if (remaining > 0) countdown.start(remaining);
  }, [countdown.start, state?.timelockEnd]);

  if (!isGuardian) return null;

  const runAction = async (
    action: "propose" | "approve" | "unpause",
  ) => {
    if (!address) return;
    setPending(action);
    setMessage(null);
    try {
      await submitEmergencyPauseAction(
        action,
        network,
        address,
        action === "propose" ? Number(timelockSeconds || 0) : 0,
      );
      setMessage(
        action === "unpause"
          ? "Unpause transaction submitted."
          : `${action === "propose" ? "Proposal" : "Approval"} submitted.`,
      );
      await refetch();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Action failed.");
    } finally {
      setPending(null);
    }
  };

  const formatCountdown = (seconds: number) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return `${hours}h ${minutes}m ${secs}s`;
  };

  return (
    <Card
      data-testid="guardians-section"
      className="border-zinc-200 bg-white dark:border-white/10 dark:bg-[#09090B]"
    >
      <CardHeader>
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300">
            <ShieldCheck className="h-5 w-5" aria-hidden />
          </span>
          <div>
            <CardTitle>Guardians</CardTitle>
            <CardDescription>
              Emergency pause proposals and guardian approvals.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {highlightedSearchLabel ? (
          <p className="sr-only">Highlighted: {highlightedSearchLabel}</p>
        ) : null}

        <dl className="grid gap-4 sm:grid-cols-3">
          <div>
            <dt className="text-sm text-zinc-500">Current state</dt>
            <dd className="mt-1 font-medium">
              {isUnknown ? "Unknown" : isPaused ? "Emergency paused" : "Active"}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-zinc-500">Approvals</dt>
            <dd className="mt-1 font-medium">
              {state?.approvals != null
                ? `${state.approvals}${state.approvalThreshold != null ? ` / ${state.approvalThreshold}` : ""}`
                : "Unavailable"}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-zinc-500">Timelock remaining</dt>
            <dd className="mt-1 font-medium tabular-nums">
              {countdown.isActive
                ? formatCountdown(countdown.secondsLeft)
                : "No active timelock"}
            </dd>
          </div>
        </dl>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label
              htmlFor="guardian-timelock"
              className="mb-1 block text-sm font-medium"
            >
              Timelock (seconds)
            </label>
            <input
              id="guardian-timelock"
              type="number"
              min="0"
              value={timelockSeconds}
              onChange={(event) => setTimelockSeconds(event.target.value)}
              className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={pending !== null || isUnknown}
            onClick={() => void runAction("propose")}
          >
            Propose pause
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={pending !== null || isPaused || isUnknown}
            onClick={() => void runAction("approve")}
          >
            Approve pause
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending !== null || !isPaused}
            onClick={() => void runAction("unpause")}
          >
            Unpause contract
          </Button>
        </div>

        {message ? (
          <p role="status" className="text-sm text-zinc-600 dark:text-zinc-300">
            {message}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
