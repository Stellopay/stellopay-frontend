/**
 * @fileoverview Horizon path finding for cross-asset payments.
 *
 * Fetches `/paths/strict-send` and `/paths/strict-receive` quotes, validates
 * every response with zod, and builds the matching Stellar path payment
 * operation. Heights and bounds stay decimal strings; slippage math lives in
 * `utils/amountUtils.ts` and operates on exact bigint stroops.
 */

import { Keypair, Operation, xdr } from "@stellar/stellar-sdk";
import { z } from "zod";
import type { Network } from "@/types/wallet";
import { getAccount, getHorizonBaseUrl } from "@/lib/stellar/horizon";
import {
  applySlippage,
  formatStroopsToAmount,
  parseAmountToStroops,
  STROOPS_PER_UNIT,
} from "@/utils/amountUtils";

export const PATH_QUOTE_DEBOUNCE_MS = 300;
export const PATH_QUOTE_TTL_MS = 30_000;
export const DEFAULT_SLIPPAGE_PERCENT = "1";
export const DEFAULT_SLIPPAGE_BPS = 100;

export type PathPaymentMode = "strict-send" | "strict-receive";

export interface PathAsset {
  code: string;
  /** `null` for native XLM, otherwise the issuer G-address. */
  issuer: string | null;
}

export interface PathQuote {
  mode: PathPaymentMode;
  sourceAsset: PathAsset;
  sourceAmount: string;
  destinationAsset: PathAsset;
  destinationAmount: string;
  path: PathAsset[];
  fetchedAt: number;
}

export interface PathQuoteBounds {
  /** Quoted source amount (exact for strict-send, quoted for strict-receive). */
  sourceAmount: string;
  /** Exact send amount for strict-send. */
  sendAmount: string;
  /** Maximum send amount including slippage for strict-receive. */
  sendMax: string;
  /** Quoted destination amount. */
  destinationAmount: string;
  /** Minimum destination amount including slippage for strict-send. */
  destMin: string;
}

export type PathQuoteErrorCode =
  | "http"
  | "network"
  | "invalid_response"
  | "no_path"
  | "invalid_request";

export class PathQuoteError extends Error {
  readonly code: PathQuoteErrorCode;
  readonly status?: number;

  constructor(message: string, code: PathQuoteErrorCode, status?: number) {
    super(message);
    this.name = "PathQuoteError";
    this.code = code;
    this.status = status;
  }
}

/** Error codes returned by Horizon when a path payment needs a fresh quote. */
export const RE_QUOTE_RESULT_CODES = [
  "op_under_dest_min",
  "op_over_source_max",
  "op_too_few_offers",
] as const;
export type ReQuoteResultCode = (typeof RE_QUOTE_RESULT_CODES)[number];

export const PATH_PAYMENT_REQUOTE_MESSAGE =
  "The exchange rate moved before your payment was submitted. A fresh quote has been loaded — review the updated amounts and try again.";

export function isPathPaymentReQuoteError(error: unknown): boolean {
  const candidates: unknown[] = [error];
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    candidates.push(record.message, record.code, record.resultCodes, record.result_codes);
  }
  const text = candidates
    .map((value) => {
      if (typeof value === "string") return value;
      if (Array.isArray(value)) return value.map(String).join(" ");
      if (value && typeof value === "object") {
        try {
          return JSON.stringify(value);
        } catch {
          return "";
        }
      }
      return "";
    })
    .join(" ");
  return RE_QUOTE_RESULT_CODES.some((code) => text.includes(code));
}

export function isNativePathAsset(asset: PathAsset): boolean {
  return asset.code.toUpperCase() === "XLM" && asset.issuer === null;
}

export function isSamePathAsset(a: PathAsset, b: PathAsset): boolean {
  return (
    a.code.trim().toUpperCase() === b.code.trim().toUpperCase() &&
    (a.issuer ?? null) === (b.issuer ?? null)
  );
}

export function pathAssetKey(asset: PathAsset): string {
  const code = asset.code.trim().toUpperCase();
  return asset.issuer ? `${code}:${asset.issuer}` : code;
}

