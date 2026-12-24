"use client";

import { useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DEFAULT_TOKEN_DECIMALS,
  formatBigIntAmount,
  getRemainingEscrowBalance,
  parseAmountToBigInt,
  validateDisputeSplit,
} from "@/lib/soroban/dispute-split";
import {
  isArbiterAddress,
  resolveDispute,
  type Agreement,
} from "@/lib/soroban/stello-pay-contract";
import {
  SorobanContractError,
  type SorobanClient,
  type SorobanNetworkId,
} from "@/lib/soroban/client";
import { proposeDisputeResolution } from "@/lib/soroban/multisig";
import type { Network } from "@/types/wallet";

export interface ResolveDisputeFormProps {
  agreement: Agreement;
  connectedAddress: string | null | undefined;
  arbiterAddress: string | null | undefined;
  networkId?: SorobanNetworkId;
  client?: SorobanClient;
  onResolved?: (
    agreementId: string,
    payout: { payEmployee: bigint; refundEmployer: bigint },
  ) => void;
}

export function ResolveDisputeForm({
  agreement,
  connectedAddress,
  arbiterAddress,
  networkId = "testnet",
  client,
  onResolved,
}: ResolveDisputeFormProps) {
  const decimals = agreement.tokenDecimals ?? DEFAULT_TOKEN_DECIMALS;
  const remainingBalance = getRemainingEscrowBalance(
    agreement.total_amount,
    agreement.paid_amount,
  );

  const [payEmployeeInput, setPayEmployeeInput] = useState("0");
  const [refundEmployerInput, setRefundEmployerInput] = useState(() =>
    formatBigIntAmount(remainingBalance, decimals),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [multisigRequired, setMultisigRequired] = useState(false);
  const [proposalSubmitting, setProposalSubmitting] = useState(false);
  const [proposalSubmitted, setProposalSubmitted] = useState(false);

  const parsedPayEmployee = useMemo(
    () => parseAmountToBigInt(payEmployeeInput, decimals),
    [payEmployeeInput, decimals],
  );
  const parsedRefundEmployer = useMemo(
    () => parseAmountToBigInt(refundEmployerInput, decimals),
    [refundEmployerInput, decimals],
  );

  const splitValidation = useMemo(() => {
    if (!parsedPayEmployee.ok || !parsedRefundEmployer.ok) {
      return null;
    }
    return validateDisputeSplit({
      payEmployee: parsedPayEmployee.value,
      refundEmployer: parsedRefundEmployer.value,
      remainingBalance,
    });
  }, [parsedPayEmployee, parsedRefundEmployer, remainingBalance]);

  // Arbiter-only gating: hide the resolve form unless the connected address equals get_arbiter().
  if (!isArbiterAddress(connectedAddress, arbiterAddress)) {
    return null;
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!connectedAddress) return;

    setSubmitError(null);
    setMultisigRequired(false);

    if (!parsedPayEmployee.ok) {
      setSubmitError(`Pay employee: ${parsedPayEmployee.error}`);
      return;
    }
    if (!parsedRefundEmployer.ok) {
      setSubmitError(`Refund employer: ${parsedRefundEmployer.error}`);
      return;
    }
    if (!splitValidation || !splitValidation.valid) {
      setSubmitError(
        splitValidation?.error ??
          "Total split must equal the remaining escrow balance.",
      );
      return;
    }

    setIsSubmitting(true);
    try {
      await resolveDispute({
        caller: connectedAddress,
        agreementId: agreement.id,
        payEmployee: parsedPayEmployee.value,
        refundEmployer: parsedRefundEmployer.value,
        remainingBalance,
        networkId,
        client,
      });
      onResolved?.(agreement.id, {
        payEmployee: parsedPayEmployee.value,
        refundEmployer: parsedRefundEmployer.value,
      });
    } catch (caught) {
      if (
        caught instanceof SorobanContractError &&
        caught.code === "MultisigRequired"
      ) {
        setMultisigRequired(true);
        setSubmitError(caught.message);
      } else {
        setSubmitError(
          caught instanceof Error
            ? caught.message
            : "Failed to resolve dispute.",
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePropose = async () => {
    if (!connectedAddress) return;
    const payrollContractId =
      networkId === "stellar"
        ? process.env.NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_MAINNET
        : networkId === "futurenet"
          ? process.env.NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_FUTURENET
          : process.env.NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_TESTNET;
    if (!payrollContractId) {
      setSubmitError(
        `Set NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_${networkId.toUpperCase()} to propose this dispute resolution.`,
      );
      return;
    }

    setProposalSubmitting(true);
    setSubmitError(null);
    try {
      const activeNetwork: Network = {
        id: networkId,
        name: networkId,
      };
      await proposeDisputeResolution(
        activeNetwork,
        connectedAddress,
        payrollContractId,
        agreement.id,
        parsedPayEmployee.ok ? parsedPayEmployee.value : 0n,
        parsedRefundEmployer.ok ? parsedRefundEmployer.value : 0n,
      );
      setProposalSubmitted(true);
    } catch (caught) {
      setSubmitError(
        caught instanceof Error
          ? caught.message
          : "The multisig proposal could not be submitted.",
      );
    } finally {
      setProposalSubmitting(false);
    }
  };

  const canSubmit =
    !isSubmitting &&
    parsedPayEmployee.ok &&
    parsedRefundEmployer.ok &&
    Boolean(splitValidation?.valid);

  const payEmployeeId = `pay-employee-${agreement.id}`;
  const refundEmployerId = `refund-employer-${agreement.id}`;

  return (
    <form
      onSubmit={handleSubmit}
      aria-label={`Resolve dispute for ${agreement.title ?? agreement.id}`}
      data-testid={`resolve-dispute-form-${agreement.id}`}
      className="mt-4 space-y-4 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-900/50"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">
          Arbiter resolution
        </h3>
        <span className="text-xs text-zinc-600 dark:text-zinc-400">
          Remaining escrow:{" "}
          <strong className="font-mono text-zinc-900 dark:text-white">
            {formatBigIntAmount(remainingBalance, decimals)} {agreement.token}
          </strong>
        </span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={payEmployeeId}>
            Pay employee ({agreement.token})
          </Label>
          <Input
            id={payEmployeeId}
            name="pay_employee"
            type="text"
            inputMode="decimal"
            value={payEmployeeInput}
            onChange={(event) => setPayEmployeeInput(event.target.value)}
            aria-invalid={!parsedPayEmployee.ok}
          />
          {!parsedPayEmployee.ok && (
            <p className="text-xs text-red-600 dark:text-red-400">
              {parsedPayEmployee.error}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={refundEmployerId}>
            Refund employer ({agreement.token})
          </Label>
          <Input
            id={refundEmployerId}
            name="refund_employer"
            type="text"
            inputMode="decimal"
            value={refundEmployerInput}
            onChange={(event) => setRefundEmployerInput(event.target.value)}
            aria-invalid={!parsedRefundEmployer.ok}
          />
          {!parsedRefundEmployer.ok && (
            <p className="text-xs text-red-600 dark:text-red-400">
              {parsedRefundEmployer.error}
            </p>
          )}
        </div>
      </div>

      {/* Live remainder display */}
      <div
        data-testid={`live-remainder-${agreement.id}`}
        aria-live="polite"
        className="flex items-center justify-between rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
      >
        <span className="text-zinc-600 dark:text-zinc-400">
          Unallocated remainder
        </span>
        {splitValidation ? (
          <span
            className={
              splitValidation.valid
                ? "inline-flex items-center gap-1 font-mono font-semibold text-emerald-700 dark:text-emerald-400"
                : "inline-flex items-center gap-1 font-mono font-semibold text-red-700 dark:text-red-400"
            }
          >
            {splitValidation.valid ? (
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {formatBigIntAmount(splitValidation.remainder, decimals)}{" "}
            {agreement.token}
          </span>
        ) : (
          <span className="font-mono text-zinc-500">—</span>
        )}
      </div>

      {splitValidation && !splitValidation.valid && splitValidation.error && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {splitValidation.error}
        </p>
      )}

      {submitError && (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200"
        >
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{submitError}</span>
          </div>
          {multisigRequired && (
            <div>
              <Button
                type="button"
                variant="outline"
                disabled={
                  proposalSubmitting ||
                  proposalSubmitted ||
                  !parsedPayEmployee.ok ||
                  !parsedRefundEmployer.ok ||
                  !splitValidation?.valid
                }
                onClick={() => void handlePropose()}
              >
                {proposalSubmitting
                  ? "Submitting proposal…"
                  : proposalSubmitted
                    ? "Proposal submitted"
                    : "Propose for multisig approval"}
              </Button>
              <Link
                href="/approvals?tab=on-chain"
                className="ml-3 font-medium underline underline-offset-2 hover:text-red-900 dark:hover:text-red-100"
              >
                Open Approvals queue
              </Link>
            </div>
          )}
        </div>
      )}

      <div className="flex justify-end">
        <Button type="submit" disabled={!canSubmit}>
          {isSubmitting ? "Resolving..." : "Resolve dispute"}
        </Button>
      </div>
    </form>
  );
}
