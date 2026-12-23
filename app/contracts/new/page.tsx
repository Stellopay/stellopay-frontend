"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useWallet } from "@/context/wallet-context";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { createContract } from "@/lib/contracts-store";
import { createAccountScope } from "@/lib/realtime-registry";
import type {
  ContractMilestoneFormValue,
  ContractWizardValues,
  ReleaseCondition,
} from "@/types/contract";
import {
  contractWizardSchema,
  milestoneTotalMinorUnits,
  toContractDraft,
} from "@/types/contract";
import { formatMinorUnits, parseMoneyToMinorUnits } from "@/utils/moneyUtils";
import { cn } from "@/utils/commonUtils";
import { useContractWriteGuard } from "@/hooks/useContractWriteGuard";
import {
  assetContractId,
  PayrollError,
  validateEscrowParams,
  createEscrowAgreement,
  fundEscrowAgreement,
  activateEscrowAgreement,
  formatSorobanError,
  isRateLimitedError,
  isZeroAmountError,
  isContributorEqualsEmployerError,
} from "@/lib/soroban";
import { createMilestoneAgreement } from "@/lib/soroban/milestones";
import { getStelloPayContractId } from "@/lib/soroban/stello-pay-contract";
import { signFreighterTransaction } from "@/lib/stellar/freighter";

const STEPS = ["Parties", "Terms", "Milestones", "Review"] as const;

const STEP_FIELDS: Array<Array<keyof ContractWizardValues>> = [
  ["parties"],
  ["title", "description", "currency", "totalAmount", "releaseCondition", "schedule"],
  ["milestones", "tokenContractId"],
  [],
];

const RELEASE_CONDITION_LABELS: Record<ReleaseCondition, string> = {
  manual: "Manual release",
  milestone_approval: "Milestone approval",
  scheduled: "Scheduled release",
};