export function normalizePathAsset(
  code: string,
  issuer?: string | null,
): PathAsset {
  const normalizedCode = code.trim().toUpperCase();
  const normalizedIssuer = issuer?.trim() || null;
  if (normalizedCode === "XLM" && (!normalizedIssuer || normalizedIssuer === "native")) {
    return { code: "XLM", issuer: null };
  }
  return { code: normalizedCode, issuer: normalizedIssuer };
}

export function slippagePercentToBps(percent: string): number {
  const trimmed = percent.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    throw new RangeError("Enter a slippage percentage with up to 2 decimals.");
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 50) {
    throw new RangeError("Slippage must be between 0% and 50%.");
  }
  return Math.round(value * 100);
}

export function isPathQuoteStale(
  quote: Pick<PathQuote, "fetchedAt">,
  now: number = Date.now(),
): boolean {
  return now - quote.fetchedAt >= PATH_QUOTE_TTL_MS;
}

/** Conversion rate expressed as destination units per 1 source unit. */
export function getQuoteRate(quote: PathQuote): string {
  const source = parseAmountToStroops(quote.sourceAmount, { allowZero: true });
  const destination = parseAmountToStroops(quote.destinationAmount, {
    allowZero: true,
  });
  if (!source.ok || !destination.ok || source.stroops === BigInt(0)) {
    return "0";
  }
  const rateStroops =
    (destination.stroops * STROOPS_PER_UNIT) / source.stroops;
  return formatStroopsToAmount(rateStroops);
}

export function getQuoteBounds(
  quote: PathQuote,
  slippageBps: number = DEFAULT_SLIPPAGE_BPS,
): PathQuoteBounds {
  if (quote.mode === "strict-send") {
    return {
      sourceAmount: quote.sourceAmount,
      sendAmount: quote.sourceAmount,
      sendMax: quote.sourceAmount,
      destinationAmount: quote.destinationAmount,
      destMin: applySlippage(quote.destinationAmount, slippageBps, "min"),
    };
  }
  return {
    sourceAmount: quote.sourceAmount,
    sendAmount: quote.sourceAmount,
    sendMax: applySlippage(quote.sourceAmount, slippageBps, "max"),
    destinationAmount: quote.destinationAmount,
    destMin: quote.destinationAmount,
  };
}

// ── Horizon response validation ─────────────────────────────────────────────

const horizonAssetTypeSchema = z.enum([
  "native",
  "credit_alphanum4",
  "credit_alphanum12",
]);
const horizonAmountSchema = z
  .string()
  .regex(/^\d+(?:\.\d{1,7})?$/, "Expected a Horizon decimal amount string");

function requireIssuedFields(
  value: { asset_type: string; asset_code?: string; asset_issuer?: string },
  ctx: z.RefinementCtx,
  basePath: (string | number)[],
): void {
  if (value.asset_type !== "native") {
    if (!value.asset_code) {
      ctx.addIssue({
        code: "custom",
        path: [...basePath, "asset_code"],
        message: "Issued assets require an asset_code.",
      });
    }
    if (!value.asset_issuer) {
      ctx.addIssue({
        code: "custom",
        path: [...basePath, "asset_issuer"],
        message: "Issued assets require an asset_issuer.",
      });
    }
  }
}

const pathHopSchema = z
  .object({
    asset_type: horizonAssetTypeSchema,
    asset_code: z.string().min(1).optional(),
    asset_issuer: z.string().min(1).optional(),
  })
  .superRefine((value, ctx) => requireIssuedFields(value, ctx, []));

