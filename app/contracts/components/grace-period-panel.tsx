"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Clock, Loader2, ShieldCheck } from "lucide-react";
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
import { useWallet } from "@/context/wallet-context";
import { useCountdown } from "@/hooks/useCountdown";
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import {
  extendGracePeriod,
  finalizeGracePeriod,
  getGraceExtensionPolicy,
  getGraceExtensionSeconds,
  getGracePeriodEnd,
  isGracePeriodActive,
  normalizeSorobanErrorMessage,
  type SorobanCallContext,
} from "@/lib/soroban/stello-pay-contract";
import {
  formatCountdown,
  getGraceExtensionLimits,
  graceExtensionInputToSeconds,
  validateGraceExtensionSeconds,
  type GraceExtensionPolicy,
  type GraceExtensionUnit,
} from "@/lib/soroban/grace-period";
import { ContractActionDialog } from "./contract-action-dialog";

interface GracePeriodPanelProps {
  agreementId: string;
  gracePeriodSeconds: number;
  employerAddress?: string;
  onChanged?: () => void | Promise<void>;
}

export function GracePeriodPanel({
  agreementId,
  gracePeriodSeconds,
  employerAddress,
  onChanged,
}: GracePeriodPanelProps) {
  const { address, network } = useWallet();
  const networkId = network?.id ?? "testnet";
  const networkPassphrase = network?.passphrase;

  const makeContext = useCallback((): SorobanCallContext => {
    if (!address) throw new Error("Connect a Stellar wallet first.");
    return {
      network: { id: networkId, passphrase: networkPassphrase },
      sourceAddress: address,
      signTransaction: (xdr: string, passphrase: string) =>
        signFreighterTransaction(xdr, passphrase, address),
    };
  }, [address, networkId, networkPassphrase]);

  const [policy, setPolicy] = useState<GraceExtensionPolicy | null>(null);
  const [extensionSeconds, setExtensionSeconds] = useState(0);
  const [graceEnd, setGraceEnd] = useState<number | null>(null);
  const [graceActive, setGraceActive] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [extensionValue, setExtensionValue] = useState("");
  const [extensionUnit, setExtensionUnit] =
    useState<GraceExtensionUnit>("hours");
  const [extendError, setExtendError] = useState<string | null>(null);
  const [isExtending, setIsExtending] = useState(false);
  const extendInFlightRef = useRef(false);

  const { secondsLeft, start, reset } = useCountdown({
    onComplete: () => {
      // Re-read chain state instead of trusting the client clock.
      void refreshGraceState();
    },
  });

  const refreshGraceState = useCallback(async () => {
    if (!address || !agreementId) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const context = makeContext();
      const [end, active, extra] = await Promise.all([
        getGracePeriodEnd(context, agreementId),
        isGracePeriodActive(context, agreementId),
        getGraceExtensionSeconds(context, agreementId).catch(() => 0),
      ]);
      setGraceEnd(end);
      setGraceActive(active);
      setExtensionSeconds(extra);
      if (active) {
        const remaining =
          end === null ? 0 : end - Math.floor(Date.now() / 1000);
        start(remaining > 0 ? remaining : 1);
      } else {
        reset();
      }
    } catch (error) {
      setLoadError(
        error instanceof Error
          ? normalizeSorobanErrorMessage(error.message)
          : "Failed to load grace-period state.",
      );
    } finally {
      setIsLoading(false);
    }
  }, [address, agreementId, makeContext, reset, start]);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    const loadPolicy = async () => {
      try {
        const loaded = await getGraceExtensionPolicy(makeContext());
        if (!cancelled) setPolicy(loaded);
      } catch (error) {
        if (!cancelled) {
          setLoadError(
            error instanceof Error
              ? normalizeSorobanErrorMessage(error.message)
              : "Failed to load grace extension policy.",
          );
        }
      }
    };
    void loadPolicy();
    return () => {
      cancelled = true;
    };
  }, [address, makeContext]);

  useEffect(() => {
    void refreshGraceState();
    return () => reset();
  }, [refreshGraceState, reset]);

  const limits = policy
    ? getGraceExtensionLimits(policy, gracePeriodSeconds, extensionSeconds)
    : null;
  const windowEnded = graceActive === false;
  const viewerIsContributor = Boolean(
    address &&
      employerAddress &&
      address.trim().toUpperCase() !== employerAddress.trim().toUpperCase(),
  );

  async function handleExtend(event: React.FormEvent) {
    event.preventDefault();
    if (extendInFlightRef.current || isExtending) return;
    setExtendError(null);

    const additionalSeconds = graceExtensionInputToSeconds(
      extensionValue,
      extensionUnit,
    );
    if (additionalSeconds === null) {
      setExtendError(
        "Enter a positive whole number/decimal of hours or days.",
      );
      return;
    }
    if (!policy || !limits) {
      setExtendError("Grace extension policy is not loaded yet.");
      return;
    }
    const validationError = validateGraceExtensionSeconds(additionalSeconds, {
      policy,
      gracePeriodSeconds,
      currentExtensionSeconds: extensionSeconds,
    });
    if (validationError) {
      setExtendError(validationError);
      return;
    }

    extendInFlightRef.current = true;
    setIsExtending(true);
    try {
      await extendGracePeriod(makeContext(), {
        agreementId,
        additionalSeconds,
      });
      setExtensionValue("");
      toast.success("Grace period extended.");
      await refreshGraceState();
      await onChanged?.();
    } catch (error) {
      const message =
        error instanceof Error
          ? normalizeSorobanErrorMessage(error.message)
          : "Failed to extend grace period.";
      setExtendError(message);
      toast.error(message);
    } finally {
      extendInFlightRef.current = false;
      setIsExtending(false);
    }
  }

  async function handleFinalize() {
    await finalizeGracePeriod(makeContext(), agreementId);
    toast.success("Grace period finalized.");
    await refreshGraceState();
    await onChanged?.();
  }

  return (
    <Card
      className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]"
      aria-labelledby="grace-period-heading"
    >
      <CardHeader>
        <CardTitle
          id="grace-period-heading"
          className="flex items-center gap-2 text-lg text-zinc-900 dark:text-white"
        >
          <Clock className="size-5" aria-hidden />
          Grace period
        </CardTitle>
        <CardDescription>
          The agreement is cancelled. Claims remain open until the grace period
          ends; afterwards the remaining balance can be finalized.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {graceActive && (
          <div
            role="status"
            data-testid="grace-contributor-banner"
            className="flex items-start gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 p-3 text-sm text-blue-800 dark:text-blue-200"
          >
            <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              {viewerIsContributor
                ? "You can still claim during the grace period."
                : "Contributors can still claim during the grace period."}
            </span>
          </div>
        )}

        {loadError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{loadError}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">
              {graceActive ? "Grace period ends in" : "Grace period"}
            </p>
            <p
              data-testid="grace-countdown"
              className="mt-1 font-mono text-2xl font-bold tabular-nums text-zinc-900 dark:text-white"
            >
              {formatCountdown(graceActive ? secondsLeft : 0)}
            </p>
            {graceEnd !== null && (
              <p className="mt-1 text-xs text-zinc-500">
                Ends{" "}
                {new Date(graceEnd * 1000).toLocaleString(undefined, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 text-sm">
            {isLoading && (
              <Loader2 className="size-4 animate-spin text-zinc-500" aria-hidden />
            )}
            <span
              className={
                graceActive
                  ? "rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-200"
                  : "rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              }
            >
              {graceActive
                ? "Grace active"
                : graceActive === false
                  ? "Window ended"
                  : "Checking chain..."}
            </span>
          </div>
        </div>

        <form onSubmit={handleExtend} className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
              Extend grace period
            </h3>
            <p className="mt-1 text-xs text-zinc-500">
              {limits
                ? limits.maxAdditionalSeconds > 0
                  ? `You can add up to ${limits.maxAdditionalSeconds.toLocaleString()} seconds (${(
                      limits.maxAdditionalSeconds / 3600
                    ).toFixed(2)} hours / ${(
                      limits.maxAdditionalSeconds / 86400
                    ).toFixed(2)} days), limited by a per-call cap of ${limits.maxPerCallSeconds.toLocaleString()} seconds and a cumulative cap of ${limits.cumulativeCapSeconds.toLocaleString()} seconds.`
                  : "No further extension is available under the current policy."
                : "Loading extension policy..."}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor={`grace-extension-${agreementId}`}>Extend by</Label>
              <Input
                id={`grace-extension-${agreementId}`}
                type="number"
                min="0"
                step="any"
                value={extensionValue}
                onChange={(event) => setExtensionValue(event.target.value)}
                disabled={isExtending || !address}
                className="w-36"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`grace-extension-unit-${agreementId}`}>Unit</Label>
              <select
                id={`grace-extension-unit-${agreementId}`}
                value={extensionUnit}
                onChange={(event) =>
                  setExtensionUnit(event.target.value as GraceExtensionUnit)
                }
                disabled={isExtending || !address}
                className="h-9 rounded-md border border-zinc-200 bg-white px-3 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
              >
                <option value="hours">Hours</option>
                <option value="days">Days</option>
              </select>
            </div>
            <Button
              type="submit"
              variant="outline"
              disabled={
                isExtending ||
                !address ||
                !policy ||
                !limits ||
                limits.maxAdditionalSeconds <= 0
              }
            >
              {isExtending ? (
                <>
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  Extending...
                </>
              ) : (
                "Extend"
              )}
            </Button>
          </div>
          {extendError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>{extendError}</span>
            </div>
          )}
        </form>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-4 dark:border-zinc-800">
          <p className="text-xs text-zinc-500">
            {windowEnded
              ? "The grace window has passed. Finalize to refund the remaining escrow balance."
              : "Finalize becomes available once the grace window has passed."}
          </p>
          <ContractActionDialog
            contract={{ id: agreementId, status: "cancelled" }}
            action="finalize"
            disabled={!windowEnded || !address}
            onConfirm={handleFinalize}
          />
        </div>
      </CardContent>
    </Card>
  );
}
