/**
 * @fileoverview Typed async data-access layer for Stellar payments and account
 * asset balances. Includes a mock adapter with AbortSignal cancellation support
 * and strict runtime validation.
 */

import type { Network } from "@/types/wallet";
import { isValidStellarAddress } from "@/utils/stellarAddress";
import {
  checkSpendableBalance,
  compareAmounts,
  DEFAULT_BASE_FEE_XLM,
  DEFAULT_MIN_XLM_RESERVE,
  formatStroopsToAmount,
  parseAmountToStroops,
} from "@/utils/amountUtils";
import {
  getAccount,
  HorizonAccountNotFoundError,
  HorizonApiError,
  isHorizonNetworkId,
  type HorizonAccount,
} from "@/lib/stellar/horizon";
import {
  buildPaymentTransaction,
  fetchBaseFee,
  getNetworkPassphrase,
  HorizonSubmissionError,
  isBadSequenceError,
  mapHorizonResultCodes,
  submitSignedTransaction,
  type HorizonTransactionResult,
} from "@/lib/stellar/payments";
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import { ApiResponseValidationError } from "@/lib/api/response-validation";

export interface AccountAssetBalance {
  /** Asset code, e.g. `"USDC"` or `"XLM"`. */
  code: string;
  /** Human-readable asset name. */
  name: string;
  /** Issuer Stellar G-address for issued assets, or `"native"` for XLM. */
  issuer: string;
  /** Exact decimal string balance (up to 7 decimal places). */
  balance: string;
  /** Minimum reserve required for this asset (`"1"` for native XLM, `"0"` otherwise). */
  minReserve: string;
}

export interface RecentRecipient {
  address: string;
  label: string;
}

export type PaymentSendMode = "strict-send" | "strict-receive";

export interface CreatePaymentInput {
  /** Sender's connected Stellar public address (`G...`). */
  senderAddress: string;
  /** Recipient's Stellar public or muxed address (`G...` or `M...`). */
  recipient: string;
  /** Source asset code (`"XLM"`, `"USDC"`, etc.). */
  assetCode: string;
  /**
   * Canonical decimal spend amount string (up to 7 decimal places). For
   * strict-receive cross-asset payments this is the bounded send amount
   * (`sendMax`) while `destinationAmount` is the exact received amount.
   */
  amount: string;
  /** Destination asset code for cross-asset payments (defaults to `assetCode`). */
  destinationAssetCode?: string;
  /** Destination asset issuer for cross-asset payments. */
  destinationAssetIssuer?: string;
  /** Cross-asset path payment mode (defaults to `strict-send`). */
  sendMode?: PaymentSendMode;
  /** Canonical amount the recipient receives for cross-asset payments. */
  destinationAmount?: string;
  /** Slippage tolerance in basis points (100 = 1%). */
  slippageBps?: number;
  /** Optional transaction memo (up to 28 characters for Stellar text memo). */
  memo?: string;
  /** Optional issuer G-address for non-native assets; resolved from sender balances when omitted. */
  assetIssuer?: string;
  /** Active Stellar network identifier (e.g. `"stellar"`, `"testnet"`). */
  networkId: string;
}

export interface CreatePaymentResult {
  /** Newly created internal transaction record ID. */
  id: string;
  /** Stellar transaction hash / display identifier. */
  txHash: string;
  /** Normalized recipient Stellar address. */
  recipient: string;
  /** Normalized sender Stellar address. */
  senderAddress: string;
  /** Asset code sent. */
  assetCode: string;
  /** Normalized decimal amount string. */
  amount: string;
  /** Destination asset code for cross-asset payments. */
  destinationAssetCode?: string;
  /** Normalized destination amount for cross-asset payments. */
  destinationAmount?: string;
  /** Network fee in XLM. */
  feeXlm: string;
  /** Stellar ledger in which a real transaction was included. */
  ledger?: number;
  /** Optional memo attached to the payment. */
  memo?: string;
  /** Active network id. */
  networkId: string;
  /** ISO-8601 creation timestamp. */
  createdAt: string;
  /** Settlement status. */
  status: "Completed" | "Pending";
}