const pathRecordSchema = z
  .object({
    source_asset_type: horizonAssetTypeSchema,
    source_asset_code: z.string().min(1).optional(),
    source_asset_issuer: z.string().min(1).optional(),
    source_amount: horizonAmountSchema,
    destination_asset_type: horizonAssetTypeSchema,
    destination_asset_code: z.string().min(1).optional(),
    destination_asset_issuer: z.string().min(1).optional(),
    destination_amount: horizonAmountSchema,
    path: z.array(pathHopSchema),
  })
  .superRefine((value, ctx) => {
    requireIssuedFields(
      {
        asset_type: value.source_asset_type,
        asset_code: value.source_asset_code,
        asset_issuer: value.source_asset_issuer,
      },
      ctx,
      ["source"],
    );
    requireIssuedFields(
      {
        asset_type: value.destination_asset_type,
        asset_code: value.destination_asset_code,
        asset_issuer: value.destination_asset_issuer,
      },
      ctx,
      ["destination"],
    );
  });

const pathsResponseSchema = z.object({
  _embedded: z.object({
    records: z.array(pathRecordSchema),
  }),
});

type HorizonAssetType = z.infer<typeof horizonAssetTypeSchema>;
type HorizonPathRecord = z.infer<typeof pathRecordSchema>;

function toPathAsset(
  assetType: HorizonAssetType,
  code?: string,
  issuer?: string,
): PathAsset {
  if (assetType === "native") return { code: "XLM", issuer: null };
  return { code: (code ?? "").toUpperCase(), issuer: issuer ?? null };
}

function recordToQuote(
  record: HorizonPathRecord,
  mode: PathPaymentMode,
  fetchedAt: number,
): PathQuote {
  return {
    mode,
    sourceAsset: toPathAsset(
      record.source_asset_type,
      record.source_asset_code,
      record.source_asset_issuer,
    ),
    sourceAmount: record.source_amount,
    destinationAsset: toPathAsset(
      record.destination_asset_type,
      record.destination_asset_code,
      record.destination_asset_issuer,
    ),
    destinationAmount: record.destination_amount,
    path: record.path.map((hop) =>
      toPathAsset(hop.asset_type, hop.asset_code, hop.asset_issuer),
    ),
    fetchedAt,
  };
}

/**
 * Validates a raw Horizon `/paths/*` response and returns the best (first)
 * quote, or `null` when Horizon found no path.
 */
export function parsePathsResponse(
  raw: unknown,
  mode: PathPaymentMode,
  fetchedAt: number = Date.now(),
): PathQuote | null {
  const parsed = pathsResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new PathQuoteError(
      "Horizon returned an invalid path response.",
      "invalid_response",
    );
  }
  const first = parsed.data._embedded.records[0];
  return first ? recordToQuote(first, mode, fetchedAt) : null;
}

// ── Fetching ────────────────────────────────────────────────────────────────

function assetTypeFor(asset: PathAsset): HorizonAssetType {
  if (isNativePathAsset(asset)) return "native";
  return asset.code.length <= 4 ? "credit_alphanum4" : "credit_alphanum12";
}

function horizonAssetParam(asset: PathAsset): string {
  if (isNativePathAsset(asset)) return "native";
  if (!asset.issuer) {
    throw new PathQuoteError(
      `An issuer is required for ${asset.code} paths.`,
      "invalid_request",
    );
  }
  return `${asset.code}:${asset.issuer}`;
}

function setAssetQuery(
  params: URLSearchParams,
  prefix: "source" | "destination",
  asset: PathAsset,
): void {
  const assetType = assetTypeFor(asset);
  params.set(`${prefix}_asset_type`, assetType);
  if (assetType !== "native") {
    if (!asset.issuer) {
      throw new PathQuoteError(
        `An issuer is required for ${asset.code} paths.`,
        "invalid_request",
      );
    }
    params.set(`${prefix}_asset_code`, asset.code);
    params.set(`${prefix}_asset_issuer`, asset.issuer);
  }
}

export interface FetchPathQuoteParams {
  network: Network;
  mode: PathPaymentMode;
  sourceAccount: string;
  destinationAccount: string;
  sourceAsset: PathAsset;
  destinationAsset: PathAsset;
  /** Source amount for strict-send, destination amount for strict-receive. */
  amount: string;
  signal?: AbortSignal;
}

