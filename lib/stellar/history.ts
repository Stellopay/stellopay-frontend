/**
 * @fileoverview Horizon-backed transaction history for the connected account.
 *
 * Reads `/accounts/:id/payments?join=transactions` (payments, account creation,
 * path payments and account merges) and maps each record to the UI's existing
 * `Transaction` shape. All Horizon responses are validated with zod before use.
 */

import type { Network } from "@/types/wallet";
import type { Transaction } from "@/types/transaction";
import {
  getHorizonBaseUrl,
  HORIZON_REQUEST_TIMEOUT_MS,
  HorizonApiError,
} from "@/lib/stellar/horizon";
import {
  parseHorizonPaymentsPage,
  parseHorizonTransaction,
  type RawHorizonPayment,
  type RawHorizonTransaction,
} from "@/lib/api/response-validation";

export const HORIZON_PAYMENTS_MAX_LIMIT = 200;
export const HORIZON_PAYMENTS_DEFAULT_LIMIT = 20;
/** Horizon has no date filter; walk at most this many pages per request. */
export const HORIZON_HISTORY_MAX_PAGES = 10;

/** A Horizon 404 for a transaction lookup (or an unfunded account's history). */
export class HorizonNotFoundError extends Error {
  readonly code = "HORIZON_NOT_FOUND" as const;
  readonly status = 404;

  constructor(resource: string) {
    super(`Horizon resource was not found: ${resource}.`);
    this.name = "HorizonNotFoundError";
  }
}

function clampLimit(limit: number | undefined): number {
  const value = Number(limit);
  if (!Number.isFinite(value)) return HORIZON_PAYMENTS_DEFAULT_LIMIT;
  return Math.min(
    Math.max(Math.trunc(value), 1),
    HORIZON_PAYMENTS_MAX_LIMIT,
  );
}

