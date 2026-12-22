/**
 * @fileoverview Incoming payment reconciliation for invoices and requests.
 *
 * The matcher is a pure function: `matchPayments(openItems, payments)`.
 * Horizon access, cursor persistence and store updates live in the
 * surrounding functions so the matching rules can be tested in isolation.
 */

import type { Network } from "@/types/wallet";
import type { Invoice } from "@/types/invoice";
import { getInvoiceTotalMinorUnits } from "@/types/invoice";
import { formatMinorUnits } from "@/utils/moneyUtils";
import { safeStorage } from "@/utils/safeStorage";
import { getHorizonBaseUrl } from "@/lib/stellar/horizon";
import { recordInvoicePayment } from "@/lib/invoices-store";

export const RECONCILIATION_STORAGE_KEY_PREFIX =
  "stellopay.reconciliation.cursor";

export interface AssetRef {
  code: string;
  issuer?: string | null;
}

export interface OpenItem {
  id: string;
  kind: "invoice" | "request";
  destination: string;
  asset: AssetRef;
  /** Expected amount in asset units. Undefined means any positive amount. */
  amount?: string;
  memo?: string;
  memoType?: string;
  createdAt?: string;
}

export interface IncomingPayment {
  id?: string;
  from?: string;
  to: string;
  asset: AssetRef;
  amount: string;
  memo?: string;
  memoType?: string;
  transactionHash: string;
  createdAt?: string;
}

export interface PaymentMatch {
  itemId: string;
  kind: OpenItem["kind"];
  status: "paid" | "partially-paid";
  payment: IncomingPayment;
  receivedAmount: string;
  txHash: string;
  paidAt: string;
}

export interface RequestLike {
  id: string;
  destination: string;
  amount?: string;
  assetCode?: string;
  assetIssuer?: string;
  memo?: string;
  memoType?: string;
  status: string;
  expiresAt?: string;
  createdAt?: string;
}

export type ReconciliationScope = string | null | undefined;

/** Storage key for the reconciliation cursor, scoped per account. */
export function getReconciliationCursorKey(
  scope: ReconciliationScope,
): string {
  const normalized = typeof scope === "string" ? scope.trim() : "";
  return `${RECONCILIATION_STORAGE_KEY_PREFIX}.${normalized || "default"}`;
}

export function loadReconciliationCursor(
  scope: ReconciliationScope,
): string | undefined {
  const value = safeStorage.getItem(getReconciliationCursorKey(scope));
  return value && value.trim() ? value : undefined;
}

export function saveReconciliationCursor(
  scope: ReconciliationScope,
  cursor: string,
): boolean {
  return safeStorage.setItem(getReconciliationCursorKey(scope), cursor);
}

function normalizeAsset(asset: AssetRef | undefined): AssetRef {
  const code = (asset?.code ?? "XLM").trim().toUpperCase() || "XLM";
  if (code === "XLM") return { code: "XLM" };
  const issuer = asset?.issuer?.trim();
  return issuer ? { code, issuer } : { code };
}

function sameAsset(a: AssetRef, b: AssetRef): boolean {
  const left = normalizeAsset(a);
  const right = normalizeAsset(b);
  return left.code === right.code && (left.issuer ?? "") === (right.issuer ?? "");
}

function normalizeMemoType(value: string | undefined): string {
  const type = (value ?? "text").trim().toLowerCase();
  return type || "text";
}

function normalizeMemo(
  memo: string | undefined,
  memoType: string | undefined,
): string | undefined {
  if (typeof memo !== "string") return undefined;
  const trimmed = memo.trim();
  if (!trimmed) return undefined;
  const type = normalizeMemoType(memoType);
  if (type === "hash" || type === "return") return trimmed;
  return trimmed.replace(/\s+/g, " ").toLowerCase();
}