/** Builds the Horizon path query URL for a quote request. */
export function buildPathQuoteUrl(params: Omit<FetchPathQuoteParams, "signal">): string {
  const parsed = parseAmountToStroops(params.amount, { allowZero: false });
  if (!parsed.ok) {
    throw new PathQuoteError(parsed.message, "invalid_request");
  }

  const baseUrl = getHorizonBaseUrl(params.network);
  const url = new URL(
    `${baseUrl}/paths/${params.mode === "strict-send" ? "strict-send" : "strict-receive"}`,
  );
  const query = url.searchParams;

  if (params.mode === "strict-send") {
    setAssetQuery(query, "source", params.sourceAsset);
    query.set("source_amount", parsed.normalized);
    // Horizon requires exactly one of destination_account or destination_assets.
    query.set("destination_assets", horizonAssetParam(params.destinationAsset));
  } else {
    query.set("source_account", params.sourceAccount);
    setAssetQuery(query, "destination", params.destinationAsset);
    query.set("destination_amount", parsed.normalized);
  }

  return url.toString();
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

export async function fetchPathQuote(
  params: FetchPathQuoteParams,
): Promise<PathQuote> {
  const { signal } = params;
  if (signal?.aborted) throw abortError();

  const url = buildPathQuoteUrl(params);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new PathQuoteError(
      "Could not reach Horizon to fetch a conversion path.",
      "network",
    );
  }

  if (!response.ok) {
    throw new PathQuoteError(
      response.status === 400
        ? "Horizon rejected the path quote request."
        : `Horizon path lookup failed (${response.status}).`,
      "http",
      response.status,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (signal?.aborted) throw abortError();
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new PathQuoteError(
      "Horizon returned invalid JSON for the path quote.",
      "invalid_response",
    );
  }

  const quote = parsePathsResponse(body, params.mode);
  if (!quote) {
    throw new PathQuoteError(
      "No conversion path is available for this asset pair.",
      "no_path",
    );
  }
  return quote;
}

// ── Recipient trusted assets ────────────────────────────────────────────────

export interface RecipientAsset {
  code: string;
  issuer: string | null;
}

/** Lists native XLM plus every non-pool trustline the recipient holds. */
export async function fetchRecipientAssets(
  recipientAddress: string,
  network: Network,
  signal?: AbortSignal,
): Promise<RecipientAsset[]> {
  const account = await getAccount(recipientAddress, network, signal);
  const assets: RecipientAsset[] = [{ code: "XLM", issuer: null }];
  const seen = new Set<string>(["XLM"]);

  for (const trustline of account.trustlines) {
    if (!trustline.assetIssuer) continue;
    const asset = normalizePathAsset(trustline.assetCode, trustline.assetIssuer);
    const key = pathAssetKey(asset);
    if (seen.has(key)) continue;
    seen.add(key);
    assets.push(asset);
  }

  return assets;
}

// ── Operation building ──────────────────────────────────────────────────────

type SdkAsset = Parameters<typeof Operation.pathPaymentStrictSend>[0]["sendAsset"];

function toXdrAsset(asset: PathAsset): xdr.Asset {
  if (isNativePathAsset(asset)) return xdr.Asset.assetTypeNative();
  if (!/^[A-Za-z0-9]{1,12}$/.test(asset.code)) {
    throw new Error(`Invalid Stellar asset code: ${asset.code}.`);
  }
  if (!asset.issuer) {
    throw new Error(`Issuer is required for ${asset.code}.`);
  }
  const issuer = Keypair.fromPublicKey(asset.issuer).xdrAccountId();
  if (asset.code.length <= 4) {
    return xdr.Asset.assetTypeCreditAlphanum4(
      new xdr.AlphaNum4({
        assetCode: asset.code.padEnd(4, "\0"),
        issuer,
      }),
    );
  }
  return xdr.Asset.assetTypeCreditAlphanum12(
    new xdr.AlphaNum12({
      assetCode: asset.code.padEnd(12, "\0"),
      issuer,
    }),
  );
}

/**
 * Operation only calls `toXdrObject()` on assets. Building the xdr asset
 * directly also avoids a jsdom realm mismatch in the SDK's `Asset.toXdrObject`.
 */
function toSdkAsset(asset: PathAsset): SdkAsset {
  const xdrAsset = toXdrAsset(asset);
  return { toXdrObject: () => xdrAsset } as unknown as SdkAsset;
}

export interface BuildPathPaymentOperationParams {
  quote: PathQuote;
  destination: string;
  slippageBps?: number;
  source?: string;
}

export type PathPaymentOperation = ReturnType<typeof Operation.pathPaymentStrictSend>;

/**
 * Builds the `pathPaymentStrictSend` or `pathPaymentStrictReceive` operation
 * matching the quote's mode, applying the slippage bound to `destMin`/`sendMax`.
 */
export function buildPathPaymentOperation({
  quote,
  destination,
  slippageBps = DEFAULT_SLIPPAGE_BPS,
  source,
}: BuildPathPaymentOperationParams): PathPaymentOperation {
  const bounds = getQuoteBounds(quote, slippageBps);
  const sendAsset = toSdkAsset(quote.sourceAsset);
  const destAsset = toSdkAsset(quote.destinationAsset);
  const path = quote.path.map(toSdkAsset);
  const sourceOption = source ? { source } : {};

  if (quote.mode === "strict-send") {
    return Operation.pathPaymentStrictSend({
      sendAsset,
      sendAmount: bounds.sendAmount,
      destination,
      destAsset,
      destMin: bounds.destMin,
      path,
      ...sourceOption,
    });
  }

  return Operation.pathPaymentStrictReceive({
    sendAsset,
    sendMax: bounds.sendMax,
    destination,
    destAsset,
    destAmount: bounds.destinationAmount,
    path,
    ...sourceOption,
  });
}

// ── Debounced quote scheduler ───────────────────────────────────────────────

export interface PathQuoteCallbacks {
  onLoading?: () => void;
  onQuote: (quote: PathQuote) => void;
  onError: (error: unknown) => void;
}

export interface PathQuoteSchedulerOptions {
  fetchQuote?: (params: FetchPathQuoteParams) => Promise<PathQuote>;
  debounceMs?: number;
}

export interface PathQuoteScheduler {
  /** Debounces; replaces any pending timer or in-flight request. */
  schedule: (params: FetchPathQuoteParams, callbacks: PathQuoteCallbacks) => void;
  /** Fetches immediately, aborting any pending/in-flight request. */
  refresh: (params: FetchPathQuoteParams, callbacks: PathQuoteCallbacks) => void;
  /** Cancels pending timers and aborts in-flight requests. */
  cancel: () => void;
}

export function createPathQuoteScheduler(
  options: PathQuoteSchedulerOptions = {},
): PathQuoteScheduler {
  const fetchQuote = options.fetchQuote ?? fetchPathQuote;
  const debounceMs = options.debounceMs ?? PATH_QUOTE_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let activeId = 0;

  const cancel = () => {
    activeId += 1;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    controller?.abort();
    controller = null;
  };

  const run = (
    params: FetchPathQuoteParams,
    callbacks: PathQuoteCallbacks,
    immediate: boolean,
  ) => {
    cancel();
    const id = activeId;
    const requestController = new AbortController();
    controller = requestController;
    callbacks.onLoading?.();

    const execute = async () => {
      timer = null;
      if (id !== activeId || requestController.signal.aborted) return;
      try {
        const quote = await fetchQuote({
          ...params,
          signal: requestController.signal,
        });
        if (id !== activeId || requestController.signal.aborted) return;
        callbacks.onQuote(quote);
      } catch (error) {
        if (id !== activeId || requestController.signal.aborted) return;
        if (error instanceof Error && error.name === "AbortError") return;
        callbacks.onError(error);
      }
    };

    if (immediate) {
      void execute();
    } else {
      timer = setTimeout(() => {
        void execute();
      }, debounceMs);
    }
  };

  return {
    schedule: (params, callbacks) => run(params, callbacks, false),
    refresh: (params, callbacks) => run(params, callbacks, true),
    cancel,
  };
}
