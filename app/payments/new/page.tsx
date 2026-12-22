"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Coins,
  QrCode,
  Send,
  ShieldCheck,
  UserCheck,
  Wallet,
} from "lucide-react";

import { useWallet } from "@/context/wallet-context";
import { useDirtyGuard } from "@/hooks/useDirtyGuard";
import { usePendingAction } from "@/hooks/usePendingAction";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import {
  createPayment,
  DEFAULT_ACCOUNT_BALANCES,
  DEFAULT_RECENT_RECIPIENTS,
  isMockPaymentsEnabled,
  mapHorizonAccountToAssetBalances,
  submitPayment,
  type AccountAssetBalance,
  type CreatePaymentInput,
  type CreatePaymentResult,
  type PaymentSendMode,
  type RecentRecipient,
} from "@/lib/api/payments";
import {
  getAccount,
  HorizonAccountNotFoundError,
  isHorizonNetworkId,
} from "@/lib/stellar/horizon";
import { FreighterUserRejectedError } from "@/lib/stellar/freighter";
  createPathQuoteScheduler,
  DEFAULT_SLIPPAGE_PERCENT,
  fetchPathQuote,
  fetchRecipientAssets,
  getQuoteBounds,
  getQuoteRate,
  isPathPaymentReQuoteError,
  isPathQuoteStale,
  isSamePathAsset,
  normalizePathAsset,
  pathAssetKey,
  PATH_PAYMENT_REQUOTE_MESSAGE,
  PATH_QUOTE_TTL_MS,
  slippagePercentToBps,
  type FetchPathQuoteParams,
  type PathAsset,
  type PathQuote,
  type PathQuoteScheduler,
  type RecipientAsset,
} from "@/lib/stellar/paths";
import {
  addAmounts,
  checkSpendableBalance,
  DEFAULT_BASE_FEE_XLM,
  getMaxSpendableAmount,
  parseAmountToStroops,
} from "@/utils/amountUtils";
import {
  isValidStellarAddress,
  truncateStellarAddress,
} from "@/utils/stellarAddress";
import {
  checkRecipientAccount,
  evaluateRecipientPayment,
  type RecipientAccountStatus,
} from "@/lib/stellar/recipient-check";
import { cn } from "@/utils/commonUtils";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QrScannerDialog } from "@/components/common/qr-scanner-dialog";
import type { QrScanResult } from "@/lib/qr-payload";
import { FiatLine } from "@/components/dashboard/fiat-line";

export type WizardStep = "recipient" | "amount" | "review" | "result";

const WIZARD_STEPS: ReadonlyArray<{
  id: WizardStep;
  label: string;
  stepNumber: number;
}> = [
  { id: "recipient", label: "Recipient", stepNumber: 1 },
  { id: "amount", label: "Amount", stepNumber: 2 },
  { id: "review", label: "Review", stepNumber: 3 },
  { id: "result", label: "Result", stepNumber: 4 },
];

export interface PaymentFormValues {
  recipient: string;
  memo: string;
  assetCode: string;
  recipientAsset: string;
  sendMode: PaymentSendMode;
  slippagePercent: string;
  amount: string;
}

export interface NewPaymentPageProps {
  /** Optional override of account asset balances (useful for tests). */
  balances?: readonly AccountAssetBalance[];
  /** Optional override of recent recipients (useful for tests). */
  recentRecipients?: readonly RecentRecipient[];
  /** Optional override of the assets the recipient trusts (useful for tests). */
  recipientAssets?: readonly RecipientAsset[];
  /**
   * Whether the `/transactions/[id]` detail route exists in the app.
   * Defaults to `false` so confirmation links point to `/transactions` unless
   * a detail route is enabled.
   */
  hasTransactionDetailRoute?: boolean;
  /**
   * Optional custom submit handler. Defaults to `submitPayment` (real Freighter
   * signing + Horizon submission) or `createPayment` when
   * `NEXT_PUBLIC_PAYMENTS_MOCK=true`.
   */
  onSubmitPayment?: typeof createPayment;
}

/**
 * Builds the Zod validation schema parameterized by the active wallet address
 * and the available asset balances so self-addressed and over-balance /
 * reserve-breaching payments are rejected inline.
 */
export function createPaymentFormSchema(
  senderAddress: string | null,
  balances: readonly AccountAssetBalance[],
) {
  const normalizedSender = senderAddress?.trim().toUpperCase() ?? "";

  return z
    .object({
      recipient: z
        .string()
        .trim()
        .min(1, "Recipient address is required.")
        .refine(isValidStellarAddress, {
          message:
            "Enter a valid Stellar address (public G... or muxed M...). Secret keys are not allowed.",
        })
        .refine(
          (val) => {
            if (!normalizedSender) return true;
            return val.trim().toUpperCase() !== normalizedSender;
          },
          {
            message:
              "You cannot send a payment to your own connected wallet address.",
          },
        ),
      memo: z
        .string()
        .max(28, "Memo can be at most 28 characters (Stellar text memo limit)."),
      assetCode: z.string().trim().min(1, "Select an asset to send."),
      recipientAsset: z.string().trim().default(""),
      sendMode: z.enum(["strict-send", "strict-receive"]).default("strict-send"),
      slippagePercent: z.string().trim().default(DEFAULT_SLIPPAGE_PERCENT),
      amount: z
        .string()
        .trim()
        .min(1, "Amount is required.")
        .superRefine((val, ctx) => {
          const parsed = parseAmountToStroops(val, { allowZero: false });
          if (!parsed.ok) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: parsed.message,
            });
          }
        }),
    })
    .superRefine((values, ctx) => {
      try {
        slippagePercentToBps(values.slippagePercent);
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["slippagePercent"],
          message:
            error instanceof Error
              ? error.message
              : "Enter a slippage percentage between 0% and 50%.",
        });
      }

      const parsedAmount = parseAmountToStroops(values.amount, {
        allowZero: false,
      });
      if (!parsedAmount.ok) return;

      const selectedAsset = balances.find(
        (b) => b.code.toUpperCase() === values.assetCode.trim().toUpperCase(),
      );
      if (!selectedAsset) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["assetCode"],
          message: "Selected asset is not available in your account.",
        });
        return;
      }

      const sendAsset = normalizePathAsset(
        selectedAsset.code,
        selectedAsset.issuer,
      );
      const recipientAssetKey = values.recipientAsset.trim();
      const destinationAsset = recipientAssetKey
        ? (() => {
            const separator = recipientAssetKey.indexOf(":");
            return normalizePathAsset(
              separator === -1
                ? recipientAssetKey
                : recipientAssetKey.slice(0, separator),
              separator === -1
                ? null
                : recipientAssetKey.slice(separator + 1),
            );
          })()
        : sendAsset;
      const isCrossAsset = !isSamePathAsset(sendAsset, destinationAsset);

      // For strict-receive cross-asset payments the entered amount is the
      // destination amount, so the source spend is validated against the quote.
      if (isCrossAsset && values.sendMode === "strict-receive") {
        return;
      }

      const spendCheck = checkSpendableBalance({
        amount: parsedAmount.normalized,
        balance: selectedAsset.balance,
        assetCode: selectedAsset.code,
        feeXlm: DEFAULT_BASE_FEE_XLM,
        minReserveXlm: selectedAsset.minReserve,
      });

      if (!spendCheck.allowed && spendCheck.message) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["amount"],
          message: spendCheck.message,
        });
      }
    });
}