async function fetchHorizonJson(
  url: string,
  resource: string,
  signal?: AbortSignal,
): Promise<unknown> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, HORIZON_REQUEST_TIMEOUT_MS);

  try {
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
    } catch (error) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (timedOut) {
        throw new HorizonApiError("Horizon request timed out.", "timeout");
      }
      if (error instanceof HorizonApiError) throw error;
      throw new HorizonApiError("Horizon request failed.", "network");
    }

    if (response.status === 404) {
      throw new HorizonNotFoundError(resource);
    }
    if (!response.ok) {
      throw new HorizonApiError(
        `Horizon request failed (${response.status}).`,
        "http",
        response.status,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new HorizonApiError(
        "Horizon returned invalid JSON.",
        "invalid_response",
      );
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export interface HorizonPaymentsPage {
  records: RawHorizonPayment[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface FetchHorizonPaymentsParams {
  address: string;
  network: Network;
  cursor?: string | null;
  limit?: number;
  signal?: AbortSignal;
}

/** Fetch and validate one descending page of an account's Horizon payments. */
export async function fetchHorizonPaymentsPage(
  params: FetchHorizonPaymentsParams,
): Promise<HorizonPaymentsPage> {
  const { address, network, cursor, signal } = params;
  const limit = clampLimit(params.limit);
  const baseUrl = getHorizonBaseUrl(network);
  const url = new URL(
    `${baseUrl}/accounts/${encodeURIComponent(address)}/payments`,
  );
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("order", "desc");
  url.searchParams.set("join", "transactions");
  if (cursor) {
    url.searchParams.set("cursor", cursor);
  }

  const body = await fetchHorizonJson(
    url.toString(),
    `payments for ${address}`,
    signal,
  );
  const page = parseHorizonPaymentsPage(body);
  const records = page._embedded.records;
  // Horizon does not send a reliable end marker; a short page is the end.
  const hasMore = records.length === limit;
  const nextCursor = hasMore
    ? (records[records.length - 1]?.paging_token ?? null)
    : null;

  return { records, nextCursor, hasMore };
}

/** Fetch and validate `GET /transactions/{hash}`. */
export async function fetchHorizonTransaction(
  hash: string,
  network: Network,
  signal?: AbortSignal,
): Promise<RawHorizonTransaction> {
  const baseUrl = getHorizonBaseUrl(network);
  const url = `${baseUrl}/transactions/${encodeURIComponent(hash)}`;
  const body = await fetchHorizonJson(url, `transaction ${hash}`, signal);
  return parseHorizonTransaction(body);
}

export function isOutgoingHorizonPayment(
  payment: RawHorizonPayment,
  accountId: string,
): boolean {
  switch (payment.type) {
    case "payment":
    case "path_payment_strict_receive":
    case "path_payment_strict_send":
      if (payment.from !== undefined) return payment.from === accountId;
      break;
    case "create_account":
      if (payment.funder !== undefined) return payment.funder === accountId;
      break;
    case "account_merge":
      if (payment.account !== undefined) return payment.account === accountId;
      break;
  }
  return payment.source_account === accountId;
}

function counterpartyFor(
  payment: RawHorizonPayment,
  accountId: string,
  outgoing: boolean,
): string {
  switch (payment.type) {
    case "payment":
    case "path_payment_strict_receive":
    case "path_payment_strict_send":
      return (outgoing ? payment.to : payment.from) ?? "";
    case "create_account":
      return (outgoing ? payment.account : payment.funder) ?? "";
    case "account_merge":
      return (outgoing ? payment.into : payment.account) ?? "";
  }
}

function paymentToken(payment: RawHorizonPayment): string {
  switch (payment.type) {
    case "payment":
    case "path_payment_strict_receive":
    case "path_payment_strict_send": {
      if (payment.asset_type === "native") return "XLM";
      return payment.asset_code ?? "XLM";
    }
    case "create_account":
    case "account_merge":
      return "XLM";
  }
}

function paymentAmountString(payment: RawHorizonPayment): string {
  switch (payment.type) {
    case "payment":
      return payment.amount ?? "0";
    case "path_payment_strict_receive":
    case "path_payment_strict_send":
      return payment.amount ?? payment.destination_amount ?? "0";
    case "create_account":
      return payment.starting_balance ?? "0";
    case "account_merge":
      return "0";
  }
}

function splitTimestamp(iso: string): { date: string; time: string } {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return { date: iso.slice(0, 10), time: "" };
  }
  const hours24 = parsed.getUTCHours();
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const minutes = String(parsed.getUTCMinutes()).padStart(2, "0");
  const period = hours24 >= 12 ? "PM" : "AM";
  return {
    date: parsed.toISOString().slice(0, 10),
    time: `${String(hours12).padStart(2, "0")}:${minutes}${period}`,
  };
}

function formatFee(feeCharged: string | undefined): string | undefined {
  if (!feeCharged) return undefined;
  const stroops = Number(feeCharged);
  if (!Number.isFinite(stroops)) return undefined;
  const xlm = (stroops / 10_000_000)
    .toFixed(7)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
  return `${xlm || "0"} XLM`;
}

function memoFromJoinedTransaction(
  transaction: RawHorizonPayment["transaction"],
): string | undefined {
  if (!transaction) return undefined;
  if (transaction.memo_type === "none") return undefined;
  const memo = transaction.memo?.trim();
  return memo ? memo : undefined;
}

/** Map one Horizon payment record to the app's `Transaction` shape. */
export function mapHorizonPaymentToTransaction(
  payment: RawHorizonPayment,
  accountId: string,
): Transaction {
  const outgoing = isOutgoingHorizonPayment(payment, accountId);
  const { date, time } = splitTimestamp(payment.created_at);
  const amountNumber = Number(paymentAmountString(payment));
  const signedAmount = Number.isFinite(amountNumber)
    ? outgoing
      ? -Math.abs(amountNumber)
      : Math.abs(amountNumber)
    : 0;
  const joined = payment.transaction;
  const successful =
    payment.transaction_successful ?? joined?.successful ?? true;
  const hash = payment.transaction_hash;
  const memo = memoFromJoinedTransaction(joined);
  const fee = formatFee(joined?.fee_charged);
  const counterparty = counterpartyFor(payment, accountId, outgoing);

  const transaction: Transaction = {
    id: payment.id,
    type: outgoing ? "Payment Sent" : "Payment Received",
    txId: `#${hash.slice(0, 8).toUpperCase()}`,
    address: counterparty,
    date,
    time,
    token: paymentToken(payment),
    amount: signedAmount,
    status: successful ? "Completed" : "Failed",
    statusColor: successful ? "success" : "destructive",
  };
  if (memo) transaction.memo = memo;
  if (counterparty) transaction.counterparty = counterparty;
  if (fee) transaction.fee = fee;
  transaction.hash = hash;
  return transaction;
}

/** Map a Horizon `/transactions/{hash}` record to `Transaction`. */
export function mapHorizonTransactionToTransaction(
  raw: RawHorizonTransaction,
): Transaction {
  const { date, time } = splitTimestamp(raw.created_at);
  const successful = raw.successful ?? true;
  const memo =
    raw.memo_type === "none" ? undefined : raw.memo?.trim() || undefined;
  const fee = formatFee(raw.fee_charged);
  const transaction: Transaction = {
    id: raw.id ?? raw.hash,
    type: "Transaction",
    txId: `#${raw.hash.slice(0, 8).toUpperCase()}`,
    address: raw.source_account,
    date,
    time,
    token: "XLM",
    amount: 0,
    status: successful ? "Completed" : "Failed",
    statusColor: successful ? "success" : "destructive",
    hash: raw.hash,
  };
  if (memo) transaction.memo = memo;
  if (fee) transaction.fee = fee;
  return transaction;
}

export interface MonthlyOutgoingOptions {
  address: string;
  network: Network;
  now?: Date;
  signal?: AbortSignal;
  maxPages?: number;
}

export interface MonthlyOutgoingSummary {
  amount: number;
  count: number;
  /** True when the page cap was hit before the whole month was scanned. */
  truncated: boolean;
}

/** UTC calendar-month bounds `[start, end)` for the month containing `now`. */
export function getMonthBounds(now: Date = new Date()): {
  start: number;
  end: number;
} {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return { start, end };
}

/**
 * Sum outgoing payments created in the current UTC calendar month.
 * Walks Horizon pages newest-first and stops once `created_at < monthStart`.
 */
export async function getMonthlyOutgoingSummary(
  options: MonthlyOutgoingOptions,
): Promise<MonthlyOutgoingSummary> {
  const {
    address,
    network,
    now = new Date(),
    signal,
    maxPages = HORIZON_HISTORY_MAX_PAGES,
  } = options;
  const { start, end } = getMonthBounds(now);

  let amount = 0;
  let count = 0;
  let cursor: string | null = null;
  let truncated = false;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const page = await fetchHorizonPaymentsPage({
      address,
      network,
      cursor,
      limit: HORIZON_PAYMENTS_MAX_LIMIT,
      signal,
    });

    let reachedOlderMonth = false;
    for (const record of page.records) {
      const createdAt = Date.parse(record.created_at);
      if (Number.isNaN(createdAt)) continue;
      if (createdAt < start) {
        reachedOlderMonth = true;
        break;
      }
      if (createdAt >= end) continue;
      if (!isOutgoingHorizonPayment(record, address)) continue;
      const mapped = mapHorizonPaymentToTransaction(record, address);
      amount += Math.abs(mapped.amount);
      count += 1;
    }

    if (reachedOlderMonth) break;
    if (!page.hasMore || !page.nextCursor) break;
    cursor = page.nextCursor;
    if (pageIndex === maxPages - 1) {
      truncated = true;
    }
  }

  return { amount, count, truncated };
}

export function formatPaidThisMonth(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  if (safe === 0) return "$ 0";
  return `$ ${safe.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