/** Seeded account balances used by the mock adapter. */
export const DEFAULT_ACCOUNT_BALANCES: readonly AccountAssetBalance[] = [
  {
    code: "USDC",
    name: "USD Coin",
    issuer: "centre.io",
    balance: "2432.00",
    minReserve: "0",
  },
  {
    code: "XLM",
    name: "Stellar Lumens",
    issuer: "native",
    balance: "1250.5000000",
    minReserve: DEFAULT_MIN_XLM_RESERVE,
  },
  {
    code: "EURC",
    name: "Euro Coin",
    issuer: "circle.com",
    balance: "540.25",
    minReserve: "0",
  },
] as const;

/** Seeded recent recipients with valid CRC16-verified Stellar strkeys. */
export const DEFAULT_RECENT_RECIPIENTS: readonly RecentRecipient[] = [
  {
    label: "Acme Design Studio",
    address: "GAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHV4",
  },
  {
    label: "Nova Cloud Services",
    address: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  },
  {
    label: "Treasury Muxed Vault",
    address:
      "MAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFNZG",
  },
] as const;

export type PaymentErrorCode =
  | "validation"
  | "self_payment"
  | "insufficient_balance"
  | "reserve_breach"
  | "network"
  | "op_underfunded"
  | "op_no_trust"
  | "op_no_destination"
  | "op_not_authorized"
  | "op_src_no_trust"
  | "op_low_reserve"
  | "op_malformed"
  | "tx_insufficient_fee"
  | "tx_bad_seq"
  | "tx_bad_auth"
  | "tx_too_late"
  | "tx_too_early";

export class PaymentApiError extends Error {
  readonly code: PaymentErrorCode;

  constructor(message: string, code: PaymentErrorCode) {
    super(message);
    this.name = "PaymentApiError";
    this.code = code;
  }
}

/** Explicit opt-out used for demos, unit tests, and e2e; live Horizon is the default. */
export function isMockPaymentsEnabled(): boolean {
  return (
    process.env.NEXT_PUBLIC_PAYMENTS_MOCK?.trim().toLowerCase() === "true"
  );
}

const KNOWN_ASSET_NAMES: Record<string, string> = {
  XLM: "Stellar Lumens",
  USDC: "USD Coin",
  EURC: "Euro Coin",
};

/**
 * Converts a validated Horizon account response into the wizard's balance
 * model, preserving real issuer addresses for non-native assets.
 */
export function mapHorizonAccountToAssetBalances(
  account: HorizonAccount,
): AccountAssetBalance[] {
  return account.balances
    .filter(
      (balance) =>
        balance.assetType === "native" ||
        balance.assetType === "credit_alphanum4" ||
        balance.assetType === "credit_alphanum12",
    )
    .map((balance) => {
      const isNative =
        balance.assetType === "native" ||
        balance.assetCode.toUpperCase() === "XLM";
      const code = isNative ? "XLM" : balance.assetCode.toUpperCase();
      return {
        code,
        name: KNOWN_ASSET_NAMES[code] ?? code,
        issuer: isNative ? "native" : (balance.assetIssuer ?? ""),
        balance: balance.balance,
        minReserve: isNative ? DEFAULT_MIN_XLM_RESERVE : "0",
      };
    });
}

interface ValidatedPaymentInput {
  normalizedSender: string;
  normalizedRecipient: string;
  normalizedAssetCode: string;
  normalizedMemo?: string;
  parsedAmount: { normalized: string; stroops: bigint };
}

function validatePaymentInput(input: CreatePaymentInput): ValidatedPaymentInput {
  const normalizedSender = input.senderAddress?.trim().toUpperCase() ?? "";
  const normalizedRecipient = input.recipient?.trim().toUpperCase() ?? "";

  if (!isValidStellarAddress(normalizedSender)) {
    throw new PaymentApiError(
      "A valid connected sender wallet address is required.",
      "validation",
    );
  }

  if (!isValidStellarAddress(normalizedRecipient)) {
    throw new PaymentApiError(
      "Enter a valid Stellar address (public G... or muxed M...). Secret keys are not allowed.",
      "validation",
    );
  }

  if (normalizedSender === normalizedRecipient) {
    throw new PaymentApiError(
      "You cannot send a payment to your own connected wallet address.",
      "self_payment",
    );
  }

  const parsedAmount = parseAmountToStroops(input.amount, { allowZero: false });
  if (!parsedAmount.ok) {
    throw new PaymentApiError(parsedAmount.message, "validation");
  }

  const normalizedMemo = input.memo?.trim();
  if (normalizedMemo && normalizedMemo.length > 28) {
    throw new PaymentApiError(
      "Memo cannot exceed 28 characters.",
      "validation",
    );
  }

  const normalizedAssetCode = input.assetCode?.trim().toUpperCase() ?? "";
  if (!normalizedAssetCode) {
    throw new PaymentApiError("Select an asset to send.", "validation");
  }

  return {
    normalizedSender,
    normalizedRecipient,
    normalizedAssetCode,
    ...(normalizedMemo ? { normalizedMemo } : {}),
    parsedAmount,
  };
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof DOMException && error.name === "AbortError") return true;
  return error instanceof Error && error.name === "AbortError";
}

