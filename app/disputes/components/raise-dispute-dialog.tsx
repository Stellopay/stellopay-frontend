"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  canRaiseDispute,
  raiseDispute,
  type Agreement,
} from "@/lib/soroban/stello-pay-contract";
import type { SorobanClient, SorobanNetworkId } from "@/lib/soroban/client";

export interface RaiseDisputeDialogProps {
  agreement: Pick<
    Agreement,
    "id" | "title" | "employer" | "contributor" | "status" | "dispute_status"
  >;
  callerAddress: string | null | undefined;
  networkId?: SorobanNetworkId;
  client?: SorobanClient;
  onDisputeRaised?: (agreementId: string) => void;
}

export function RaiseDisputeDialog({
  agreement,
  callerAddress,
  networkId = "testnet",
  client,
  onDisputeRaised,
}: RaiseDisputeDialogProps) {
  const [open, setOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canRaiseDispute(agreement, callerAddress)) {
    return null;
  }

  const handleConfirm = async () => {
    if (!callerAddress) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await raiseDispute({
        caller: callerAddress,
        agreementId: agreement.id,
        networkId,
        client,
      });
      setOpen(false);
      onDisputeRaised?.(agreement.id);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Failed to raise dispute on-chain.",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="border-amber-300 text-amber-800 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-200 dark:hover:bg-amber-950/50"
        >
          <AlertTriangle className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Raise dispute
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Raise dispute</DialogTitle>
          <DialogDescription>
            Raising a dispute freezes payouts on{" "}
            <span className="font-medium text-zinc-900 dark:text-white">
              {agreement.title ?? agreement.id}
            </span>{" "}
            until the configured arbiter resolves the remaining escrow split.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200"
          >
            {error}
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={handleConfirm}
            disabled={isSubmitting}
          >
            {isSubmitting ? "Submitting..." : "Confirm raise dispute"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