function makeMilestoneId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `milestone-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function emptyValues(): ContractWizardValues {
  return {
    title: "",
    description: "",
    currency: "USD",
    totalAmount: "0.00",
    parties: [
      { name: "", address: "", role: "client" },
      { name: "", address: "", role: "contractor" },
    ],
    releaseCondition: "milestone_approval",
    tokenContractId: "",
    schedule: undefined,
    milestones: [
      { id: makeMilestoneId(), title: "", amount: "0.00", dueDate: "" },
    ],
  };
}

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
      {message}
    </p>
  );
}

export default function NewContractPage() {
  const router = useRouter();
  const { address, network } = useWallet();
  const writeGuard = useContractWriteGuard();
  const account = createAccountScope(network.id, address);
/** Mode switch for the contract wizard. */
export type WizardMode = "classic" | "time-based";

/** Form values for the time-based escrow details step. */
interface TimeBasedEscrowValues {
  contributor: string;
  tokenContractId: string;
  amountPerPeriod: string;
  periodSeconds: string;
  numPeriods: string;
}

/** Pointer stored locally for an escrow agreement. */
interface EscrowPointer {
  agreementId: string;
  network: string;
  txHashes: string[];
}

/** Render the mode switcher at the top of the page. */
function renderModeSwitch(
  setMode: (mode: WizardMode) => void,
  mode: WizardMode
) {
  return (
    <div className="mb-6 flex gap-3">
      <Button
        type="button"
        variant={mode === "classic" ? "default" : "outline"}
        onClick={() => setMode("classic")}
      >
        Classic draft contract
      </Button>
      <Button
        type="button"
        variant={mode === "time-based" ? "default" : "outline"}
        onClick={() => setMode("time-based")}
      >
        Time-based escrow
      </Button>
    </div>
  );
}

/** Classic form - standalone setup, identical to original implementation. */
function useClassicForm(
  network: { id: string; passphrase?: string },
  account: string,
  address: string | null,
  router: ReturnType<typeof useRouter>["push"],
) {
  const [stepIndex, setStepIndex] = useState(0);
  const [stepError, setStepError] = useState<string | null>(null);
  const [hasSchedule, setHasSchedule] = useState(false);

  const {
    control,
    register,
    handleSubmit,
    trigger,
    setValue,
    watch,
    formState: { errors, isDirty },
  } = useForm<ContractWizardValues>({
    resolver: zodResolver(contractWizardSchema),
    defaultValues: emptyValues(),
    mode: "onBlur",
  });

  const { fields: parties, append: appendParty, remove: removeParty } =
    useFieldArray({ control, name: "parties" });
  const {
    fields: milestones,
    append: appendMilestone,
    remove: removeMilestone,
  } = useFieldArray({ control, name: "milestones" });

  const values = watch();
  const watchedMilestones = useWatch({ control, name: "milestones" });
  const milestoneValues = (watchedMilestones ?? []) as ContractMilestoneFormValue[];
  const totalMinorUnits = parseMoneyToMinorUnits(values.totalAmount ?? "") ?? 0;
  const milestoneSum = milestoneTotalMinorUnits(milestoneValues);
  const totalMismatch = totalMinorUnits <= 0 || milestoneSum !== totalMinorUnits;
  const { clearDirty } = useUnsavedChangesGuard(isDirty);

  const handleNext = async () => {
    setStepError(null);
    const valid = await trigger(STEP_FIELDS[stepIndex], { shouldFocus: true });
    if (!valid) return;

    if (stepIndex === 0) {
      const roles = values.parties.map((party) => party.role);
      if (!roles.includes("client") || !roles.includes("contractor")) {
        setStepError("Add at least one client and one contractor.");
        return;
      }
    }

    if (stepIndex === 2 && totalMismatch) {
      setStepError("Milestone amounts must add up to the contract total.");
      return;
    }

    setStepIndex((current) => Math.min(current + 1, STEPS.length - 1));
  };

  const handleBack = () => {
    setStepError(null);
    setStepIndex((current) => Math.max(current - 1, 0));
  };

  const handleScheduleToggle = (checked: boolean) => {
    setHasSchedule(checked);
    setValue(
      "schedule",
      checked
        ? { startDate: "", endDate: "", interval: "monthly" }
        : undefined,
      { shouldDirty: true },
    );
  };

  const submit = (formValues: ContractWizardValues) => {
    if (writeGuard.disabled) {
      setStepError(
        writeGuard.reason ?? "Contract writes are disabled.",
      );
      return;
    }
  const submit = async (formValues: ContractWizardValues) => {
    const parsed = contractWizardSchema.safeParse(formValues);
    if (!parsed.success) {
      setStepError("Review the highlighted fields before creating the contract.");
      return;
    }
    try {
      if (parsed.data.releaseCondition === "milestone_approval") {
        if (!address) throw new Error("Connect a Stellar wallet first.");
        const contractor = parsed.data.parties.find(
          (party) => party.role === "contractor",
        );
        if (!contractor?.address) throw new Error("Contributor address is required.");
        const token = parsed.data.tokenContractId?.trim();
        if (!token || !/^C[A-Z2-7]{55}$/i.test(token)) {
          throw new Error("Enter a valid Stellar token contract address.");
        }
        const amounts = parsed.data.milestones.map((milestone) =>
          BigInt(milestone.amountMinorUnits) * BigInt(100_000),
        );
        await createMilestoneAgreement({
          networkId: network.id,
          contractId: getStelloPayContractId(),
          sourceAddress: address,
          signTransaction: (xdr, passphrase) =>
            signFreighterTransaction(xdr, passphrase, address),
          contributor: contractor.address,
          token,
          milestones: amounts,
        });
        createContract(account, toContractDraft(parsed.data));
        clearDirty();
        toast.success("Milestone agreement submitted on-chain.");
      } else {
        createContract(account, toContractDraft(parsed.data));
        clearDirty();
        toast.success("Contract saved as draft.");
      }
      router.push("/contracts");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not save contract.",
      );
    }
  };

  return {
    stepIndex,
    setStepIndex,
    stepError,
    setStepError,
    hasSchedule,
    setHasSchedule,
    control,
    register,
    handleSubmit,
    trigger,
    setValue,
    watch,
    errors,
    isDirty,
    formState: { errors, isDirty },
    parties,
    appendParty,
    removeParty,
    milestones,
    appendMilestone,
    removeMilestone,
    values,
    watchedMilestones,
    milestoneValues,
    totalMinorUnits,
    milestoneSum,
    totalMismatch,
    handleNext,
    handleBack,
    handleScheduleToggle,
    submit,
    router,
  };
}

/** Time-based escrow form state and handlers. */
function useTimeBasedState(
  network: { id: string; passphrase?: string },
  account: string,
  setEscrowPointer: (pointer: EscrowPointer | null) => void,
  mode: WizardMode,
  escrowPointer: EscrowPointer | null,
  setMode: (mode: WizardMode) => void
) {
  const [tbStepIndex, setTbStepIndex] = useState(0);
  const [tbStepError, setTbStepError] = useState<string | null>(null);

  // Time-based form values
  const [contributor, setContributor] = useState("");
  const [tokenContractId, setTokenContractId] = useState("");
  const [amountPerPeriod, setAmountPerPeriod] = useState("");
  const [periodSeconds, setPeriodSeconds] = useState("");
  const [numPeriods, setNumPeriods] = useState("");

  // Estimated total computed from amount per period * num periods
  const estimatedTotal = parseInt(amountPerPeriod, 10) * parseInt(numPeriods, 10);

  // Validate the current step
  function validateCurrentStep(): boolean {
    switch (tbStepIndex) {
      case 0: // Details step
        if (!contributor) {
          setTbStepError("Contributor address is required.");
          return false;
        }
        if (
          !/^G[A-Za-z0-9]{56}$/.test(tokenContractId)
        ) {
          setTbStepError("Invalid token contract ID format.");
          return false;
        }
        const validation = validateEscrowParams(
          "",
          contributor,
          amountPerPeriod,
          periodSeconds,
          numPeriods,
          tokenContractId,
        );
        if (!validation.ok) {
          const err = validation.error;
          if (isZeroAmountError(err)) {
            setTbStepError(
              `${PayrollError[err]}: amount/period/count must be greater than zero.`,
            );
          } else if (isContributorEqualsEmployerError(err)) {
            setTbStepError(
              "Contributor must have a different address from the employer.",
            );
          } else if (isRateLimitedError(err)) {
            setTbStepError("Rate limited. Please try again later.");
          } else {
            setTbStepError(`Validation error: ${PayrollError[err]}`);
          }
          return false;
        }
        break;
      case 1: // Create step
        break;
      case 2: // Fund step
        break;
      case 3: // Activate step
        break;
      default:
        return true;
    }
    return true;
  }

  // Reset the session (clear stored pointer and form state)
  const resetSession = () => {
    setEscrowPointer(null);
    setTbStepIndex(0);
    setTbStepError(null);
    setContributor("");
    setTokenContractId("");
    setAmountPerPeriod("");
    setPeriodSeconds("");
    setNumPeriods("");
  };

  // Create the escrow agreement on-chain
  const handleCreate = async () => {
    const validation = validateEscrowParams(
      "",
      contributor,
      amountPerPeriod,
      periodSeconds,
      numPeriods,
      tokenContractId,
    );
    if (!validation.ok) {
      const err = validation.error;
      if (isZeroAmountError(err)) {
        setTbStepError(
          `${PayrollError[err]}: amount/period/count must be greater than zero.`,
        );
      } else if (isContributorEqualsEmployerError(err)) {
        setTbStepError(
          "Contributor must have a different address from the employer.",
        );
      } else if (isRateLimitedError(err)) {
        setTbStepError("Rate limited. Please try again later.");
      } else {
        setTbStepError(`Validation error: ${PayrollError[err]}`);
      }
      return;
    }

    try {
      const result = await createEscrowAgreement(
        "",
        contributor,
        tokenContractId,
        amountPerPeriod,
        periodSeconds,
        numPeriods,
        network.passphrase || "",
      );

      const pointer: EscrowPointer = {
        agreementId: result.agreementId,
        network: network.id,
        txHashes: [result.txHash, "", ""], // create, fund, activate
      };
      saveEscrowPointer(account, pointer);
      setEscrowPointer(pointer);
      // If resuming from a previous partial session (create succeeded but funding failed),
      // start from the Fund step (index 2) rather than Details.
      const startStep = escrowPointer
        ? (escrowPointer.txHashes[1] ? 0 : 1) // if funding tx already exists, start from Details; else from Create
        : 0;
      setTbStepIndex(startStep);
    } catch (error) {
      toast.error(formatSorobanError(error));
    }
  };

  // Fund the escrow agreement (token approve + transfer)
  const handleFund = async () => {
    const pointer = escrowPointer ?? {
      agreementId: "",
      network: network.id,
      txHashes: [],
    };

    if (!pointer.agreementId) {
      toast.error("No escrow agreement found. Please start over.");
      resetSession();
      return;
    }

    try {
      const result = await fundEscrowAgreement(
        pointer.agreementId,
        contributor,
        tokenContractId,
        amountPerPeriod,
        `${parseInt(amountPerPeriod, 10) * parseInt(numPeriods, 10)}`,
        network.passphrase || "",
      );

      const updatedPointer: EscrowPointer = {
        agreementId: pointer.agreementId,
        network: pointer.network,
        txHashes: [
          pointer.txHashes[0] || "",
          result.txHash,
          pointer.txHashes[2] || "",
        ],
      };
      saveEscrowPointer(account, updatedPointer);
      setEscrowPointer(updatedPointer);
      setTbStepIndex(2); // move to Activate step
    } catch (error) {
      toast.error(formatSorobanError(error));
      // Stay on Fund step so user can retry; pointer retains agreementId
    }
  };

  // Activate the escrow agreement
  const handleActivate = async () => {
    const pointer = escrowPointer ?? {
      agreementId: "",
      network: network.id,
      txHashes: [],
    };

    if (!pointer.agreementId) {
      toast.error("No escrow agreement found. Please start over.");
      return;
    }

    try {
      const result = await activateEscrowAgreement(pointer.agreementId, network.passphrase || "");

      const updatedPointer: EscrowPointer = {
        agreementId: pointer.agreementId,
        network: pointer.network,
        txHashes: [
          pointer.txHashes[0] || "",
          pointer.txHashes[1] || "",
          result.txHash || "",
        ],
      };
      saveEscrowPointer(account, updatedPointer);
      setEscrowPointer(updatedPointer);
      setTbStepIndex(3); // move to Review
    } catch (error) {
      toast.error(formatSorobanError(error));
    }
  };

  // Step labels
  const tbStepLabels = ["Details", "Create", "Fund", "Activate", "Review"];

  return {
    tbStepIndex,
    setTbStepIndex,
    tbStepError,
    setTbStepError,
    contributor,
    setContributor,
    tokenContractId,
    setTokenContractId,
    amountPerPeriod,
    setAmountPerPeriod,
    periodSeconds,
    setPeriodSeconds,
    numPeriods,
    setNumPeriods,
    estimatedTotal,
    validateCurrentStep,
    handleCreate,
    handleFund,
    handleActivate,
    resetSession,
    tbStepLabels,
  };
}

/** Main component */
export default function NewContractPage() {
  const router = useRouter();
  const { address, network } = useWallet();
  const account = createAccountScope(network.id, address);

  /** Default mode is "classic". */
  const [mode, setMode] = useState<WizardMode>("classic");

  /** Load any previously stored escrow pointer from localStorage. */
  const [escrowPointer, setEscrowPointer] = useState<EscrowPointer | null>(
    () => loadEscrowPointer(account),
  );

  /** Classic form instance. */
  const classicForm = useClassicForm(network, account, address, router);

  /** Time-based escrow state instance. */
  const timeBased = useTimeBasedState(
    network,
    account,
    setEscrowPointer,
    mode,
    escrowPointer,
    setMode,
  );

  /** Classic: handle next step. */
  const handleClassicNext = async () => {
    await classicForm.handleNext();
  };

  /** Classic: handle back. */
  const handleClassicBack = () => {
    classicForm.handleBack();
  };

  /** Time-based: handle next step. */
  const handleTbNext = () => {
    timeBased.validateCurrentStep();
    if (timeBased.tbStepIndex < 3 && !timeBased.tbStepError) {
      timeBased.setTbStepIndex((current) => Math.min(current + 1, 4)); // 4 = Review
    }
  };

  /** Time-based: handle back. */
  const handleTbBack = () => {
    timeBased.setTbStepIndex((current) => Math.max(current - 1, 0));
  };

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
      <Link
        href="/contracts"
        className="inline-flex items-center gap-2 text-sm font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white"
      >
        <ArrowLeft aria-hidden /> Back to contracts
      </Link>

      <h1 className="mt-6 text-3xl font-bold text-zinc-900 dark:text-white">
        New escrow contract
      </h1>

      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
        Define the parties, schedule and milestone releases. The contract is
        saved as a draft for a later on-chain submission.
      </p>

      {/* Mode switcher */}
      {renderModeSwitch(setMode, mode)}

      {/* Classic mode: original 3-step wizard */}
      {mode === "classic" && (
        <ol
          aria-label="Contract setup steps"
          className="mt-8 flex flex-wrap gap-2"
        >
          {STEPS.map((label, index) => (
            <li
              key={label}
              aria-current={index === classicForm.stepIndex ? "step" : undefined}
              className={cn(
                "rounded-full border px-3 py-1.5 text-sm font-medium",
                index === classicForm.stepIndex
                  ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200"
                  : "border-zinc-200 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300",
              )}
            >
              {index + 1}. {label}
            </li>
          ))}
        </ol>

        <form
          className="mt-8 space-y-8"
          noValidate
          onSubmit={handleSubmit(classicForm.submit)}
        >
          {classicForm.stepError && (
            <div
              role="alert"
              className="rounded-xl border border-red-300 p-4 text-sm text-red-700 dark:border-red-800 dark:text-red-300"
            >
              {classicForm.stepError}
            </div>
          )}

          {classicForm.stepIndex === 0 && (
            <section aria-labelledby="contract-parties-heading" className="space-y-4">
              <h2 id="contract-parties-heading" className="text-xl font-semibold">
                Parties
              </h2>
              <FieldError id="parties-error" message={classicForm.errors.parties?.message} />
              <div className="grid gap-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800 sm:grid-cols-[1fr_1.4fr_1fr_auto]">
                <div>
                  <label htmlFor="party-name-0" className="mb-1 block text-sm font-medium">
                    Name
                  </label>
                  <Input
                    id={`party-name-0`}
                    aria-invalid={Boolean(classicForm.errors.parties?.[0]?.name)}
                    {...classicForm.register(`parties.0.name`)}
                  />
                  <FieldError
                    id={`party-name-0-error`}
                    message={classicForm.errors.parties?.[0]?.name?.message}
                  />
                </div>
                <div>
                  <label htmlFor="party-address-0" className="mb-1 block text-sm font-medium">
                    Stellar address
                  </label>
                  <Input
                    id={`party-address-0`}
                    aria-invalid={Boolean(classicForm.errors.parties?.[0]?.address)}
                    {...classicForm.register(`parties.0.address`)}
                  />
                  <FieldError
                    id={`party-address-0-error`}
                    message={classicForm.errors.parties?.[0]?.address?.message}
                  />
                </div>
                <div>
                  <label htmlFor="party-role-0" className="mb-1 block text-sm font-medium">
                    Role
                  </label>
                  <select
                    id={`party-role-0`}
                    className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
                    {...classicForm.register(`parties.0.role`)}
                  >
                    <option value="client">Client</option>
                    <option value="contractor">Contractor</option>
                  </select>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => classicForm.appendParty({ name: "", address: "", role: "contractor" })}
                disabled={classicForm.parties.length >= 10}
              >
                <Plus aria-hidden /> Add party
              </Button>
            </section>
          )}

          {classicForm.stepIndex === 1 && (
            <section aria-labelledby="contract-terms-heading" className="space-y-4">
              <h2 id="contract-terms-heading" className="text-xl font-semibold">
                Terms
              </h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label htmlFor="contract-title" className="mb-1 block text-sm font-medium">
                    Contract title
                  </label>
                  <Input
                    id="contract-title"
                    aria-invalid={Boolean(classicForm.errors.title)}
                    {...classicForm.register("title")}
                  />
                  <FieldError id="contract-title-error" message={classicForm.errors.title?.message} />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="contract-description" className="mb-1 block text-sm font-medium">
                    Description
                  </label>
                  <textarea
                    id="contract-description"
                    rows={3}
                    className="w-full rounded-md border border-input bg-transparent p-3 text-sm shadow-xs"
                    {...classicForm.register("description")}
                  />
                  <FieldError
                    id="contract-description-error"
                    message={classicForm.errors.description?.message}
                  />
                </div>
              </div>
              <div>
                <label htmlFor="contract-currency" className="mb-1 block text-sm font-medium">
                  Currency
                </label>
                <Input
                  id="contract-currency"
                  maxLength={3}
                  aria-invalid={Boolean(classicForm.errors.currency)}
                  {...classicForm.register("currency")}
                />
                <FieldError
                  id="contract-currency-error"
                  message={classicForm.errors.currency?.message}
                />
              </div>
              <div>
                <label htmlFor="contract-total" className="mb-1 block text-sm font-medium">
                  Total amount
                </label>
                <Input
                  id="contract-total"
                  inputMode="decimal"
                  aria-invalid={Boolean(classicForm.errors.totalAmount)}
                  {...classicForm.register("totalAmount")}
                />
                <FieldError
                  id="contract-total-error"
                  message={classicForm.errors.totalAmount?.message}
                />
              </div>
              <div>
                <label htmlFor="release-condition" className="mb-1 block text-sm font-medium">
                  Release condition
                </label>
                <select
                  id="release-condition"
                  className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
                  {...classicForm.register("releaseCondition")}
                >
                  {Object.entries(RELEASE_CONDITION_LABELS).map(
                    ([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ),
                  )}
                </select>
              </div>
            </div>
          )}

          {classicForm.stepIndex === 2 && (
            <section aria-labelledby="contract-milestones-heading" className="space-y-4">
              <h2 id="contract-milestones-heading" className="text-xl font-semibold">
                Milestones
              </h2>
              {classicForm.values.releaseCondition === "milestone_approval" && (
                <div className="space-y-2">
                  <label htmlFor="milestone-token-contract" className="text-sm font-medium">
                    Token contract
                  </label>
                  <Input
                    id="milestone-token-contract"
                    placeholder="C..."
                    {...classicForm.register("tokenContractId")}
                  />
                  <FieldError
                    id="milestone-token-contract-error"
                    message={classicForm.errors.tokenContractId?.message}
                  />
                </div>
              )}
              <FieldError id="milestones-error" message={classicForm.errors.milestones?.message} />
              <div className="grid gap-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800 sm:grid-cols-[1.4fr_1fr_1fr_auto]">
                {milestones.map((milestone, index) => (
                  <div
                    key={milestone.id}
                    className="grid gap-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800 sm:grid-cols-[1.4fr_1fr_1fr_auto]"
                  >
                    <div>
                      <label htmlFor={`milestone-title-${index}`} className="mb-1 block text-sm font-medium">
                        Milestone title
                      </label>
                      <Input
                        id={`milestone-title-${index}`}
                        aria-invalid={Boolean(classicForm.errors.milestones?.[index]?.title)}
                        {...classicForm.register(`milestones.${index}.title`)}
                      />
                      <FieldError
                        id={`milestone-title-${index}-error`}
                        message={classicForm.errors.milestones?.[index]?.title?.message}
                      />
                    </div>
                    <div>
                      <label htmlFor={`milestone-amount-${index}`} className="mb-1 block text-sm font-medium">
                        Amount
                      </label>
                      <Input
                        id={`milestone-amount-${index}`}
                        inputMode="decimal"
                        aria-invalid={Boolean(classicForm.errors.milestones?.[index]?.amount)}
                        {...classicForm.register(`milestones.${index}.amount`)}
                      />
                      <FieldError
                        id={`milestone-amount-${index}-error`}
                        message={classicForm.errors.milestones?.[index]?.amount?.message}
                      />
                    </div>
                    <div>
                      <label htmlFor={`milestone-due-${index}`} className="mb-1 block text-sm font-medium">
                        Due date (optional)
                      </label>
                      <Input
                        id={`milestone-due-${index}`}
                        type="date"
                        {...classicForm.register(`milestones.${index}.dueDate`)}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => classicForm.removeMilestone(index)}
                      disabled={milestones.length <= 1}
                      aria-label={`Remove milestone ${index + 1}`}
                      className="self-end rounded-md p-2 text-red-600 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950"
                    >
                      <Trash2 aria-hidden />
                    </button>
                  </div>
                ))}

                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    classicForm.appendMilestone({
                      id: makeMilestoneId(),
                      title: "",
                      amount: "0.00",
                      dueDate: "",
                    })
                  }
                  disabled={milestones.length >= 100}
                >
                  <Plus aria-hidden /> Add milestone
                </Button>
              </div>

              <div className="rounded-xl bg-zinc-50 p-5 dark:bg-zinc-900">
                <h3 className="text-sm font-semibold">Milestone total</h3>
                <dl className="mt-2 space-y-1 text-sm" aria-live="polite">
                  <div className="flex justify-between">
                    <dt>Contract total</dt>
                    <dd className="tabular-nums">
                      {classicForm.values.currency || "USD"} {formatMinorUnits(classicForm.totalMinorUnits)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Milestones sum</dt>
                    <dd
                      data-testid="milestone-sum"
                      className={cn(
                        "tabular-nums",
                        classicForm.totalMismatch && "font-semibold text-red-600 dark:text-red-400",
                      )}
                    >
                      {classicForm.values.currency || "USD"} {formatMinorUnits(classicForm.milestoneSum)}
                    </dd>
                  </div>
                </dl>
                {classicForm.totalMismatch && (
                  <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
                    Milestone amounts must add up to the contract total.
                  </p>
                )}
              </div>
            </section>
          )}

          <div className="flex flex-wrap items-center gap-3">
            {classicForm.stepIndex > 0 && (
              <Button type="button" variant="outline" onClick={handleClassicBack}>
                Back
              </Button>
            )}
            {classicForm.stepIndex < STEPS.length - 1 ? (
              <Button
                type="button"
                onClick={() => void handleClassicNext()}
                disabled={classicForm.stepIndex === 2 && classicForm.totalMismatch}
              >
                Continue
              </Button>
            ) : (
              <Button type="submit">Create draft contract</Button>
            )}
            <Button type="button" variant="ghost" asChild>
              <Link href="/contracts">Cancel</Link>
            </Button>
          </div>
        </form>
      )}

      {/* Time-based escrow mode */}
      {mode === "time-based" && (
        <>

          <ol
            aria-label="Time-based escrow steps"
            className="mt-8 flex flex-wrap gap-2"
          >
            {timeBased.tbStepLabels.map((label, index) => (
              <li
                key={label}
                aria-current={index === timeBased.tbStepIndex ? "step" : undefined}
                className={cn(
                  "rounded-full border px-3 py-1.5 text-sm font-medium",
                  index === timeBased.tbStepIndex
                    ? "border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200"
                    : "border-zinc-200 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300",
                )}
              >
                {index + 1}. {label}
              </li>
            ))}
          </ol>

          <form
            className="mt-8 space-y-8"
            noValidate
          >
            {timeBased.tbStepError && (
              <div
                role="alert"
                className="rounded-xl border border-red-300 p-4 text-sm text-red-700 dark:border-red-800 dark:text-red-300"
              >
                {timeBased.tbStepError}
              </div>
            )}

            {timeBased.tbStepIndex === 0 && (
              <div>
                <h2 id="tb-details-heading" className="text-xl font-semibold">
                  Time-based escrow details
                </h2>

                <FieldError
                  id="tb-contributor-error"
                  message={timeBased.tbStepError}
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="contributor" className="mb-1 block text-sm font-medium">
                      Contributor address
                    </label>
                    <Input
                      id="contributor"
                      value={timeBased.contributor}
                      onChange={(e) => timeBased.setContributor(e.target.value)}
                      aria-invalid={!!timeBased.tbStepError?.includes("Contributor")}
                    />
                  </div>
                  <div>
                    <label htmlFor="token-contract" className="mb-1 block text-sm font-medium">
                      Token contract ID (SAC)
                    </label>
                    <Input
                      id="token-contract"
                      value={timeBased.tokenContractId}
                      onChange={(e) => timeBased.setTokenContractId(e.target.value)}
                      aria-invalid={!!timeBased.tbStepError?.includes("Invalid token")}
                      placeholder="e.g. G... (Stellar Asset Contract)"
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="amount-per-period" className="mb-1 block text-sm font-medium">
                      Amount per period
                    </label>
                    <Input
                      id="amount-per-period"
                      value={timeBased.amountPerPeriod}
                      onChange={(e) => timeBased.setAmountPerPeriod(e.target.value)}
                      inputMode="decimal"
                    />
                    <FieldError id="tb-amount-error" />
                  </div>
                  <div>
                    <label htmlFor="period-seconds" className="mb-1 block text-sm font-medium">
                      Period length (seconds)
                    </label>
                    <Input
                      id="period-seconds"
                      value={timeBased.periodSeconds}
                      onChange={(e) => timeBased.setPeriodSeconds(e.target.value)}
                      inputMode="number"
                    />
                    <FieldError id="tb-period-error" />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="num-periods" className="mb-1 block text-sm font-medium">
                      Number of periods
                    </label>
                    <Input
                      id="num-periods"
                      value={timeBased.numPeriods}
                      onChange={(e) => timeBased.setNumPeriods(e.target.value)}
                      inputMode="number"
                    />
                    <FieldError id="tb-numperiods-error" />
                  </div>
                  <div>
                    <p className="text-sm text-zinc-500">
                      Total estimated: <strong>
                        {timeBased.estimatedTotal > 0
                          ? formatMinorUnits(timeBased.estimatedTotal)
                          : "0"}
                        {classicForm.values?.currency || "USD"}
                      </strong>
                    </p>
                  </div>
                </div>

                {timeBased.tbStepError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-300 p-4 text-sm text-red-700 dark:border-red-800 dark:text-red-300"
                  >
                    {timeBased.tbStepError}
                  </div>
                )}
              </div>
            )}

            {timeBased.tbStepIndex === 1 && (
              <div>
                <h2 id="tb-create-heading" className="text-xl font-semibold">
                  Create escrow agreement
                </h2>

                <p className="text-sm text-zinc-600">
                  This will create the on-chain escrow agreement. You will need to sign
                  a transaction prompt.
                </p>

                <FieldError id="tb-create-error" message={timeBased.tbStepError} />

                <div className="space-y-4">
                  <Button
                    type="button"
                    onClick={() => void timeBased.handleCreate()}
                    disabled={timeBased.tbStepIndex !== 1}
                    className="w-full"
                  >
                    Create escrow agreement
                  </Button>

                  <p className="text-xs text-zinc-500">
                    The agreement ID will be stored locally and used for funding and
                    activation. If the create step succeeds but funding fails, the page
                    will resume from funding using the stored agreement ID.
                  </p>
                </div>
              </div>
            )}

            {timeBased.tbStepIndex === 2 && (
              <div>
                <h2 id="tb-fund-heading" className="text-xl font-semibold">
                  Fund escrow agreement
                </h2>

                <p className="text-sm text-zinc-600">
                  This will approve the token and transfer funds to the escrow agreement.
                </p>

                <FieldError id="tb-fund-error" message={timeBased.tbStepError} />

                <div className="space-y-4">
                  <Button
                    type="button"
                    onClick={() => void timeBased.handleFund()}
                    disabled={timeBased.tbStepIndex !== 2}
                    className="w-full"
                  >
                    Fund escrow agreement
                  </Button>

                  <p className="text-xs text-zinc-500">
                    If funding fails, the page will resume from this step using the stored
                    agreement ID rather than creating a second agreement.
                  </p>
                </div>
              </div>
            )}

            {timeBased.tbStepIndex === 3 && (
              <div>
                <h2 id="tb-activate-heading" className="text-xl font-semibold">
                  Activate escrow agreement
                </h2>

                <p className="text-sm text-zinc-600">
                  This will activate the escrow agreement on-chain.
                </p>

                <FieldError id="tb-activate-error" message={timeBased.tbStepError} />

                <div className="space-y-4">
                  <Button
                    type="button"
                    onClick={() => void timeBased.handleActivate()}
                    disabled={timeBased.tbStepIndex !== 3}
                    className="w-full"
                  >
                    Activate escrow agreement
                  </Button>

                  <p className="text-xs text-zinc-500">
                    After activation, the agreement ID will be shown on the review step.
                  </p>
                </div>
              </div>
            )}

            {timeBased.tbStepIndex === 4 && (
              <div>
                <h2 id="tb-review-heading" className="text-xl font-semibold">
                  Review
                </h2>

                {escrowPointer?.agreementId ? (
                  <div className="rounded-xl border border-zinc-200 p-5 dark:border-zinc-800">
                    <h3 className="font-semibold">Escrow Agreement Created</h3>
                    <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                      Agreement ID: <strong className="font-mono break-all">
                        {escrowPointer.agreementId}
                      </strong>
                    </p>
                    {escrowPointer.txHashes[0] && (
                      <p className="mt-2 text-sm text-zinc-500">
                        Create transaction: <a
                          href={`https://stellar.expert/${network.id}/${escrowPointer.txHashes[0]}`
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          View on explorer
                        </a>
                      </p>
                    )}
                    {escrowPointer.txHashes[1] && (
                      <p className="mt-2 text-sm text-zinc-500">
                        Fund transaction: <a
                          href={`https://stellar.expert/${network.id}/${escrowPointer.txHashes[1]}`
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          View on expert
                        </a>
                      </p>
                    )}
                    {escrowPointer.txHashes[2] && (
                      <p className="mt-2 text-sm text-zinc-500">
                        Activate transaction: <a
                          href={`https://stellar.expert/${network.id}/${escrowPointer.txHashes[2]}`
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          View on explorer
                        </a>
                      </p>
                    )}
                    <p className="mt-4 text-sm text-zinc-500">
                      You can now <Link href="/contracts">view your contracts</Link> or use
                      the agreement ID to interact with the escrow contract directly.
                    </p>
                  </div>
                ) : (
                  <p>No agreement found. Please start over.</p>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              {timeBased.tbStepIndex > 0 && (
                <Button type="button" variant="outline" onClick={handleTbBack}>
                  Back
                </Button>
              )}
              {timeBased.tbStepIndex < timeBased.tbStepLabels.length - 1 ? (
                <Button
                  type="button"
                  onClick={() => void handleTbNext()}
                  disabled={timeBased.tbStepIndex === 0 && !timeBased.contributor}
                >
                  Continue
                </Button>
              ) : (
                <Button type="submit">Create escrow</Button>
              )}
              <Button type="button" variant="ghost" asChild>
                <Link href="/contracts">Cancel</Link>
              </Button>
            </div>
          </section>
        )}

        <div className="flex flex-wrap items-center gap-3">
          {stepIndex > 0 && (
            <Button type="button" variant="outline" onClick={handleBack}>
              Back
            </Button>
          )}
          {stepIndex < STEPS.length - 1 ? (
            <Button
              type="button"
              onClick={() => void handleNext()}
              disabled={stepIndex === 2 && totalMismatch}
            >
              Continue
            </Button>
          ) : (
            <Button
              type="submit"
              disabled={writeGuard.disabled}
              title={writeGuard.reason ?? undefined}
            >
              Create draft contract
            </Button>
          )}
          <Button type="button" variant="ghost" asChild>
            <Link href="/contracts">Cancel</Link>
          </Button>
        </div>
      </form>
          </form>
        </>
      )}
    </main>
  );
}