function toPaymentNetworkError(error: unknown, fallback: string): Error {
  if (isAbortError(error)) return error as Error;
  if (error instanceof PaymentApiError) return error;
  if (error instanceof HorizonApiError) {
    return new PaymentApiError(error.message, "network");
  }
  if (error instanceof ApiResponseValidationError) {
    return new PaymentApiError(error.message, "network");
  }
  if (error instanceof HorizonSubmissionError) {
    const hasResultCodes =
      Boolean(error.resultCodes.transaction) ||
      Boolean(error.resultCodes.operations?.length);
    if (!hasResultCodes) {
      return new PaymentApiError(error.message || fallback, "network");
    }
    const mapped = mapHorizonResultCodes(error.resultCodes);
    return new PaymentApiError(mapped.message, mapped.code);
  }
  if (error instanceof Error) {
    return new PaymentApiError(error.message || fallback, "network");
  }
  return new PaymentApiError(fallback, "network");
}

/**
 * Helper that resolves after `ms` or rejects with `DOMException("Aborted", "AbortError")`
 * when `signal` is aborted before or during the wait.
 */
function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Fetches the account's asset balances for the payment form.
 */
export async function getAccountBalances(
  signal?: AbortSignal,
): Promise<AccountAssetBalance[]> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  if (process.env.NODE_ENV === "development") {
    await abortableDelay(200, signal);
  }

  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  return DEFAULT_ACCOUNT_BALANCES.map((asset) => ({ ...asset }));
}

export interface CreatePaymentOptions {
  /** Optional `AbortSignal` to cancel an in-flight payment submission. */
  signal?: AbortSignal;
  /**
   * Optional simulated latency in milliseconds (defaults to 150ms in dev, 20ms in test)
   * so tests can exercise AbortSignal cancellation and pending locks deterministically.
   */
  latencyMs?: number;
  /**
   * Optional override balances used to validate spendable limits at the API boundary.
   */
  balances?: readonly AccountAssetBalance[];
}

/**
 * Submits a signed Stellar payment via the mock adapter (or configured backend).
 *
 * - Supports `AbortSignal` (either as 2nd parameter `AbortSignal` or via options object).
 * - Validates sender and recipient Stellar addresses, self-payment restrictions,
 *   stroop precision, and asset balance / minimum reserve rules before committing.
 */