function memosMatch(item: OpenItem, payment: IncomingPayment): boolean {
  const itemMemo = normalizeMemo(item.memo, item.memoType);
  const paymentMemo = normalizeMemo(payment.memo, payment.memoType);
  if (!itemMemo) return !paymentMemo;
  if (!paymentMemo) return false;
  if (
    normalizeMemoType(item.memoType) !== normalizeMemoType(payment.memoType)
  ) {
    return false;
  }
  return itemMemo === paymentMemo;
}

const STROOPS_PER_UNIT = BigInt(10_000_000);

/** Parses a decimal amount string into stroops (7 decimals). */
export function amountToStroops(value: string): bigint | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text);
  if (!match) return null;
  const fraction = match[2] ?? "";
  return (
    BigInt(match[1]) * STROOPS_PER_UNIT +
    BigInt(fraction.padEnd(7, "0") || "0")
  );
}

function compareAmount(
  expected: string | undefined,
  received: string,
): "paid" | "partially-paid" | null {
  const receivedStroops = amountToStroops(received);
  if (receivedStroops === null || receivedStroops <= BigInt(0)) return null;
  if (expected === undefined || expected.trim() === "") return "paid";
  const expectedStroops = amountToStroops(expected);
  if (expectedStroops === null) return null;
  return receivedStroops < expectedStroops ? "partially-paid" : "paid";
}

function itemMatchesPayment(
  item: OpenItem,
  payment: IncomingPayment,
): "paid" | "partially-paid" | null {
  if (item.destination.trim() !== payment.to.trim()) return null;
  if (!sameAsset(item.asset, payment.asset)) return null;
  if (!memosMatch(item, payment)) return null;
  return compareAmount(item.amount, payment.amount);
}

/**
 * Matches incoming payments to open items.
 *
 * One payment can match at most one item. When several open items share the
 * same destination, asset and memo (duplicate memos), an exact amount match
 * wins; otherwise the earliest item wins. Input order of payments is kept.
 */
export function matchPayments(
  openItems: readonly OpenItem[],
  payments: readonly IncomingPayment[],
): PaymentMatch[] {
  const items = openItems.map((item, index) => ({
    item,
    index,
    matched: false,
  }));
  const matches: PaymentMatch[] = [];
  const seenPayments = new Set<string>();

  for (const payment of payments) {
    const paymentKey =
      payment.id ??
      `${payment.transactionHash}:${payment.to}:${payment.amount}:${payment.asset.code}:${payment.asset.issuer ?? ""}`;
    if (seenPayments.has(paymentKey)) continue;
    seenPayments.add(paymentKey);

    let best:
      | {
          entry: (typeof items)[number];
          status: "paid" | "partially-paid";
          exact: boolean;
        }
      | undefined;

    for (const entry of items) {
      if (entry.matched) continue;
      const status = itemMatchesPayment(entry.item, payment);
      if (!status) continue;
      const expected = entry.item.amount?.trim();
      const exact =
        status === "paid" &&
        (expected === undefined ||
          expected === "" ||
          amountToStroops(expected) === amountToStroops(payment.amount));
      const createdAt = entry.item.createdAt ?? "";
      if (!best) {
        best = { entry, status, exact };
        continue;
      }
      const bestCreatedAt = best.entry.item.createdAt ?? "";
      if (exact && !best.exact) {
        best = { entry, status, exact };
      } else if (exact === best.exact) {
        if (createdAt < bestCreatedAt) {
          best = { entry, status, exact };
        } else if (createdAt === bestCreatedAt && entry.index < best.entry.index) {
          best = { entry, status, exact };
        }
      }
    }

    if (!best) continue;
    best.entry.matched = true;
    matches.push({
      itemId: best.entry.item.id,
      kind: best.entry.item.kind,
      status: best.status,
      payment,
      receivedAmount: payment.amount,
      txHash: payment.transactionHash,
      paidAt: payment.createdAt ?? new Date().toISOString(),
    });
  }

  return matches;
}

