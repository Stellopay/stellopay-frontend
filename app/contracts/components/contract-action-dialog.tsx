"use client";

import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { usePendingAction } from "@/hooks/usePendingAction";
import { canTransitionContract } from "@/lib/contracts-state";
import type { Contract, ContractAction } from "@/types/contract";

const CANCEL_TOKEN = "CANCEL";

export type ContractDialogAction = ContractAction | "finalize";

const ACTION_COPY: Record<
  ContractDialogAction,
  {
    trigger: string;
    title: string;
    description: string;
    confirm: string;
    dismiss: string;
    destructive: boolean;
  }
> = {
  activate: {
    trigger: "Activate",
    title: "Activate this contract?",
    description:
      "The contract will move to Active and no longer be editable as a draft.",
    confirm: "Activate contract",
    dismiss: "Keep draft",
    destructive: false,
  },
  complete: {
    trigger: "Complete",
    title: "Mark this contract complete?",
    description:
      "All milestones are treated as released and the contract becomes read-only.",
    confirm: "Complete contract",
    dismiss: "Keep active",
    destructive: false,
  },
  pause: {
    trigger: "Pause",
    title: "Pause this agreement?",
    description:
      "Claims are blocked while the agreement is paused. You can resume it later.",
    confirm: "Pause agreement",
    dismiss: "Keep active",
    destructive: false,
  },
  resume: {
    trigger: "Resume",
    title: "Resume this agreement?",
    description:
      "The agreement returns to Active and claims can be processed again.",
    confirm: "Resume agreement",
    dismiss: "Keep paused",
    destructive: false,
  },
  cancel: {
    trigger: "Cancel contract",
    title: "Cancel this contract?",
    description:
      "Cancellation is permanent. Contributors can still claim during the grace period, after which the remaining balance can be finalized.",
    confirm: "Cancel contract",
    dismiss: "Keep contract",
    destructive: true,
  },
  finalize: {
    trigger: "Finalize grace period",
    title: "Finalize the grace period?",
    description:
      "The grace window has ended. Finalizing refunds the remaining escrow balance to the employer and closes the agreement.",
    confirm: "Finalize grace period",
    dismiss: "Not yet",
    destructive: true,
  },
};

interface ContractActionDialogProps {
  contract: Pick<Contract, "id" | "status">;
  action: ContractDialogAction;
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
  contract: Contract;
  action: ContractAction;
  onConfirm: () => void;
  disabled?: boolean;
  disabledReason?: string;
}

export function ContractActionDialog({
  contract,
  action,
  onConfirm,
  disabled = false,
  disabledReason,
}: ContractActionDialogProps) {
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const copy = ACTION_COPY[action];
  const { isPending, error, run, reset } = usePendingAction();

  if (action !== "finalize" && !canTransitionContract(contract.status, action)) {
    return null;
  }

  const needsToken = action === "cancel";
  const isConfirmed = !needsToken || confirmation === CANCEL_TOKEN;
  const inputId = `cancel-contract-${contract.id}`;

  const handleOpenChange = (nextOpen: boolean) => {
    if (isPending && !nextOpen) return;
    setOpen(nextOpen);
    if (!nextOpen) {
      setConfirmation("");
      reset();
    }
  };

  const handleConfirm = async () => {
    if (!isConfirmed || isPending) return;
    const succeeded = await run(onConfirm);
    if (succeeded) handleOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          variant={copy.destructive ? "destructive" : "outline"}
          size="sm"
          disabled={disabled}
          title={disabledReason}
        >
          {copy.trigger}
        </Button>
      </DialogTrigger>
      <DialogContent className="border-zinc-200 bg-white text-zinc-900 dark:border-white/10 dark:bg-[#09090B] dark:text-white">
        <DialogHeader className="space-y-3 text-left">
          <div className="flex items-center gap-3">
            {copy.destructive && (
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-red-500/10 text-red-500">
                <AlertTriangle className="size-5" aria-hidden />
              </span>
            )}
            <div className="space-y-1">
              <DialogTitle>{copy.title}</DialogTitle>
              <DialogDescription className="text-zinc-600 dark:text-zinc-400">
                {copy.description}
                {disabledReason ? ` ${disabledReason}` : ""}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {needsToken && (
          <div className="space-y-2">
            <label
              htmlFor={inputId}
              className="text-sm font-medium text-zinc-900 dark:text-white"
            >
              Type {CANCEL_TOKEN} exactly to confirm
            </label>
            <Input
              id={inputId}
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              aria-required
              aria-invalid={confirmation.length > 0 && !isConfirmed}
              autoComplete="off"
              disabled={isPending}
            />
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{error}</span>
          </div>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={isPending}
          >
            {copy.dismiss}
          </Button>
          <Button
            variant={copy.destructive ? "destructive" : "default"}
            disabled={!isConfirmed || isPending}
            onClick={() => void handleConfirm()}
            disabled={!isConfirmed || disabled}
            onClick={handleConfirm}
            title={disabledReason}
          >
            {isPending ? (
              <>
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Submitting...
              </>
            ) : (
              copy.confirm
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