export async function createPayment(
  input: CreatePaymentInput,
  signalOrOptions?: AbortSignal | CreatePaymentOptions,
): Promise<CreatePaymentResult> {
  const options: CreatePaymentOptions =
    signalOrOptions && "aborted" in signalOrOptions
      ? { signal: signalOrOptions }
      : (signalOrOptions ?? {});

  const {
    signal,
    latencyMs = process.env.NODE_ENV === "test" ? 15 : 250,
    balances = DEFAULT_ACCOUNT_BALANCES,
  } = options;

  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const normalizedSender = input.senderAddress?.trim().toUpperCase() ?? "";
  const normalizedRecipient = input.recipient?.trim().toUpperCase() ?? "";

  if (!isValidStellarAddress(normalizedSender)) {
    throw new PaymentApiError(
      "A valid connected sender wallet address is required.",
      "validation",
    );
  }

  if (!isValidStellarAddress(normalizedRecipient)) {
    throw new PaymentApiError(
      "Enter a valid Stellar address (public G... or muxed M...). Secret keys are not allowed.",
      "validation",
    );
  }

  if (normalizedSender === normalizedRecipient) {
    throw new PaymentApiError(
      "You cannot send a payment to your own connected wallet address.",
      "self_payment",
    );
  }

  const parsedAmount = parseAmountToStroops(input.amount, { allowZero: false });
  if (!parsedAmount.ok) {
    throw new PaymentApiError(parsedAmount.message, "validation");
  }

  const normalizedAssetCode = input.assetCode?.trim().toUpperCase() ?? "";
  const matchedAsset = balances.find(
    (b) => b.code.toUpperCase() === normalizedAssetCode,
  );

  if (!matchedAsset) {
    throw new PaymentApiError(
      `Unsupported or unavailable asset: ${input.assetCode}.`,
      "validation",
    );
  }

  const spendCheck = checkSpendableBalance({
    amount: parsedAmount.normalized,
    balance: matchedAsset.balance,
    assetCode: matchedAsset.code,
    feeXlm: DEFAULT_BASE_FEE_XLM,
    minReserveXlm: matchedAsset.minReserve,
  });

  if (!spendCheck.allowed) {
    throw new PaymentApiError(
      spendCheck.message ?? "Insufficient balance for this payment.",
      spendCheck.violation === "breaches_minimum_reserve"
        ? "reserve_breach"
        : "insufficient_balance",
    );
  }

  const normalizedDestinationCode =
    input.destinationAssetCode?.trim().toUpperCase() || normalizedAssetCode;
  const normalizedDestinationIssuer =
    input.destinationAssetIssuer?.trim() || null;
  const isCrossAsset =
    normalizedDestinationCode !== normalizedAssetCode ||
    (normalizedDestinationIssuer !== null &&
      normalizedDestinationIssuer !== matchedAsset.issuer);

  let normalizedDestinationAmount: string | undefined;
  if (isCrossAsset) {
    if (!/^[A-Z0-9]{1,12}$/.test(normalizedDestinationCode)) {
      throw new PaymentApiError(
        `Invalid destination asset code: ${input.destinationAssetCode}.`,
        "validation",
      );
    }
    if (input.destinationAmount !== undefined) {
      const parsedDestination = parseAmountToStroops(input.destinationAmount, {
        allowZero: false,
      });
      if (!parsedDestination.ok) {
        throw new PaymentApiError(
          parsedDestination.message,
          "validation",
        );
      }
      normalizedDestinationAmount = parsedDestination.normalized;
    } else {
      normalizedDestinationAmount = parsedAmount.normalized;
    }
  }

  if (input.memo && input.memo.length > 28) {
    throw new PaymentApiError(
      "Memo cannot exceed 28 characters.",
      "validation",
    );
  }

  if (latencyMs > 0) {
    await abortableDelay(latencyMs, signal);
  }

  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const deterministicSuffix = parsedAmount.stroops.toString().slice(0, 6).padEnd(6, "0");
  const id = `pay-${deterministicSuffix}`;
  const txHash = `TXN-${normalizedAssetCode}-${deterministicSuffix}`;

  return {
    id,
    txHash,
    recipient: normalizedRecipient,
    senderAddress: normalizedSender,
    assetCode: matchedAsset.code,
    amount: parsedAmount.normalized,
    ...(isCrossAsset
      ? {
          destinationAssetCode: normalizedDestinationCode,
          destinationAmount: normalizedDestinationAmount,
        }
      : {}),
    feeXlm: DEFAULT_BASE_FEE_XLM,
    ...(input.memo?.trim() ? { memo: input.memo.trim() } : {}),
    networkId: input.networkId || "stellar",
    createdAt: new Date().toISOString(),
    status: "Completed",
  };
}

/**
 * Submits a real Stellar payment: validates input, loads sender/recipient
 * state from Horizon, builds a transaction with the current fee_stats base
 * fee and a 5-minute timeout, signs it with Freighter, and POSTs it to Horizon.
 *
 * Retries exactly once on `tx_bad_seq` after refreshing the sender sequence.
 * Horizon `result_codes` are mapped to typed `PaymentApiError` codes.
 */