/** Builds matcher input from stored invoices and payment requests. */
export function buildOpenItems(
  invoices: readonly Invoice[],
  requests: readonly RequestLike[],
  now: Date = new Date(),
): OpenItem[] {
  const items: OpenItem[] = [];

  for (const invoice of invoices) {
    if (invoice.status !== "sent" || invoice.txHash) continue;
    const destination = invoice.payTo?.trim();
    const memo = invoice.referenceMemo?.trim() || invoice.number;
    if (!destination || !memo) continue;
    const total = getInvoiceTotalMinorUnits(invoice);
    if (total === null) continue;
    items.push({
      id: invoice.id,
      kind: "invoice",
      destination,
      asset: normalizeAsset(
        invoice.asset ?? { code: "XLM" },
      ),
      amount: formatMinorUnits(total),
      memo,
      memoType: "text",
      createdAt: invoice.createdAt,
    });
  }

  for (const request of requests) {
    if (request.status !== "Pending") continue;
    if (request.expiresAt) {
      const expiry = new Date(request.expiresAt);
      if (!Number.isNaN(expiry.getTime()) && expiry.getTime() < now.getTime()) {
        continue;
      }
    }
    const destination = request.destination?.trim();
    if (!destination) continue;
    items.push({
      id: request.id,
      kind: "request",
      destination,
      asset: normalizeAsset({
        code: request.assetCode ?? "XLM",
        issuer: request.assetIssuer,
      }),
      amount: request.amount?.trim() || undefined,
      memo: request.memo,
      memoType: request.memoType,
      createdAt: request.createdAt,
    });
  }

  return items;
}

/** Parses one Horizon payment record into an incoming payment, or null. */
export function parseHorizonPayment(
  record: unknown,
  address: string,
): IncomingPayment | null {
  if (typeof record !== "object" || record === null) return null;
  const raw = record as Record<string, unknown>;
  const type = raw.type;
  if (
    type !== "payment" &&
    type !== "path_payment_strict_send" &&
    type !== "path_payment_strict_receive"
  ) {
    return null;
  }
  if (typeof raw.to !== "string" || raw.to.trim() !== address.trim()) {
    return null;
  }
  if (typeof raw.amount !== "string") return null;
  const amount = raw.amount.trim();
  if (!amountToStroops(amount)) return null;

  let asset: AssetRef;
  if (raw.asset_type === "native") {
    asset = { code: "XLM" };
  } else if (
    typeof raw.asset_code === "string" &&
    raw.asset_code.trim().length > 0
  ) {
    asset = {
      code: raw.asset_code,
      issuer: typeof raw.asset_issuer === "string" ? raw.asset_issuer : undefined,
    };
  } else {
    return null;
  }

  const transaction =
    typeof raw.transaction === "object" && raw.transaction !== null
      ? (raw.transaction as Record<string, unknown>)
      : undefined;
  const transactionHash =
    (typeof raw.transaction_hash === "string" && raw.transaction_hash) ||
    (typeof transaction?.hash === "string" && transaction.hash) ||
    undefined;
  if (!transactionHash) return null;

  const rawMemo =
    typeof transaction?.memo === "string"
      ? transaction.memo
      : typeof raw.memo === "string"
        ? raw.memo
        : undefined;
  const rawMemoType =
    typeof transaction?.memo_type === "string"
      ? transaction.memo_type
      : typeof raw.memo_type === "string"
        ? raw.memo_type
        : undefined;
  const memoType = rawMemoType?.toLowerCase() === "none" ? undefined : rawMemoType;
  const memo = memoType ? rawMemo : rawMemo;

  return {
    id: typeof raw.id === "string" ? raw.id : undefined,
    from: typeof raw.from === "string" ? raw.from : undefined,
    to: raw.to,
    asset,
    amount,
    memo,
    memoType,
    transactionHash,
    createdAt:
      (typeof transaction?.created_at === "string" &&
        transaction.created_at) ||
      (typeof raw.created_at === "string" ? raw.created_at : undefined),
  };
}

export interface FetchPaymentsParams {
  address: string;
  network: Network;
  cursor?: string;
  limit?: number;
  fetchImpl?: typeof fetch;
}

export interface FetchPaymentsResult {
  payments: IncomingPayment[];
  cursor?: string;
}

const MAX_PAYMENT_PAGES = 20;