export default function NewPaymentPage({
  balances: providedBalances,
  recentRecipients = DEFAULT_RECENT_RECIPIENTS,
  recipientAssets: recipientAssetsProp,
  hasTransactionDetailRoute = false,
  onSubmitPayment,
}: NewPaymentPageProps = {}) {
  const { address, network, getActionState } = useWallet();
  const signActionState = getActionState("signTransaction");
  const mockPaymentsEnabled = isMockPaymentsEnabled();

  const [currentStep, setCurrentStep] = useState<WizardStep>("recipient");
  const [paymentResult, setPaymentResult] =
    useState<CreatePaymentResult | null>(null);
  const [recipientStatus, setRecipientStatus] =
    useState<RecipientAccountStatus | null>(null);
  const [signingCancelled, setSigningCancelled] = useState(false);
  const [liveBalances, setLiveBalances] = useState<
    readonly AccountAssetBalance[] | null
  >(null);
  const [balancesLoading, setBalancesLoading] = useState(false);
  const [balancesError, setBalancesError] = useState<string | null>(null);
  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const schedulerRef = useRef<PathQuoteScheduler | null>(null);
  if (!schedulerRef.current) {
    schedulerRef.current = createPathQuoteScheduler({
      fetchQuote: (params) => fetchPathQuote(params),
    });
  }

  const [fetchedRecipientAssets, setFetchedRecipientAssets] = useState<
    readonly PathAsset[] | null
  >(null);
  const [recipientAssetsLoading, setRecipientAssetsLoading] = useState(false);
  const [quoteState, setQuoteState] = useState<{
    key: string;
    quote: PathQuote | null;
    loading: boolean;
    error: string | null;
  }>({ key: "", quote: null, loading: false, error: null });
  const [nowMs, setNowMs] = useState(() => Date.now());

  const balances = useMemo<readonly AccountAssetBalance[]>(() => {
    if (providedBalances) return providedBalances;
    if (mockPaymentsEnabled) return DEFAULT_ACCOUNT_BALANCES;
    return liveBalances ?? [];
  }, [providedBalances, mockPaymentsEnabled, liveBalances]);

  const submitPaymentHandler = onSubmitPayment
    ? onSubmitPayment
    : mockPaymentsEnabled
      ? createPayment
      : submitPayment;

  useEffect(() => {
    if (providedBalances || mockPaymentsEnabled) {
      setBalancesLoading(false);
      setBalancesError(null);
      return;
    }

    if (!address) {
      setLiveBalances([]);
      setBalancesLoading(false);
      setBalancesError(null);
      return;
    }

    if (!isHorizonNetworkId(network.id)) {
      setLiveBalances([]);
      setBalancesLoading(false);
      setBalancesError(`Account balances are unavailable on network "${network.id}".`);
      return;
    }

    const controller = new AbortController();
    setBalancesLoading(true);
    setBalancesError(null);

    getAccount(address, network, controller.signal)
      .then((account) => {
        setLiveBalances(mapHorizonAccountToAssetBalances(account));
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        if (error instanceof HorizonAccountNotFoundError) {
          setLiveBalances([]);
          setBalancesError(
            "Your account is not funded on this network yet.",
          );
          return;
        }
        setLiveBalances([]);
        setBalancesError(
          error instanceof Error
            ? error.message
            : "Could not load your Stellar account balances.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setBalancesLoading(false);
        }
      });

    return () => controller.abort();
  }, [address, network, providedBalances, mockPaymentsEnabled]);

  const schema = useMemo(
    () => createPaymentFormSchema(address, balances),
    [address, balances],
  );

  const defaultAssetCode = balances[0]?.code ?? "XLM";

  const form = useForm<PaymentFormValues>({
    resolver: zodResolver(schema) as Resolver<PaymentFormValues>,
    mode: "onChange",
    defaultValues: {
      recipient: "",
      memo: "",
      assetCode: defaultAssetCode,
      recipientAsset: "",
      sendMode: "strict-send",
      slippagePercent: DEFAULT_SLIPPAGE_PERCENT,
      amount: "",
    },
  });

  const {
    register,
    watch,
    getValues,
    setValue,
    setError,
    trigger,
    reset: resetForm,
    formState: { errors },
  } = form;

  const watchedRecipient = watch("recipient");
  const watchedMemo = watch("memo");
  const watchedAssetCode = watch("assetCode");
  const watchedRecipientAsset = watch("recipientAsset");
  const watchedSendMode = watch("sendMode");
  const watchedSlippagePercent = watch("slippagePercent");
  const watchedAmount = watch("amount");

  // Keep the selected asset valid once live balances finish loading.
  useEffect(() => {
    if (balances.length === 0) return;
    const current = getValues("assetCode");
    const stillAvailable = balances.some(
      (asset) => asset.code.toUpperCase() === current.trim().toUpperCase(),
    );
    if (!stillAvailable) {
      setValue("assetCode", balances[0].code, { shouldValidate: false });
    }
  }, [balances, getValues, setValue]);

  // Re-validate recipient and amount when connected wallet address changes
  useEffect(() => {
    if (watchedRecipient.trim().length > 0) {
      void trigger("recipient");
    }
  }, [address, watchedRecipient, trigger]);

  // On-chain recipient verification (SEP-0029 memo, funding, trustlines)
  useEffect(() => {
    const trimmed = watchedRecipient.trim();
    if (!trimmed || !isValidStellarAddress(trimmed)) {
      setRecipientStatus(null);
      return;
    }

    const controller = new AbortController();
    let active = true;

    void checkRecipientAccount(trimmed, network, { signal: controller.signal })
      .then((status) => {
        if (active) setRecipientStatus(status);
      })
      .catch(() => {
        if (active) setRecipientStatus(null);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [watchedRecipient, network]);

  const recipientEval = useMemo(
    () => evaluateRecipientPayment(recipientStatus, watchedAssetCode, watchedMemo),
    [recipientStatus, watchedAssetCode, watchedMemo],
  );

  // Track unsaved changes while the user has entered data and hasn't completed the payment
  const hasUnsavedInput =
    currentStep !== "result" &&
    (watchedRecipient.trim().length > 0 ||
      watchedAmount.trim().length > 0 ||
      watchedMemo.trim().length > 0);

  const { clearDirty } = useUnsavedChangesGuard(hasUnsavedInput, {
    message: "You have unsaved changes. Leave this page and discard them?",
  });
  useDirtyGuard(hasUnsavedInput);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      schedulerRef.current?.cancel();
    };
  }, []);

  const selectedAsset = useMemo(
    () =>
      balances.find(
        (b) => b.code.toUpperCase() === watchedAssetCode.trim().toUpperCase(),
      ) ?? balances[0],
    [balances, watchedAssetCode],
  );

  const sendPathAsset = useMemo<PathAsset | null>(
    () =>
      selectedAsset
        ? normalizePathAsset(selectedAsset.code, selectedAsset.issuer)
        : null,
    [selectedAsset],
  );

  const recipientAssetOptions = useMemo<readonly PathAsset[]>(() => {
    if (recipientAssetsProp) {
      return recipientAssetsProp.map((asset) =>
        normalizePathAsset(asset.code, asset.issuer),
      );
    }
    if (fetchedRecipientAssets && fetchedRecipientAssets.length > 0) {
      return fetchedRecipientAssets;
    }
    return balances.map((asset) =>
      normalizePathAsset(asset.code, asset.issuer),
    );
  }, [balances, fetchedRecipientAssets, recipientAssetsProp]);

  const selectedRecipientAsset = useMemo<PathAsset | null>(() => {
    const key = watchedRecipientAsset.trim();
    if (key) {
      const exact = recipientAssetOptions.find(
        (asset) => pathAssetKey(asset) === key,
      );
      if (exact) return exact;
      const code = key.split(":")[0].toUpperCase();
      const byCode = recipientAssetOptions.find(
        (asset) => asset.code === code,
      );
      if (byCode) return byCode;
    }
    if (sendPathAsset) {
      const same =
        recipientAssetOptions.find((asset) =>
          isSamePathAsset(asset, sendPathAsset),
        ) ??
        recipientAssetOptions.find((asset) => asset.code === sendPathAsset.code);
      if (same) return same;
    }
    return recipientAssetOptions[0] ?? null;
  }, [recipientAssetOptions, sendPathAsset, watchedRecipientAsset]);

  const isCrossAsset = Boolean(
    sendPathAsset &&
      selectedRecipientAsset &&
      !isSamePathAsset(sendPathAsset, selectedRecipientAsset),
  );

  // Load the assets the recipient trusts from Horizon while on the amount step.
  useEffect(() => {
    if (currentStep !== "amount" || recipientAssetsProp) return;
    const recipient = watchedRecipient.trim();
    if (!isValidStellarAddress(recipient)) return;

    const controller = new AbortController();
    setRecipientAssetsLoading(true);
    fetchRecipientAssets(recipient, network, controller.signal)
      .then((assets) => {
        if (controller.signal.aborted) return;
        setFetchedRecipientAssets(
          assets.map((asset) => normalizePathAsset(asset.code, asset.issuer)),
        );
        setRecipientAssetsLoading(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof Error && error.name === "AbortError") return;
        setRecipientAssetsLoading(false);
      });
    return () => controller.abort();
  }, [currentStep, network, recipientAssetsProp, watchedRecipient]);

  // Keep the stored recipient asset aligned with the displayed selection.
  useEffect(() => {
    if (currentStep !== "amount" || !selectedRecipientAsset) return;
    const key = pathAssetKey(selectedRecipientAsset);
    if (watchedRecipientAsset.trim() !== key) {
      setValue("recipientAsset", key, { shouldValidate: true });
    }
  }, [
    currentStep,
    selectedRecipientAsset,
    setValue,
    watchedRecipientAsset,
  ]);

  const parsedAmountInput = useMemo(
    () => parseAmountToStroops(watchedAmount, { allowZero: false }),
    [watchedAmount],
  );

  const quoteParams = useMemo<Omit<FetchPathQuoteParams, "signal"> | null>(() => {
    if (
      !isCrossAsset ||
      !address ||
      !sendPathAsset ||
      !selectedRecipientAsset ||
      !parsedAmountInput.ok
    ) {
      return null;
    }
    return {
      network,
      mode: watchedSendMode,
      sourceAccount: address,
      destinationAccount: watchedRecipient.trim(),
      sourceAsset: sendPathAsset,
      destinationAsset: selectedRecipientAsset,
      amount: parsedAmountInput.normalized,
    };
  }, [
    address,
    isCrossAsset,
    network,
    parsedAmountInput,
    selectedRecipientAsset,
    sendPathAsset,
    watchedRecipient,
    watchedSendMode,
  ]);

  const quoteKey = useMemo(() => {
    if (!quoteParams) return null;
    return JSON.stringify({
      networkId: quoteParams.network.id,
      mode: quoteParams.mode,
      sourceAccount: quoteParams.sourceAccount,
      destinationAccount: quoteParams.destinationAccount,
      sourceAsset: pathAssetKey(quoteParams.sourceAsset),
      destinationAsset: pathAssetKey(quoteParams.destinationAsset),
      amount: quoteParams.amount,
    });
  }, [quoteParams]);

  useEffect(() => {
    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    if (!quoteKey || !quoteParams) {
      scheduler.cancel();
      return;
    }
    const key = quoteKey;
    scheduler.schedule(quoteParams, {
      onLoading: () => {
        setQuoteState({ key, quote: null, loading: true, error: null });
      },
      onQuote: (quote) => {
        setQuoteState({ key, quote, loading: false, error: null });
        setNowMs(Date.now());
      },
      onError: (error) => {
        setQuoteState({
          key,
          quote: null,
          loading: false,
          error:
            error instanceof Error && error.message
              ? error.message
              : "Could not fetch a conversion path.",
        });
      },
    });
    return () => scheduler.cancel();
    // quoteParams is represented by quoteKey; avoid refetching on object identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);

  const activeQuoteState =
    quoteKey && quoteState.key === quoteKey ? quoteState : null;
  const activeQuote = activeQuoteState?.quote ?? null;
  const quoteLoading =
    quoteKey !== null && (!activeQuoteState || activeQuoteState.loading);
  const quoteError = activeQuoteState?.error ?? null;

  useEffect(() => {
    if (!activeQuote) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeQuote]);

  const slippageBps = useMemo(() => {
    try {
      return slippagePercentToBps(
        watchedSlippagePercent || DEFAULT_SLIPPAGE_PERCENT,
      );
    } catch {
      return null;
    }
  }, [watchedSlippagePercent]);

  const quoteBounds = useMemo(
    () =>
      activeQuote && slippageBps !== null
        ? getQuoteBounds(activeQuote, slippageBps)
        : null,
    [activeQuote, slippageBps],
  );

  const quoteSecondsLeft = activeQuote
    ? Math.max(
        0,
        Math.ceil(
          (activeQuote.fetchedAt + PATH_QUOTE_TTL_MS - nowMs) / 1000,
        ),
      )
    : 0;
  const quoteExpired = activeQuote !== null && quoteSecondsLeft === 0;

  const effectiveSourceAmount = isCrossAsset
    ? (quoteBounds?.sendMax ?? "")
    : watchedAmount;

  const maxSpendable = useMemo(() => {
    if (!selectedAsset) return "0";
    return getMaxSpendableAmount({
      balance: selectedAsset.balance,
      assetCode: selectedAsset.code,
      feeXlm: DEFAULT_BASE_FEE_XLM,
      minReserveXlm: selectedAsset.minReserve,
    });
  }, [selectedAsset]);

  const spendCheck = useMemo(() => {
    if (!selectedAsset || !effectiveSourceAmount.trim()) return null;
    return checkSpendableBalance({
      amount: effectiveSourceAmount,
      balance: selectedAsset.balance,
      assetCode: selectedAsset.code,
      feeXlm: DEFAULT_BASE_FEE_XLM,
      minReserveXlm: selectedAsset.minReserve,
    });
  }, [effectiveSourceAmount, selectedAsset]);

  const normalizedAmountDisplay = useMemo(() => {
    const parsed = parseAmountToStroops(watchedAmount, { allowZero: false });
    return parsed.ok ? parsed.normalized : watchedAmount.trim() || "0";
  }, [watchedAmount]);

  const totalDebitDisplay = useMemo(() => {
    if (!selectedAsset) return `${normalizedAmountDisplay}`;
    const parsed = parseAmountToStroops(effectiveSourceAmount, {
      allowZero: false,
    });
    if (!parsed.ok) return `${normalizedAmountDisplay} ${selectedAsset.code}`;
    if (selectedAsset.code.toUpperCase() === "XLM") {
      return `${addAmounts(parsed.normalized, DEFAULT_BASE_FEE_XLM)} XLM`;
    }
    return `${parsed.normalized} ${selectedAsset.code} + ${DEFAULT_BASE_FEE_XLM} XLM`;
  }, [effectiveSourceAmount, selectedAsset, normalizedAmountDisplay]);

  const {
    isPending: isSubmitting,
    error: submitError,
    run: runSubmitPayment,
    reset: resetSubmitError,
  } = usePendingAction({
    genericErrorMessage:
      "Payment could not be completed. Please review your details and try again.",
  });

  const handleGoToAmount = async () => {
    const valid = await trigger(["recipient", "memo"]);
    if (!valid) return;
    if (recipientEval.blocked && recipientEval.blockReason) {
      form.setError("memo", {
        type: "manual",
        message: recipientEval.blockReason,
      });
      return;
    }
    setCurrentStep("amount");
  };

  const handleGoToReview = async () => {
    const valid = await trigger(["assetCode", "amount"]);
    if (valid) {
      resetSubmitError();
      setSigningCancelled(false);
      setCurrentStep("review");
    const valid = await trigger([
      "assetCode",
      "recipientAsset",
      "sendMode",
      "slippagePercent",
      "amount",
    ]);
    if (!valid) return;

    if (isCrossAsset) {
      if (quoteLoading || !activeQuote || !quoteBounds) {
        setError("amount", {
          type: "manual",
          message: quoteError ?? "Waiting for a path quote before continuing.",
        });
        return;
      }
      if (!selectedAsset) return;
      const quoteSpendCheck = checkSpendableBalance({
        amount: quoteBounds.sendMax,
        balance: selectedAsset.balance,
        assetCode: selectedAsset.code,
        feeXlm: DEFAULT_BASE_FEE_XLM,
        minReserveXlm: selectedAsset.minReserve,
      });
      if (!quoteSpendCheck.allowed) {
        setError("amount", {
          type: "manual",
          message:
            quoteSpendCheck.message ??
            "Insufficient balance for this cross-asset payment.",
        });
        return;
      }
    }

    resetSubmitError();
    setCurrentStep("review");
  };

  const handleRefreshQuote = () => {
    if (!quoteParams || !quoteKey) return;
    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    const key = quoteKey;
    scheduler.refresh(quoteParams, {
      onLoading: () => {
        setQuoteState({ key, quote: null, loading: true, error: null });
      },
      onQuote: (quote) => {
        setQuoteState({ key, quote, loading: false, error: null });
        setNowMs(Date.now());
      },
      onError: (error) => {
        setQuoteState({
          key,
          quote: null,
          loading: false,
          error:
            error instanceof Error && error.message
              ? error.message
              : "Could not fetch a conversion path.",
        });
      },
    });
  };

  const handleSendModeChange = (mode: PaymentSendMode) => {
    setValue("sendMode", mode, {
      shouldDirty: true,
      shouldTouch: true,
      shouldValidate: true,
    });
  };

  const handleRecipientAssetChange = (assetKey: string) => {
    setValue("recipientAsset", assetKey, {
      shouldDirty: true,
      shouldTouch: true,
      shouldValidate: true,
    });
  };

  const handleSelectRecipient = (recipientAddress: string) => {
    setValue("recipient", recipientAddress, {
      shouldDirty: true,
      shouldTouch: true,
      shouldValidate: true,
    });
  };

  const handleQrScan = (result: QrScanResult) => {
    if (result.kind === "address") {
      handleSelectRecipient(result.address);
      return;
    }

    const { payment } = result;
    handleSelectRecipient(payment.destination);
    if (payment.amount) {
      setValue("amount", payment.amount, {
        shouldDirty: true,
        shouldTouch: true,
        shouldValidate: true,
      });
    }
    if (payment.assetCode) {
      const matchingAsset = balances.find(
        (asset) => asset.code.toUpperCase() === payment.assetCode?.toUpperCase(),
      );
      if (matchingAsset) {
        setValue("assetCode", matchingAsset.code, {
          shouldDirty: true,
          shouldTouch: true,
          shouldValidate: true,
        });
      }
    }
    if (payment.memo) {
      setValue("memo", payment.memo.slice(0, 28), {
        shouldDirty: true,
        shouldTouch: true,
        shouldValidate: true,
      });
    }
  };

  const handleUseMaxAmount = () => {
    setValue("amount", maxSpendable, {
      shouldDirty: true,
      shouldTouch: true,
      shouldValidate: true,
    });
  };

  const handleAssetChange = (newAssetCode: string) => {
    setValue("assetCode", newAssetCode, {
      shouldDirty: true,
      shouldTouch: true,
      shouldValidate: true,
    });
    const matchingRecipientAsset = recipientAssetOptions.find(
      (asset) => asset.code.toUpperCase() === newAssetCode.toUpperCase(),
    );
    if (matchingRecipientAsset) {
      setValue("recipientAsset", pathAssetKey(matchingRecipientAsset), {
        shouldDirty: true,
        shouldTouch: true,
        shouldValidate: true,
      });
    }
    if (watchedAmount.trim().length > 0) {
      void trigger("amount");
    }
  };

  const executePaymentSubmission = async () => {
    const currentSignState = getActionState("signTransaction");
    if (!currentSignState.enabled || !address || recipientEval.blocked) {
      return;
    }

    await runSubmitPayment(async () => {
      const isAllValid = await trigger();
      if (!isAllValid) {
        return;
      }

      setSigningCancelled(false);
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const values = form.getValues();
      const selectedForSubmit = balances.find(
        (asset) =>
          asset.code.toUpperCase() ===
          values.assetCode.trim().toUpperCase(),
      );
      const assetIssuer =
        selectedForSubmit &&
        selectedForSubmit.code.toUpperCase() !== "XLM" &&
        selectedForSubmit.issuer.startsWith("G") &&
        isValidStellarAddress(selectedForSubmit.issuer)
          ? selectedForSubmit.issuer
          : undefined;

      try {
        const result = await submitPaymentHandler(
          {
            senderAddress: address,
            recipient: values.recipient,
            assetCode: values.assetCode,
            amount: values.amount,
            ...(assetIssuer ? { assetIssuer } : {}),
            ...(values.memo.trim() ? { memo: values.memo.trim() } : {}),
            networkId: network.id,
          },
          {
            signal: controller.signal,
            balances,
          },
        );

        clearDirty();
        setPaymentResult(result);
        setCurrentStep("result");
      } catch (error) {
        if (error instanceof FreighterUserRejectedError) {
          setSigningCancelled(true);
          return;
        }
        throw error;
      }
      const balanceForSend = balances.find(
        (asset) =>
          asset.code.toUpperCase() ===
          values.assetCode.trim().toUpperCase(),
      );
      const sendAssetForValues = balanceForSend
        ? normalizePathAsset(balanceForSend.code, balanceForSend.issuer)
        : sendPathAsset;
      const destinationKey = values.recipientAsset.trim();
      const destinationAssetForValues =
        recipientAssetOptions.find(
          (asset) => pathAssetKey(asset) === destinationKey,
        ) ?? selectedRecipientAsset;
      const isCrossAssetForValues = Boolean(
        sendAssetForValues &&
          destinationAssetForValues &&
          !isSamePathAsset(sendAssetForValues, destinationAssetForValues),
      );
      const bps = slippagePercentToBps(
        values.slippagePercent || DEFAULT_SLIPPAGE_PERCENT,
      );

      let paymentInput: CreatePaymentInput = {
        senderAddress: address,
        recipient: values.recipient,
        assetCode: values.assetCode,
        amount: values.amount,
        ...(values.memo.trim() ? { memo: values.memo.trim() } : {}),
        networkId: network.id,
      };

      if (isCrossAssetForValues) {
        if (!sendAssetForValues || !destinationAssetForValues) {
          throw new Error("Select the asset the recipient receives.");
        }
        const parsedValueAmount = parseAmountToStroops(values.amount, {
          allowZero: false,
        });
        if (!parsedValueAmount.ok) {
          throw new Error(parsedValueAmount.message);
        }
        const pathParams: Omit<FetchPathQuoteParams, "signal"> = {
          network,
          mode: values.sendMode,
          sourceAccount: address,
          destinationAccount: values.recipient.trim(),
          sourceAsset: sendAssetForValues,
          destinationAsset: destinationAssetForValues,
          amount: parsedValueAmount.normalized,
        };

        let quoteForSigning = activeQuote;
        if (
          !quoteForSigning ||
          isPathQuoteStale(quoteForSigning, Date.now())
        ) {
          quoteForSigning = await fetchPathQuote({
            ...pathParams,
            signal: controller.signal,
          });
          setQuoteState({
            key: quoteKey ?? "",
            quote: quoteForSigning,
            loading: false,
            error: null,
          });
          setNowMs(Date.now());
        }

        const signingBounds = getQuoteBounds(quoteForSigning, bps);
        paymentInput = {
          ...paymentInput,
          amount:
            values.sendMode === "strict-receive"
              ? signingBounds.sendMax
              : signingBounds.sendAmount,
          destinationAssetCode: destinationAssetForValues.code,
          ...(destinationAssetForValues.issuer
            ? { destinationAssetIssuer: destinationAssetForValues.issuer }
            : {}),
          destinationAmount:
            values.sendMode === "strict-receive"
              ? signingBounds.destinationAmount
              : signingBounds.destMin,
          sendMode: values.sendMode,
          slippageBps: bps,
        };

        try {
          const result = await onSubmitPayment(paymentInput, {
            signal: controller.signal,
            balances,
          });
          clearDirty();
          setPaymentResult(result);
          setCurrentStep("result");
          return;
        } catch (error) {
          if (isPathPaymentReQuoteError(error)) {
            try {
              const refreshed = await fetchPathQuote({
                ...pathParams,
                signal: controller.signal,
              });
              setQuoteState({
                key: quoteKey ?? "",
                quote: refreshed,
                loading: false,
                error: null,
              });
              setNowMs(Date.now());
            } catch {
              setQuoteState({
                key: quoteKey ?? "",
                quote: null,
                loading: false,
                error:
                  "The exchange rate moved and a fresh quote could not be loaded. Refresh the quote and try again.",
              });
            }
            throw new Error(PATH_PAYMENT_REQUOTE_MESSAGE);
          }
          throw error;
        }
      }

      const result = await onSubmitPayment(paymentInput, {
        signal: controller.signal,
        balances,
      });

      clearDirty();
      setPaymentResult(result);
      setCurrentStep("result");
    });
  };

  const handleSendAnother = () => {
    resetSubmitError();
    setSigningCancelled(false);
    setPaymentResult(null);
    schedulerRef.current?.cancel();
    setQuoteState({ key: "", quote: null, loading: false, error: null });
    setFetchedRecipientAssets(null);
    resetForm({
      recipient: "",
      memo: "",
      assetCode: defaultAssetCode,
      recipientAsset: "",
      sendMode: "strict-send",
      slippagePercent: DEFAULT_SLIPPAGE_PERCENT,
      amount: "",
    });
    setCurrentStep("recipient");
  };

  const formId = useId();
  const recipientInputId = `${formId}-recipient`;
  const recipientErrorId = `${formId}-recipient-error`;
  const recipientHintId = `${formId}-recipient-hint`;
  const memoInputId = `${formId}-memo`;
  const memoErrorId = `${formId}-memo-error`;
  const memoHintId = `${formId}-memo-hint`;
  const assetSelectId = `${formId}-asset`;
  const recipientAssetSelectId = `${formId}-recipient-asset`;
  const slippageInputId = `${formId}-slippage`;
  const amountInputId = `${formId}-amount`;
  const amountErrorId = `${formId}-amount-error`;
  const amountHintId = `${formId}-amount-hint`;
  const signGateReasonId = `${formId}-sign-gate-reason`;

  const currentStepIndex = WIZARD_STEPS.findIndex((s) => s.id === currentStep);

  const transactionHref =
    paymentResult && hasTransactionDetailRoute
      ? `/transactions/${encodeURIComponent(paymentResult.id)}`
      : "/transactions";

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-8">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-zinc-900 dark:text-white sm:text-3xl">
              Send Stellar Payment
            </h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              Transfer assets across the Stellar network with instant finality
              and sub-cent fees.
            </p>
          </div>
          <Link
            href="/dashboard"
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:border-zinc-800 dark:bg-[#111111] dark:text-zinc-200 dark:hover:bg-zinc-900"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Dashboard
          </Link>
        </div>

        {/* Step Indicator */}
        <nav aria-label="Payment wizard steps" className="mt-6">
          <ol className="grid grid-cols-4 gap-2 sm:gap-4">
            {WIZARD_STEPS.map((step, index) => {
              const isCurrent = step.id === currentStep;
              const isCompleted = index < currentStepIndex;

              return (
                <li
                  key={step.id}
                  aria-current={isCurrent ? "step" : undefined}
                  className={cn(
                    "flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-medium transition-colors sm:text-sm",
                    isCurrent
                      ? "border-blue-600 bg-blue-50/80 text-blue-900 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-200"
                      : isCompleted
                        ? "border-emerald-600/40 bg-emerald-50/50 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/20 dark:text-emerald-300"
                        : "border-zinc-200 bg-zinc-50/60 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                      isCurrent
                        ? "bg-blue-600 text-white dark:bg-blue-500 dark:text-zinc-950"
                        : isCompleted
                          ? "bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950"
                          : "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
                    )}
                  >
                    {step.stepNumber}
                  </span>
                  <span className="truncate font-semibold">{step.label}</span>
                </li>
              );
            })}
          </ol>
        </nav>
      </div>

      {/* Step 1: Recipient */}
      {currentStep === "recipient" && (
        <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-xl text-zinc-900 dark:text-white">
              <UserCheck className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              Step 1: Recipient Details
            </CardTitle>
            <CardDescription>
              Enter a destination Stellar public key (`G...`) or muxed address
              (`M...`), or pick from your recent recipients.
            </CardDescription>
          </CardHeader>

          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void handleGoToAmount();
            }}
          >
            <CardContent className="space-y-6">
              <div className="space-y-2">
                <Label htmlFor={recipientInputId} required>
                  Recipient Stellar Address
                </Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id={recipientInputId}
                    type="text"
                    autoComplete="off"
                    placeholder="G... or M..."
                    error={Boolean(errors.recipient)}
                    descriptionId={recipientHintId}
                    errorId={recipientErrorId}
                    {...register("recipient")}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    className="shrink-0 gap-2"
                    onClick={() => setIsQrScannerOpen(true)}
                  >
                    <QrCode className="h-4 w-4" aria-hidden="true" />
                    Scan QR
                  </Button>
                </div>
                <p
                  id={recipientHintId}
                  className="text-xs text-zinc-500 dark:text-zinc-400"
                >
                  Supports 56-character Ed25519 (`G...`) and 69-character muxed
                  (`M...`) Stellar addresses.
                </p>
                {errors.recipient && (
                  <p
                    id={recipientErrorId}
                    role="alert"
                    className="text-sm font-medium text-red-600 dark:text-red-400"
                  >
                    {errors.recipient.message}
                  </p>
                )}
              </div>

              {recentRecipients.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Recent Recipients
                  </p>
                  <div
                    role="group"
                    aria-label="Recent recipients"
                    className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                  >
                    {recentRecipients.map((item) => {
                      const isSelected =
                        watchedRecipient.trim().toUpperCase() ===
                        item.address.toUpperCase();
                      return (
                        <button
                          key={item.address}
                          type="button"
                          onClick={() => handleSelectRecipient(item.address)}
                          aria-pressed={isSelected}
                          className={cn(
                            "flex flex-col items-start rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600",
                            isSelected
                              ? "border-blue-600 bg-blue-50/70 text-blue-950 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-100"
                              : "border-zinc-200 bg-zinc-50/50 text-zinc-800 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-200 dark:hover:bg-zinc-800",
                          )}
                        >
                          <span className="text-sm font-semibold">
                            {item.label}
                          </span>
                          <span className="mt-0.5 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                            {truncateStellarAddress(item.address, 6, 6)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor={memoInputId} required={Boolean(recipientStatus?.memoRequired)}>
                  {recipientStatus?.memoRequired ? "Memo (Required)" : "Memo (Optional)"}
                </Label>
                <Input
                  id={memoInputId}
                  type="text"
                  autoComplete="off"
                  placeholder="Invoice #1042 or reference note"
                  error={Boolean(errors.memo) || recipientEval.blocked}
                  descriptionId={memoHintId}
                  errorId={memoErrorId}
                  {...register("memo")}
                />
                <p
                  id={memoHintId}
                  className="text-xs text-zinc-500 dark:text-zinc-400"
                >
                  Public Stellar text memo (up to 28 characters).
                </p>
                {recipientEval.blocked && recipientEval.blockReason && (
                  <div
                    role="alert"
                    data-testid="memo-required-block"
                    className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-200"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{recipientEval.blockReason}</span>
                  </div>
                )}
                {errors.memo && !recipientEval.blocked && (
                  <p
                    id={memoErrorId}
                    role="alert"
                    className="text-sm font-medium text-red-600 dark:text-red-400"
                  >
                    {errors.memo.message}
                  </p>
                )}
              </div>
            </CardContent>

            <CardFooter className="mt-6 flex justify-end border-t border-zinc-100 pt-6 dark:border-zinc-800">
              <Button type="submit" size="lg" disabled={recipientEval.blocked}>
                Continue to Amount
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </CardFooter>
          </form>
        </Card>
      )}

      {/* Step 2: Amount & Asset */}
      {currentStep === "amount" && (
        <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-xl text-zinc-900 dark:text-white">
              <Coins className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              Step 2: Asset & Amount
            </CardTitle>
            <CardDescription>
              Choose an asset from your account balances and specify the amount
              to send (up to 7 decimal places).
            </CardDescription>
          </CardHeader>

          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void handleGoToReview();
            }}
          >
            <CardContent className="space-y-6">
              {balancesLoading && (
                <p
                  role="status"
                  data-testid="balances-loading"
                  className="rounded-xl border border-blue-200 bg-blue-50/60 px-4 py-3 text-sm text-blue-900 dark:border-blue-500/30 dark:bg-blue-950/30 dark:text-blue-200"
                >
                  Loading your Stellar account balances…
                </p>
              )}
              {balancesError && (
                <p
                  role="alert"
                  data-testid="balances-error"
                  className="rounded-xl border border-red-200 bg-red-50/60 px-4 py-3 text-sm text-red-900 dark:border-red-500/30 dark:bg-red-950/30 dark:text-red-200"
                >
                  {balancesError}
                </p>
              )}
              <div className="space-y-2">
                <Label htmlFor={assetSelectId} required>
                  Asset
                </Label>
                <select
                  id={assetSelectId}
                  value={watchedAssetCode}
                  onChange={(e) => handleAssetChange(e.target.value)}
                  className="flex h-10 w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
                >
                  {balances.map((asset) => (
                    <option key={asset.code} value={asset.code}>
                      {asset.code} — {asset.name} (Balance: {asset.balance}{" "}
                      {asset.code})
                    </option>
                  ))}
                </select>
                {errors.assetCode && (
                  <p
                    role="alert"
                    className="text-sm font-medium text-red-600 dark:text-red-400"
                  >
                    {errors.assetCode.message}
                  </p>
                )}
              </div>

              {recipientEval.warnings.length > 0 && (
                <div
                  role="status"
                  data-testid="recipient-onchain-warnings"
                  className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  <AlertTriangle
                    className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400"
                    aria-hidden="true"
                  />
                  <ul className="space-y-1">
                    {recipientEval.warnings.map((warning, idx) => (
                      <li key={idx}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}

              {selectedAsset && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50/70 px-4 py-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                  <div>
                    <span className="text-zinc-500 dark:text-zinc-400">
                      Available Balance:{" "}
                    </span>
                    <span
                      data-testid="selected-asset-balance"
                      className="font-mono font-semibold text-zinc-900 dark:text-white"
                    >
                      {selectedAsset.balance} {selectedAsset.code}
                    </span>
                    {selectedAsset.code.toUpperCase() === "XLM" && (
                      <span className="ml-2 text-zinc-500 dark:text-zinc-400">
                        (Min reserve: {selectedAsset.minReserve} XLM)
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-zinc-500 dark:text-zinc-400">
                      Max spendable:{" "}
                      <strong className="font-mono text-zinc-800 dark:text-zinc-200">
                        {maxSpendable} {selectedAsset.code}
                      </strong>
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleUseMaxAmount}
                    >
                      Use Max
                    </Button>
                  </div>
                </div>
              )}

              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-zinc-900 dark:text-white">
                  Send mode
                </legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label
                    htmlFor={`${formId}-mode-strict-send`}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm",
                      watchedSendMode === "strict-send"
                        ? "border-blue-600 bg-blue-50/70 text-blue-950 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-100"
                        : "border-zinc-200 bg-zinc-50/50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-300",
                    )}
                  >
                    <input
                      id={`${formId}-mode-strict-send`}
                      type="radio"
                      name={`${formId}-send-mode`}
                      value="strict-send"
                      checked={watchedSendMode === "strict-send"}
                      onChange={() => handleSendModeChange("strict-send")}
                    />
                    <span>I send exactly</span>
                  </label>
                  <label
                    htmlFor={`${formId}-mode-strict-receive`}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm",
                      watchedSendMode === "strict-receive"
                        ? "border-blue-600 bg-blue-50/70 text-blue-950 dark:border-blue-400 dark:bg-blue-950/40 dark:text-blue-100"
                        : "border-zinc-200 bg-zinc-50/50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-300",
                    )}
                  >
                    <input
                      id={`${formId}-mode-strict-receive`}
                      type="radio"
                      name={`${formId}-send-mode`}
                      value="strict-receive"
                      checked={watchedSendMode === "strict-receive"}
                      onChange={() => handleSendModeChange("strict-receive")}
                    />
                    <span>They receive exactly</span>
                  </label>
                </div>
              </fieldset>

              <div className="space-y-2">
                <Label htmlFor={recipientAssetSelectId} required>
                  Recipient receives
                </Label>
                <select
                  id={recipientAssetSelectId}
                  value={
                    selectedRecipientAsset
                      ? pathAssetKey(selectedRecipientAsset)
                      : ""
                  }
                  onChange={(e) =>
                    handleRecipientAssetChange(e.target.value)
                  }
                  className="flex h-10 w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-white"
                >
                  {recipientAssetOptions.map((asset) => (
                    <option key={pathAssetKey(asset)} value={pathAssetKey(asset)}>
                      {asset.code}
                      {asset.issuer ? ` — ${asset.issuer}` : " (native)"}
                    </option>
                  ))}
                </select>
                {recipientAssetsLoading && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Loading recipient assets…
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor={slippageInputId}>Slippage (%)</Label>
                <Input
                  id={slippageInputId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  error={Boolean(errors.slippagePercent)}
                  {...register("slippagePercent")}
                />
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Default 1%. Bounds the minimum received or maximum sent.
                </p>
                {errors.slippagePercent && (
                  <p
                    role="alert"
                    className="text-sm font-medium text-red-600 dark:text-red-400"
                  >
                    {errors.slippagePercent.message}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor={amountInputId} required>
                  {isCrossAsset && watchedSendMode === "strict-receive"
                    ? `Amount received (${selectedRecipientAsset?.code ?? "Asset"})`
                    : `Amount (${selectedAsset?.code ?? "Asset"})`}
                </Label>
                <Input
                  id={amountInputId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.0000000"
                  error={Boolean(errors.amount)}
                  descriptionId={amountHintId}
                  errorId={amountErrorId}
                  {...register("amount")}
                />
                <p
                  id={amountHintId}
                  className="text-xs text-zinc-500 dark:text-zinc-400"
                >
                  Stellar supports up to 7 decimal places (1 stroop = 0.0000001).
                </p>
                {errors.amount && (
                  <p
                    id={amountErrorId}
                    role="alert"
                    className="text-sm font-medium text-red-600 dark:text-red-400"
                  >
                    {errors.amount.message}
                  </p>
                )}
              </div>

              {isCrossAsset && (
                <div
                  data-testid="path-quote-panel"
                  className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 space-y-2 text-sm dark:border-zinc-800 dark:bg-zinc-900/30"
                >
                  {quoteLoading && (
                    <p role="status" className="text-zinc-600 dark:text-zinc-400">
                      Fetching path quote…
                    </p>
                  )}
                  {!quoteLoading && quoteError && (
                    <p
                      role="alert"
                      data-testid="path-quote-error"
                      className="font-medium text-red-600 dark:text-red-400"
                    >
                      {quoteError}
                    </p>
                  )}
                  {!quoteLoading && !quoteError && activeQuote && quoteBounds && (
                    <>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-zinc-600 dark:text-zinc-400">
                          Rate
                        </span>
                        <span
                          data-testid="quote-rate"
                          className="font-mono font-medium text-zinc-900 dark:text-white"
                        >
                          1 {sendPathAsset?.code} ≈ {getQuoteRate(activeQuote)}{" "}
                          {selectedRecipientAsset?.code}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-zinc-600 dark:text-zinc-400">
                          Path
                        </span>
                        <span
                          data-testid="quote-hops"
                          className="font-mono text-zinc-900 dark:text-white"
                        >
                          {[
                            sendPathAsset?.code,
                            ...activeQuote.path.map((hop) => hop.code),
                            selectedRecipientAsset?.code,
                          ]
                            .filter(Boolean)
                            .join(" → ")}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-zinc-600 dark:text-zinc-400">
                          Quote expiry
                        </span>
                        <span
                          data-testid="quote-expiry"
                          className="font-medium text-zinc-900 dark:text-white"
                        >
                          {quoteExpired
                            ? "Expired — refresh before signing"
                            : `Expires in ${quoteSecondsLeft}s`}
                        </span>
                      </div>
                      <p
                        data-testid="quote-bounds"
                        className="border-t border-zinc-200/70 pt-2 text-zinc-700 dark:border-zinc-800 dark:text-zinc-300"
                      >
                        {watchedSendMode === "strict-send"
                          ? `You send exactly ${quoteBounds.sendAmount} ${sendPathAsset?.code}; recipient receives at least ${quoteBounds.destMin} ${selectedRecipientAsset?.code}.`
                          : `You send up to ${quoteBounds.sendMax} ${sendPathAsset?.code}; recipient receives exactly ${quoteBounds.destinationAmount} ${selectedRecipientAsset?.code}.`}
                      </p>
                      {quoteExpired && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={handleRefreshQuote}
                        >
                          Refresh Quote
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Fee Preview Box */}
              <div
                aria-label="Fee preview"
                className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 space-y-2 text-sm dark:border-zinc-800 dark:bg-zinc-900/30"
              >
                <div className="flex items-center justify-between">
                  <span className="text-zinc-600 dark:text-zinc-400">
                    Estimated Network Fee
                  </span>
                  <span
                    data-testid="fee-preview-value"
                    className="font-mono font-medium text-zinc-900 dark:text-white"
                  >
                    {DEFAULT_BASE_FEE_XLM} XLM (100 stroops)
                  </span>
                </div>
                {spendCheck && spendCheck.allowed && selectedAsset && (
                  <div className="flex items-center justify-between border-t border-zinc-200/70 pt-2 dark:border-zinc-800">
                    <span className="text-zinc-600 dark:text-zinc-400">
                      Remaining {selectedAsset.code} Balance
                    </span>
                    <span
                      data-testid="remaining-balance-preview"
                      className="font-mono font-medium text-zinc-900 dark:text-white"
                    >
                      {spendCheck.remainingBalance} {selectedAsset.code}
                    </span>
                  </div>
                )}
              </div>
            </CardContent>

            <CardFooter className="mt-6 flex items-center justify-between gap-3 border-t border-zinc-100 pt-6 dark:border-zinc-800">
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => setCurrentStep("recipient")}
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Back
              </Button>
              <Button type="submit" size="lg">
                Review Payment
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </CardFooter>
          </form>
        </Card>
      )}

      {/* Step 3: Review & Sign */}
      {currentStep === "review" && (
        <Card className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-xl text-zinc-900 dark:text-white">
              <ShieldCheck className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              Step 3: Review & Sign Transaction
            </CardTitle>
            <CardDescription>
              Verify the recipient address, amount, and network fee before
              signing with your connected Stellar wallet.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-6">
            <dl className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 text-sm dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/40">
              <div className="flex flex-col gap-1 py-3 first:pt-0 sm:flex-row sm:items-center sm:justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">From Wallet</dt>
                <dd className="font-mono font-medium text-zinc-900 dark:text-white break-all">
                  {address ?? "Not connected"}
                </dd>
              </div>
              <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  To Recipient
                </dt>
                <dd
                  data-testid="review-recipient"
                  className="font-mono font-medium text-zinc-900 dark:text-white break-all"
                >
                  {watchedRecipient.trim().toUpperCase()}
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-zinc-500 dark:text-zinc-400">Network</dt>
                <dd className="font-medium text-zinc-900 dark:text-white">
                  {network.name}
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-zinc-500 dark:text-zinc-400">Amount</dt>
                <dd
                  data-testid="review-amount"
                  className="font-mono text-base font-bold text-zinc-900 dark:text-white"
                >
                  {normalizedAmountDisplay} {selectedAsset?.code}
                </dd>
              </div>
              {selectedAsset && (
                <div className="flex items-center justify-between py-1 -mt-2">
                  <dt className="sr-only">Fiat equivalent</dt>
                  <dd data-testid="review-amount-fiat">
                    <FiatLine
                      amount={normalizedAmountDisplay}
                      assetCode={selectedAsset.code}
                    />
              {isCrossAsset && activeQuote && quoteBounds ? (
                <>
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      {watchedSendMode === "strict-send"
                        ? "You Send Exactly"
                        : "You Send Up To"}
                    </dt>
                    <dd
                      data-testid="review-amount"
                      className="font-mono text-base font-bold text-zinc-900 dark:text-white"
                    >
                      {watchedSendMode === "strict-send"
                        ? quoteBounds.sendAmount
                        : quoteBounds.sendMax}{" "}
                      {sendPathAsset?.code}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      {watchedSendMode === "strict-send"
                        ? "Recipient Receives At Least"
                        : "Recipient Receives Exactly"}
                    </dt>
                    <dd
                      data-testid="review-receive-amount"
                      className="font-mono text-base font-bold text-zinc-900 dark:text-white"
                    >
                      {watchedSendMode === "strict-send"
                        ? quoteBounds.destMin
                        : quoteBounds.destinationAmount}{" "}
                      {selectedRecipientAsset?.code}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">Rate</dt>
                    <dd
                      data-testid="review-rate"
                      className="font-mono font-medium text-zinc-900 dark:text-white"
                    >
                      1 {sendPathAsset?.code} ≈ {getQuoteRate(activeQuote)}{" "}
                      {selectedRecipientAsset?.code}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">Path</dt>
                    <dd
                      data-testid="review-path"
                      className="font-mono font-medium text-zinc-900 dark:text-white"
                    >
                      {[
                        sendPathAsset?.code,
                        ...activeQuote.path.map((hop) => hop.code),
                        selectedRecipientAsset?.code,
                      ]
                        .filter(Boolean)
                        .join(" → ")}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      Max Slippage
                    </dt>
                    <dd className="font-mono font-medium text-zinc-900 dark:text-white">
                      {watchedSlippagePercent || DEFAULT_SLIPPAGE_PERCENT}%
                    </dd>
                  </div>
                </>
              ) : (
                <div className="flex items-center justify-between py-3">
                  <dt className="text-zinc-500 dark:text-zinc-400">Amount</dt>
                  <dd
                    data-testid="review-amount"
                    className="font-mono text-base font-bold text-zinc-900 dark:text-white"
                  >
                    {normalizedAmountDisplay} {selectedAsset?.code}
                  </dd>
                </div>
              )}
              <div className="flex items-center justify-between py-3">
                <dt className="text-zinc-500 dark:text-zinc-400">Network Fee</dt>
                <dd
                  data-testid="review-fee"
                  className="font-mono font-medium text-zinc-900 dark:text-white"
                >
                  {DEFAULT_BASE_FEE_XLM} XLM
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="font-semibold text-zinc-700 dark:text-zinc-300">
                  Total Debit
                </dt>
                <dd
                  data-testid="review-total"
                  className="font-mono font-bold text-zinc-900 dark:text-white"
                >
                  {totalDebitDisplay}
                </dd>
              </div>
              {selectedAsset && (
                <div className="flex items-center justify-between py-1 -mt-2">
                  <dt className="sr-only">Total fiat equivalent</dt>
                  <dd data-testid="review-total-fiat">
                    <FiatLine
                      amount={normalizedAmountDisplay}
                      assetCode={selectedAsset.code}
                    />
                  </dd>
                </div>
              )}
              {watchedMemo.trim() && (
                <div className="flex items-center justify-between py-3 last:pb-0">
                  <dt className="text-zinc-500 dark:text-zinc-400">Memo</dt>
                  <dd
                    data-testid="review-memo"
                    className="font-medium text-zinc-900 dark:text-white"
                  >
                    {watchedMemo.trim()}
                  </dd>
                </div>
              )}
            </dl>

            {/* On-chain Recipient Warnings / Block */}
            {recipientEval.blocked && recipientEval.blockReason && (
              <div
                role="alert"
                className="flex items-start gap-3 rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-200"
              >
                <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <span>{recipientEval.blockReason}</span>
              </div>
            )}

            {recipientEval.warnings.length > 0 && (
              <div
                role="status"
                data-testid="review-onchain-warnings"
                className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
              >
                <AlertTriangle
                  className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400"
                  aria-hidden="true"
                />
                <ul className="space-y-1">
                  {recipientEval.warnings.map((warning, idx) => (
                    <li key={idx}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Wallet Signing Capability Gating Notice */}
            {!signActionState.enabled && (
              <div
                id={signGateReasonId}
                role="status"
                aria-live="polite"
                data-testid="signing-unavailable-notice"
                className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
              >
                <AlertTriangle
                  className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-400"
                  aria-hidden="true"
                />
                <div className="space-y-1">
                  <p className="font-semibold">{signActionState.reason}</p>
                  <p className="text-xs text-amber-800 dark:text-amber-300">
                    {signActionState.alternative}
                  </p>
                </div>
              </div>
            )}

            {/* Freighter signature cancellation state */}
            {signingCancelled && (
              <div
                role="status"
                aria-live="polite"
                data-testid="signing-cancelled-notice"
                className="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 sm:flex-row sm:items-center sm:justify-between dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200"
              >
                <div className="space-y-1">
                  <p className="font-semibold">Signature request cancelled</p>
                  <p className="text-xs text-amber-800 dark:text-amber-300">
                    No transaction was submitted. Review the details and click
                    &quot;Sign &amp; Send Payment&quot; to try again.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setSigningCancelled(false)}
                >
                  Dismiss
                </Button>
              </div>
            )}

            {/* Submission Error State */}
            {submitError && (
              <ErrorState
                title="Payment Failed"
                description={submitError}
                onRetry={() => void executePaymentSubmission()}
                retrying={isSubmitting}
              />
            )}
          </CardContent>

          <CardFooter className="mt-2 flex items-center justify-between gap-3 border-t border-zinc-100 pt-6 dark:border-zinc-800">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={isSubmitting}
              onClick={() => {
                setSigningCancelled(false);
                setCurrentStep("amount");
              }}
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back
            </Button>

            <Button
              type="button"
              size="lg"
              disabled={!signActionState.enabled || isSubmitting || recipientEval.blocked}
              aria-describedby={
                !signActionState.enabled ? signGateReasonId : undefined
              }
              onClick={() => void executePaymentSubmission()}
            >
              <Wallet className="h-4 w-4" aria-hidden="true" />
              {isSubmitting ? "Signing & Sending…" : "Sign & Send Payment"}
            </Button>
          </CardFooter>
        </Card>
      )}

      {/* Step 4: Confirmation Result */}
      {currentStep === "result" && paymentResult && (
        <Card
          data-testid="payment-success-card"
          className="border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111111]"
        >
          <CardHeader className="text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400">
              <CheckCircle2 className="h-7 w-7" aria-hidden="true" />
            </div>
            <CardTitle className="text-2xl text-zinc-900 dark:text-white">
              Payment Sent Successfully
            </CardTitle>
            <CardDescription>
              Your transaction has been signed and broadcast to the{" "}
              {network.name} network.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-6">
            <dl className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 text-sm dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/40">
              <div className="flex items-center justify-between py-2.5 first:pt-0">
                <dt className="text-zinc-500 dark:text-zinc-400">Amount Sent</dt>
                <dd className="font-mono font-bold text-zinc-900 dark:text-white">
                  {paymentResult.amount} {paymentResult.assetCode}
                </dd>
              </div>
              {paymentResult.destinationAssetCode &&
                paymentResult.destinationAmount && (
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      Recipient Received
                    </dt>
                    <dd
                      data-testid="payment-result-destination"
                      className="font-mono font-bold text-zinc-900 dark:text-white"
                    >
                      {paymentResult.destinationAmount}{" "}
                      {paymentResult.destinationAssetCode}
                    </dd>
                  </div>
                )}
              <div className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">Recipient</dt>
                <dd className="font-mono text-zinc-900 dark:text-white break-all">
                  {paymentResult.recipient}
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-zinc-500 dark:text-zinc-400">Network Fee</dt>
                <dd className="font-mono text-zinc-900 dark:text-white">
                  {paymentResult.feeXlm} XLM
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Transaction Reference
                </dt>
                <dd
                  data-testid="payment-result-tx-hash"
                  className="font-mono text-zinc-900 dark:text-white break-all"
                >
                  {paymentResult.txHash}
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5 last:pb-0">
                <dt className="text-zinc-500 dark:text-zinc-400">Ledger</dt>
                <dd
                  data-testid="payment-result-ledger"
                  className="font-mono text-zinc-900 dark:text-white"
                >
                  {paymentResult.ledger ?? "—"}
                </dd>
              </div>
            </dl>
          </CardContent>

          <CardFooter className="flex flex-col gap-3 border-t border-zinc-100 pt-6 sm:flex-row sm:justify-between dark:border-zinc-800">
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={handleSendAnother}
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              Send Another Payment
            </Button>

            <Link
              href={transactionHref}
              data-testid="view-transaction-link"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-zinc-900 px-6 text-sm font-medium text-white shadow-xs transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              View Transaction Details
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </CardFooter>
        </Card>
      )}

      <QrScannerDialog
        open={isQrScannerOpen}
        onOpenChange={setIsQrScannerOpen}
        onScan={handleQrScan}
      />
    </div>
  );
}
