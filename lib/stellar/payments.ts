/**
 * Stellar payment transaction building, Horizon submission, and result-code
 * mapping.
 *
 * Security: transaction XDR and signatures are never logged from this module.
 */

import {
  Account,
  Asset,
  Memo,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

import type { PaymentErrorCode } from "@/lib/api/payments";
import {
  getHorizonBaseUrl,
  isHorizonNetworkId,
  type HorizonNetworkId,
} from "./horizon";

export const PAYMENT_TIMEOUT_SECONDS = 300;
export const DEFAULT_BASE_FEE_STROOPS = "100";

export const NETWORK_PASSPHRASES: Record<HorizonNetworkId, string> = {
  stellar: "Public Global Stellar Network ; September 2015",
  testnet: "Test SDF Network ; September 2015",
  futurenet: "Test SDF Future Network ; October 2022",
};

export interface HorizonResultCodes {
  transaction?: string;
  operations?: string[];
}

export class HorizonSubmissionError extends Error {
  readonly status?: number;
  readonly resultCodes: HorizonResultCodes;

  constructor(
    message: string,
    resultCodes: HorizonResultCodes = {},
    status?: number,
  ) {
    super(message);
    this.name = "HorizonSubmissionError";
    this.resultCodes = resultCodes;
    this.status = status;
  }
}

export function getNetworkPassphrase(networkId: string): string {
  const normalized = networkId?.trim().toLowerCase();
  if (!isHorizonNetworkId(normalized)) {
    throw new Error(`Unsupported Stellar network "${networkId}".`);
  }
  return NETWORK_PASSPHRASES[normalized];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asPositiveStroops(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const raw = String(value).trim();
  if (!/^\d+$/.test(raw)) return null;
  if (BigInt(raw) <= BigInt(0)) return null;
  return raw;
}

/**
 * Picks the base fee (stroops per operation) from a Horizon `/fee_stats`
 * payload, preferring the last ledger's base fee and falling back to observed
 * fee modes and finally the protocol default.
 */
export function extractBaseFee(feeStats: unknown): string {
  if (!isRecord(feeStats)) return DEFAULT_BASE_FEE_STROOPS;

  const feeCharged = isRecord(feeStats.fee_charged)
    ? feeStats.fee_charged
    : undefined;
  const maxFee = isRecord(feeStats.max_fee) ? feeStats.max_fee : undefined;

  const candidates: unknown[] = [
    feeStats.last_ledger_base_fee,
    feeCharged?.mode,
    maxFee?.mode,
    feeCharged?.p50,
  ];

  for (const candidate of candidates) {
    const parsed = asPositiveStroops(candidate);
    if (parsed) return parsed;
  }

  return DEFAULT_BASE_FEE_STROOPS;
}

export async function fetchBaseFee(
  networkId: string,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const baseUrl = getHorizonBaseUrl({ id: networkId, name: networkId });
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/fee_stats`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (isAbortError(error, signal)) {
      throw new DOMException("Aborted", "AbortError");
    }
    throw new HorizonSubmissionError(
      "Unable to fetch the current Stellar network fee.",
    );
  }

  if (!response.ok) {
    throw new HorizonSubmissionError(
      `Unable to fetch the current Stellar network fee (${response.status}).`,
      {},
      response.status,
    );
  }

  try {
    return extractBaseFee(await response.json());
  } catch {
    throw new HorizonSubmissionError(
      "Horizon returned an invalid fee_stats response.",
    );
  }
}

export interface BuildPaymentTransactionParams {
  sourceAddress: string;
  sequence: string;
  destination: string;
  assetCode: string;
  assetIssuer?: string;
  amount: string;
  memo?: string;
  baseFeeStroops: string;
  networkPassphrase: string;
  createAccount?: boolean;
}

export function buildPaymentTransaction(params: BuildPaymentTransactionParams) {
  const normalizedAssetCode = params.assetCode.trim().toUpperCase();
  const isNative = normalizedAssetCode === "XLM";

  if (!isNative && !params.assetIssuer?.trim()) {
    throw new Error(
      `An issuer is required to build a ${normalizedAssetCode} payment.`,
    );
  }

  const sourceAccount = new Account(params.sourceAddress, params.sequence);
  const builder = new TransactionBuilder(sourceAccount, {
    fee: params.baseFeeStroops,
    networkPassphrase: params.networkPassphrase,
  });

  if (params.createAccount) {
    builder.addOperation(
      Operation.createAccount({
        destination: params.destination,
        startingBalance: params.amount,
      }),
    );
  } else {
    const asset = isNative
      ? Asset.native()
      : new Asset(normalizedAssetCode, params.assetIssuer!.trim());
    builder.addOperation(
      Operation.payment({
        destination: params.destination,
        asset,
        amount: params.amount,
      }),
    );
  }

  const memo = params.memo?.trim();
  if (memo) {
    builder.addMemo(Memo.text(memo));
  }

  builder.setTimeout(PAYMENT_TIMEOUT_SECONDS);
  return builder.build();
}

export function extractHorizonResultCodes(
  payload: unknown,
): HorizonResultCodes | null {
  if (!isRecord(payload)) return null;

  const extras = isRecord(payload.extras) ? payload.extras : undefined;
  const rawCodes = isRecord(extras?.result_codes)
    ? extras.result_codes
    : isRecord(payload.result_codes)
      ? payload.result_codes
      : undefined;

  if (!rawCodes) return null;

  const transaction =
    typeof rawCodes.transaction === "string"
      ? rawCodes.transaction
      : undefined;
  const operations = Array.isArray(rawCodes.operations)
    ? rawCodes.operations.filter(
        (code): code is string => typeof code === "string",
      )
    : undefined;

  if (!transaction && !operations) return null;
  return { transaction, operations };
}

const RESULT_CODE_MESSAGES: Record<
  string,
  { code: PaymentErrorCode; message: string }
> = {
  op_underfunded: {
    code: "op_underfunded",
    message:
      "Insufficient balance to complete this payment on the Stellar network.",
  },
  op_no_trust: {
    code: "op_no_trust",
    message:
      "The recipient does not have a trustline for this asset. Ask the recipient to add a trustline before sending.",
  },
  op_no_destination: {
    code: "op_no_destination",
    message: "The recipient account does not exist on the Stellar network.",
  },
  op_not_authorized: {
    code: "op_not_authorized",
    message: "The recipient is not authorized to receive this asset.",
  },
  op_src_no_trust: {
    code: "op_src_no_trust",
    message: "The sender does not have a trustline for this asset.",
  },
  op_low_reserve: {
    code: "op_low_reserve",
    message:
      "This payment would leave an account below the required XLM minimum reserve.",
  },
  op_malformed: {
    code: "op_malformed",
    message: "The payment transaction was malformed and could not be submitted.",
  },
  tx_insufficient_fee: {
    code: "tx_insufficient_fee",
    message:
      "The Stellar network fee was too low for current network conditions. Please try again.",
  },
  tx_bad_seq: {
    code: "tx_bad_seq",
    message:
      "The sender account sequence number changed before submission. Please try again.",
  },
  tx_bad_auth: {
    code: "tx_bad_auth",
    message: "The transaction signature was rejected by the Stellar network.",
  },
  tx_too_late: {
    code: "tx_too_late",
    message:
      "The transaction expired before it reached the Stellar network. Please try again.",
  },
  tx_too_early: {
    code: "tx_too_early",
    message: "The transaction is not valid yet. Please try again.",
  },
};

export function mapHorizonResultCodes(
  resultCodes: HorizonResultCodes | readonly string[] | string,
): { code: PaymentErrorCode; message: string } {
  const codes: string[] = [];
  if (typeof resultCodes === "string") {
    codes.push(resultCodes);
  } else if (Array.isArray(resultCodes)) {
    for (const code of resultCodes) {
      if (typeof code === "string") codes.push(code);
    }
  } else if (isRecord(resultCodes)) {
    const structured = resultCodes as unknown as HorizonResultCodes;
    if (Array.isArray(structured.operations)) {
      for (const operation of structured.operations) {
        if (typeof operation === "string") codes.push(operation);
      }
    }
    if (typeof structured.transaction === "string") {
      codes.push(structured.transaction);
    }
  }

  for (const code of codes) {
    const mapped = RESULT_CODE_MESSAGES[code];
    if (mapped) return mapped;
  }

  return {
    code: "network",
    message:
      "The Stellar network rejected this transaction. Please review the details and try again.",
  };
}

export function isBadSequenceError(
  error: HorizonSubmissionError | HorizonResultCodes,
): boolean {
  const codes =
    error instanceof HorizonSubmissionError ? error.resultCodes : error;
  return codes.transaction?.trim().toLowerCase() === "tx_bad_seq";
}

export interface SubmitSignedTransactionParams {
  signedXdr: string;
  networkId: string;
  signal?: AbortSignal;
}

export interface HorizonTransactionResult {
  hash: string;
  ledger: number;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof DOMException && error.name === "AbortError") return true;
  return error instanceof Error && error.name === "AbortError";
}

/**
 * POSTs a Freighter-signed transaction envelope to Horizon `/transactions`.
 * Throws `HorizonSubmissionError` carrying Horizon's parsed `result_codes` on
 * rejection. The signed XDR is never included in thrown messages or logs.
 */
export async function submitSignedTransaction(
  params: SubmitSignedTransactionParams,
): Promise<HorizonTransactionResult> {
  if (params.signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const baseUrl = getHorizonBaseUrl({
    id: params.networkId,
    name: params.networkId,
  });

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/transactions`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ tx: params.signedXdr }).toString(),
      cache: "no-store",
      signal: params.signal,
    });
  } catch (error) {
    if (isAbortError(error, params.signal)) {
      throw new DOMException("Aborted", "AbortError");
    }
    throw new HorizonSubmissionError(
      "Unable to reach the Stellar network. Check your connection and try again.",
    );
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    if (response.ok) {
      throw new HorizonSubmissionError(
        "Horizon returned an invalid transaction response.",
        {},
        response.status,
      );
    }
  }

  if (!response.ok) {
    const resultCodes = extractHorizonResultCodes(body) ?? {};
    throw new HorizonSubmissionError(
      `Horizon rejected the transaction (${response.status}).`,
      resultCodes,
      response.status,
    );
  }

  const record = isRecord(body) ? body : {};
  const hash = typeof record.hash === "string" ? record.hash.trim() : "";
  const ledgerRaw = record.ledger;
  const ledger =
    typeof ledgerRaw === "number"
      ? ledgerRaw
      : typeof ledgerRaw === "string" && /^\d+$/.test(ledgerRaw)
        ? Number(ledgerRaw)
        : 0;

  if (!hash) {
    throw new HorizonSubmissionError(
      "Horizon returned an invalid transaction response.",
      {},
      response.status,
    );
  }

  return { hash, ledger };
}