/** Fetches incoming payments for an account since a stored cursor. */
export async function fetchAccountPayments(
  params: FetchPaymentsParams,
): Promise<FetchPaymentsResult> {
  const doFetch = params.fetchImpl ?? fetch;
  if (typeof doFetch !== "function") {
    throw new Error("Fetch is not available in this environment.");
  }
  const baseUrl = getHorizonBaseUrl(params.network);
  const limit = params.limit ?? 200;
  let cursor = params.cursor;
  let lastCursor = params.cursor;
  const payments: IncomingPayment[] = [];

  for (let page = 0; page < MAX_PAYMENT_PAGES; page += 1) {
    const url = new URL(
      `${baseUrl}/accounts/${encodeURIComponent(params.address)}/payments`,
    );
    url.searchParams.set("join", "transactions");
    url.searchParams.set("order", "asc");
    url.searchParams.set("limit", String(limit));
    if (cursor) url.searchParams.set("cursor", cursor);

    const response = await doFetch(url.toString(), {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (response.status === 404) {
      return { payments, cursor: lastCursor };
    }
    if (!response.ok) {
      throw new Error(`Horizon request failed (${response.status}).`);
    }
    const body: unknown = await response.json();
    const records =
      typeof body === "object" &&
      body !== null &&
      "_embedded" in body &&
      typeof (body as { _embedded?: unknown })._embedded === "object" &&
      (body as { _embedded?: { records?: unknown } })._embedded !== null
        ? (body as { _embedded: { records?: unknown } })._embedded.records
        : undefined;
    if (!Array.isArray(records)) {
      throw new Error("Horizon returned an invalid payments response.");
    }

    for (const record of records) {
      if (
        typeof record === "object" &&
        record !== null &&
        typeof (record as { paging_token?: unknown }).paging_token === "string"
      ) {
        lastCursor = (record as { paging_token: string }).paging_token;
      }
      const payment = parseHorizonPayment(record, params.address);
      if (payment) payments.push(payment);
    }

    if (records.length < limit) break;
    const nextCursor =
      typeof records[records.length - 1] === "object" &&
      records[records.length - 1] !== null
        ? (records[records.length - 1] as { paging_token?: unknown }).paging_token
        : undefined;
    if (typeof nextCursor !== "string" || !nextCursor || nextCursor === cursor) {
      break;
    }
    cursor = nextCursor;
  }

  return { payments, cursor: lastCursor };
}

export interface CheckAccountPaymentsParams {
  /** Account scope (from createAccountScope) used to store the cursor. */
  account: ReconciliationScope;
  address: string;
  network: Network;
  invoices?: readonly Invoice[];
  requests?: readonly RequestLike[];
  applyRequestMatch?: (match: PaymentMatch) => void;
  fetchImpl?: typeof fetch;
  now?: Date;
}

/**
 * Fetches new incoming payments since the stored cursor, matches them to open
 * invoices and requests, applies the matches to the invoice store (and the
 * optional request callback), then advances the cursor.
 */
export async function checkAccountPayments(
  params: CheckAccountPaymentsParams,
): Promise<PaymentMatch[]> {
  const now = params.now ?? new Date();
  const openItems = buildOpenItems(
    params.invoices ?? [],
    params.requests ?? [],
    now,
  );
  if (openItems.length === 0) return [];

  const cursor = loadReconciliationCursor(params.account);
  const { payments, cursor: nextCursor } = await fetchAccountPayments({
    address: params.address,
    network: params.network,
    cursor,
    fetchImpl: params.fetchImpl,
  });

  const matches = matchPayments(openItems, payments);

  for (const match of matches) {
    if (match.kind === "invoice") {
      recordInvoicePayment(params.account, match.itemId, {
        status: match.status,
        txHash: match.txHash,
        paidAt: match.paidAt,
        receivedAmount: match.receivedAmount,
      });
    } else {
      params.applyRequestMatch?.(match);
    }
  }

  if (nextCursor) saveReconciliationCursor(params.account, nextCursor);
  return matches;
}