export async function submitPayment(
  input: CreatePaymentInput,
  signalOrOptions?: AbortSignal | CreatePaymentOptions,
): Promise<CreatePaymentResult> {
  const options: CreatePaymentOptions =
    signalOrOptions && "aborted" in signalOrOptions
      ? { signal: signalOrOptions }
      : (signalOrOptions ?? {});
  const { signal, balances = [] } = options;

  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const {
    normalizedSender,
    normalizedRecipient,
    normalizedAssetCode,
    normalizedMemo,
    parsedAmount,
  } = validatePaymentInput(input);

  const networkId = (input.networkId || "stellar").trim().toLowerCase();
  if (!isHorizonNetworkId(networkId)) {
    throw new PaymentApiError(
      `Payments are not supported on network "${input.networkId}".`,
      "validation",
    );
  }

  const network: Network = { id: networkId, name: networkId };
  const networkPassphrase = getNetworkPassphrase(networkId);
  const isNative = normalizedAssetCode === "XLM";

  let senderAccount: HorizonAccount;
  try {
    senderAccount = await getAccount(normalizedSender, network, signal);
  } catch (error) {
    if (error instanceof HorizonAccountNotFoundError) {
      throw new PaymentApiError(
        "The connected sender account is not funded on this network.",
        "validation",
      );
    }
    throw toPaymentNetworkError(
      error,
      "Could not load the sender account from Stellar.",
    );
  }

  let assetIssuer: string | undefined;
  if (!isNative) {
    const explicitIssuer = input.assetIssuer?.trim().toUpperCase();
    if (explicitIssuer) {
      if (
        !explicitIssuer.startsWith("G") ||
        !isValidStellarAddress(explicitIssuer)
      ) {
        throw new PaymentApiError(
          `A valid issuer address is required for ${normalizedAssetCode}.`,
          "validation",
        );
      }
      assetIssuer = explicitIssuer;
    } else {
      const suppliedBalance = balances.find(
        (balance) =>
          balance.code.toUpperCase() === normalizedAssetCode &&
          balance.issuer?.startsWith("G") &&
          isValidStellarAddress(balance.issuer),
      );

      if (suppliedBalance) {
        assetIssuer = suppliedBalance.issuer.toUpperCase();
      } else {
        const horizonBalance = senderAccount.balances.find(
          (balance) =>
            balance.assetType !== "native" &&
            balance.assetCode.toUpperCase() === normalizedAssetCode &&
            typeof balance.assetIssuer === "string" &&
            balance.assetIssuer.length > 0,
        );
        if (!horizonBalance?.assetIssuer) {
          throw new PaymentApiError(
            `Unsupported or unavailable asset: ${input.assetCode}.`,
            "validation",
          );
        }
        assetIssuer = horizonBalance.assetIssuer.toUpperCase();
      }
    }
  }

  let recipientAccount: HorizonAccount | null;
  try {
    recipientAccount = await getAccount(normalizedRecipient, network, signal);
  } catch (error) {
    if (error instanceof HorizonAccountNotFoundError) {
      recipientAccount = null;
    } else {
      throw toPaymentNetworkError(
        error,
        "Could not load the recipient account from Stellar.",
      );
    }
  }

  let isCreateAccount = false;
  if (!recipientAccount) {
    if (!isNative) {
      throw new PaymentApiError(
        `Cannot send ${normalizedAssetCode} to an unfunded Stellar account. The recipient must be funded with at least 1 XLM and add a trustline first.`,
        "validation",
      );
    }
    if (compareAmounts(parsedAmount.normalized, "1") < 0) {
      throw new PaymentApiError(
        "Sending to an unfunded account requires at least 1 XLM.",
        "validation",
      );
    }
    isCreateAccount = true;
  } else if (!isNative) {
    const hasTrustline = recipientAccount.trustlines.some(
      (trustline) =>
        trustline.assetCode.toUpperCase() === normalizedAssetCode &&
        trustline.assetIssuer?.toUpperCase() === assetIssuer,
    );
    if (!hasTrustline) {
      throw new PaymentApiError(
        `The recipient does not have a trustline for ${normalizedAssetCode}. Ask the recipient to add a trustline before sending.`,
        "op_no_trust",
      );
    }
  }

  let baseFeeStroops: string;
  try {
    baseFeeStroops = await fetchBaseFee(networkId, signal);
  } catch (error) {
    throw toPaymentNetworkError(
      error,
      "Unable to fetch the current Stellar network fee.",
    );
  }

  const signTransaction = async (
    account: HorizonAccount,
  ): Promise<string> => {
    const transaction = buildPaymentTransaction({
      sourceAddress: normalizedSender,
      sequence: account.sequence || "0",
      destination: normalizedRecipient,
      assetCode: normalizedAssetCode,
      ...(assetIssuer ? { assetIssuer } : {}),
      amount: parsedAmount.normalized,
      ...(normalizedMemo ? { memo: normalizedMemo } : {}),
      baseFeeStroops,
      networkPassphrase,
      createAccount: isCreateAccount,
    });
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    // Never log the XDR or returned signature.
    const signedXdr = await signFreighterTransaction(
      transaction.toXDR(),
      networkPassphrase,
      normalizedSender,
    );
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    return signedXdr;
  };

  let activeSenderAccount = senderAccount;
  let submitted: HorizonTransactionResult | null = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const signedXdr = await signTransaction(activeSenderAccount);
    try {
      submitted = await submitSignedTransaction({
        signedXdr,
        networkId,
        signal,
      });
      break;
    } catch (error) {
      if (
        attempt === 0 &&
        error instanceof HorizonSubmissionError &&
        isBadSequenceError(error)
      ) {
        try {
          activeSenderAccount = await getAccount(
            normalizedSender,
            network,
            signal,
          );
        } catch (refreshError) {
          if (refreshError instanceof HorizonAccountNotFoundError) {
            throw new PaymentApiError(
              "The connected sender account is not funded on this network.",
              "validation",
            );
          }
          throw toPaymentNetworkError(
            refreshError,
            "Could not refresh the sender account sequence from Stellar.",
          );
        }
        continue;
      }
      if (error instanceof HorizonSubmissionError) {
        const hasResultCodes =
          Boolean(error.resultCodes.transaction) ||
          Boolean(error.resultCodes.operations?.length);
        if (!hasResultCodes) {
          throw new PaymentApiError(
            error.message || "Payment submission failed.",
            "network",
          );
        }
        const mapped = mapHorizonResultCodes(error.resultCodes);
        throw new PaymentApiError(mapped.message, mapped.code);
      }
      throw toPaymentNetworkError(error, "Payment submission failed.");
    }
  }

  if (!submitted) {
    throw new PaymentApiError("Payment submission failed.", "network");
  }

  const feeXlm = formatStroopsToAmount(BigInt(baseFeeStroops));
  const idSuffix = submitted.hash.slice(0, 12);

  return {
    id: `pay-${idSuffix}`,
    txHash: submitted.hash,
    ledger: submitted.ledger,
    recipient: normalizedRecipient,
    senderAddress: normalizedSender,
    assetCode: normalizedAssetCode,
    amount: parsedAmount.normalized,
    feeXlm,
    ...(normalizedMemo ? { memo: normalizedMemo } : {}),
    networkId,
    createdAt: new Date().toISOString(),
    status: "Completed",
  };
}

// ── Batch payroll submission (mock) ─────────────────────────────────────────

export interface BatchPaymentItem {
  address: string;
  amount: string;
  asset: string;
  memo?: string;
}

export interface SubmitBatchPayload {
  items: BatchPaymentItem[];
  batchName?: string;
}

export interface SubmitBatchResponse {
  success: boolean;
  batchId: string;
  totalPayments: number;
  submittedAt: string;
  message: string;
}

/**
 * Submits a batch payment for processing.
 *
 * Simulates network transmission and queues the batch on the mock backend.
 *
 * @param payload - Batch items and optional batch description.
 * @returns Details of the queued batch.
 */
export async function submitBatch(payload: SubmitBatchPayload): Promise<SubmitBatchResponse> {
  // Simulate network latency
  await new Promise((resolve) => setTimeout(resolve, 600));

  if (!payload.items || payload.items.length === 0) {
    throw new Error("Cannot submit an empty payment batch.");
  }

  const batchId = "batch_" + Math.random().toString(36).substring(2, 10);
  const submittedAt = new Date().toISOString();

  return {
    success: true,
    batchId,
    totalPayments: payload.items.length,
    submittedAt,
    message: `Batch ${batchId} with ${payload.items.length} payments queued successfully.`,
  };
}
