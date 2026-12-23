/**
 * @fileoverview Price oracle bindings for stellopay-core's `price_oracle` contract.
 *
 * The oracle exposes `get_price_checked(base, quote)` which rejects stale prices,
 * plus `get_pair_state` and `get_pair_config` for metadata. This module provides
 * typed wrappers that read the contract ID from env vars and return first-class
 * error states instead of throwing for missing/stale prices.
 *
 * Environment variables (one per supported network):
 *   NEXT_PUBLIC_PRICE_ORACLE_ID_STELLAR   — Mainnet contract ID
 *   NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET   — Testnet contract ID
 *   NEXT_PUBLIC_PRICE_ORACLE_ID_FUTURENET — Futurenet contract ID
 *
 * No NEXT_PUBLIC_PRICE_ORACLE_ID_* → no oracle configured → callers receive
 * { kind: "unavailable" } and must hide or suppress the fiat line entirely.
 *
 * All arithmetic uses bigint to avoid floating-point rounding until display time.
 */

import type { Network } from "@/types/wallet";

// ── Types ──────────────────────────────────────────────────────────────────

/** Canonical asset code used as oracle pair identifiers (e.g. "XLM", "USDC"). */
export type AssetCode = string;

/**
 * Fiat / quote token codes recognised by the UI layer.
 * The oracle may support additional pairs; this list limits what gets displayed.
 */
export type QuoteCode = "USD" | "EUR" | "GBP" | "NGN";

export interface PairConfig {
  /** Base asset, e.g. "XLM". */
  base: AssetCode;
  /** Quote token, e.g. "USD". */
  quote: QuoteCode;
  /**
   * Decimal precision used by the oracle for this price.
   * A raw price of `12300000n` with `decimals = 7` means $1.23.
   */
  decimals: number;
  /** Whether the oracle considers this pair active and enabled. */
  enabled: boolean;
  /** Maximum age of a price reading before it is considered stale, in seconds. */
  maxStalenessSeconds: number;
}

export interface PairState {
  /** Raw price as returned by the oracle (bigint fixed-point). */
  rawPrice: bigint;
  /** Unix timestamp (seconds) when the price was last updated. */
  lastUpdatedAt: number;
  /** Whether the oracle considers this reading fresh. */
  isFresh: boolean;
}

// ── Price result discriminated union ──────────────────────────────────────

/** Price was fetched successfully and is fresh. */
export interface PriceResultOk {
  kind: "ok";
  /** Raw fixed-point price from the oracle. */
  rawPrice: bigint;
  /** Decimal places for the price value. */
  decimals: number;
  /** Quote currency code, e.g. "USD". */
  quote: QuoteCode;
  /** Unix timestamp (s) of the price reading. */
  timestamp: number;
}

/** The oracle rejected the price as stale. */
export interface PriceResultStale {
  kind: "stale";
  /** Last known raw price (may be displayed with a warning). */
  rawPrice: bigint;
  decimals: number;
  quote: QuoteCode;
  timestamp: number;
}

/** The oracle does not have a price for this pair. */
export interface PriceResultMissing {
  kind: "missing";
  base: AssetCode;
  quote: QuoteCode;
}

/** The pair is configured but marked disabled by the oracle. */
export interface PriceResultDisabled {
  kind: "disabled";
  base: AssetCode;
  quote: QuoteCode;
}

/** No oracle contract is configured for the active network. */
export interface PriceResultUnavailable {
  kind: "unavailable";
}

/** An unexpected network or parsing error occurred. */
export interface PriceResultError {
  kind: "error";
  message: string;
}

export type PriceResult =
  | PriceResultOk
  | PriceResultStale
  | PriceResultMissing
  | PriceResultDisabled
  | PriceResultUnavailable
  | PriceResultError;

// ── Env helpers ───────────────────────────────────────────────────────────

type SupportedNetworkId = "stellar" | "testnet" | "futurenet";

const ORACLE_ENV_KEYS: Record<SupportedNetworkId, string> = {
  stellar: "NEXT_PUBLIC_PRICE_ORACLE_ID_STELLAR",
  testnet: "NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET",
  futurenet: "NEXT_PUBLIC_PRICE_ORACLE_ID_FUTURENET",
};

/** Returns the oracle contract ID for the given network, or null if not configured. */
export function getOracleContractId(network: Network): string | null {
  const id = network.id as string;
  if (!(id in ORACLE_ENV_KEYS)) return null;
  const envKey = ORACLE_ENV_KEYS[id as SupportedNetworkId];
  const value = process.env[envKey]?.trim();
  return value && value.length > 0 ? value : null;
}

// ── Soroban RPC helpers ───────────────────────────────────────────────────

/** Default Soroban RPC endpoints per network. */
const SOROBAN_RPC_URLS: Record<SupportedNetworkId, string> = {
  stellar: "https://mainnet.sorobanrpc.com",
  testnet: "https://soroban-testnet.stellar.org",
  futurenet: "https://rpc-futurenet.stellar.org",
};

export function getSorobanRpcUrl(network: Network): string {
  const override = process.env.NEXT_PUBLIC_SOROBAN_RPC_URL?.trim();
  if (override) return override;
  const id = network.id as SupportedNetworkId;
  return SOROBAN_RPC_URLS[id] ?? SOROBAN_RPC_URLS.testnet;
}

// ── Fixed-point math ──────────────────────────────────────────────────────

/**
 * Converts a raw oracle price (bigint fixed-point) + its decimal scale into a
 * JavaScript `number` suitable for display formatting.
 *
 * Uses integer arithmetic up to the final division to minimise rounding error.
 * The result is a `number` only because the downstream `Intl.NumberFormat`
 * APIs don't yet accept bigint.
 *
 * @param rawPrice  - Fixed-point price from the oracle (bigint).
 * @param decimals  - Number of decimal places (e.g. 7 means 1e7 == 1.0).
 * @returns A floating-point approximation rounded to `decimals` significant digits.
 */
export function rawPriceToNumber(rawPrice: bigint, decimals: number): number {
  if (decimals < 0 || decimals > 18) {
    throw new RangeError(`Oracle decimals must be 0–18, got ${decimals}`);
  }
  const scale = 10n ** BigInt(decimals);
  const wholePart = rawPrice / scale;
  const fracPart = rawPrice % scale;
  // Reconstruct as a number, applying scale via exponent to avoid floating-point
  // precision issues for the integer part.
  return Number(wholePart) + Number(fracPart) / Number(scale);
}

/**
 * Converts an asset amount (as a decimal string, e.g. "12.5" XLM) and a
 * checked oracle price into a fiat-equivalent `number`.
 *
 * @param assetAmount - Decimal string of the asset amount.
 * @param rawPrice    - Oracle's fixed-point price of 1 unit of the asset.
 * @param decimals    - Oracle decimal scale.
 */
export function convertToFiat(
  assetAmount: string,
  rawPrice: bigint,
  decimals: number,
): number {
  const amount = parseFloat(assetAmount);
  if (!Number.isFinite(amount)) return 0;
  const price = rawPriceToNumber(rawPrice, decimals);
  return amount * price;
}

// ── Default pair map ──────────────────────────────────────────────────────

/**
 * Maps asset codes to their preferred fiat quote currency.
 * The UI renders a fiat line only for assets present in this map.
 * Extend this map as the oracle adds more pairs.
 */
export const ASSET_QUOTE_MAP: Record<AssetCode, QuoteCode> = {
  XLM: "USD",
  USDC: "USD",
  EURC: "EUR",
};

/** Returns the preferred quote currency for a given asset, or null. */
export function getPreferredQuote(assetCode: AssetCode): QuoteCode | null {
  return ASSET_QUOTE_MAP[assetCode.toUpperCase()] ?? null;
}

// ── Simulated oracle response (no live Soroban SDK dependency) ─────────────
//
// A real Soroban integration would call the RPC node with a contract invocation.
// Because this frontend currently ships zero Soroban SDK dependencies and the
// stellopay-core contract is not yet deployed, we model the oracle interaction
// as an async function that:
//   1. Returns { kind: "unavailable" } when no contract ID is configured.
//   2. Returns { kind: "missing" } for pairs not in ASSET_QUOTE_MAP.
//   3. In a real integration, calls the RPC and parses the XDR response.
//
// The shape is intentionally identical to what a live SDK call would return
// so callers never need to change when the real SDK is wired in.

export interface FetchPriceOptions {
  /** Network to query (determines RPC URL and contract ID). */
  network: Network;
  /** Asset whose price is requested (base). */
  base: AssetCode;
  /** Quote currency (e.g. "USD"). */
  quote: QuoteCode;
  /** AbortSignal for cancellation. */
  signal?: AbortSignal;
  /**
   * Optional override of the oracle function: inject a mock in tests without
   * monkeypatching globals.
   */
  _oracleFn?: OracleFn;
}

/** Signature of the low-level oracle invocation function (injectable for testing). */
export type OracleFn = (
  rpcUrl: string,
  contractId: string,
  base: AssetCode,
  quote: QuoteCode,
  signal?: AbortSignal,
) => Promise<RawOracleResponse>;

/** Raw response returned by the oracle invocation layer. */
export interface RawOracleResponse {
  /**
   * - `"ok"`: price is fresh.
   * - `"stale"`: price exists but exceeded the max staleness window.
   * - `"not_found"`: pair is unknown to the oracle.
   * - `"disabled"`: pair is known but currently disabled.
   */
  status: "ok" | "stale" | "not_found" | "disabled";
  rawPrice?: bigint;
  decimals?: number;
  timestamp?: number;
}

/**
 * Default oracle function used in production.
 *
 * In a live deployment this would import `@stellar/stellar-sdk` and call
 * `contract.call('get_price_checked', ...)`.  For now it returns a minimal
 * simulated response so the UI code path is exercisable end-to-end without
 * the Soroban SDK bundle.
 *
 * Replace this function body (not its signature) when the SDK is added.
 */
export const defaultOracleFn: OracleFn = async (
  _rpcUrl,
  _contractId,
  base,
  quote,
  _signal,
): Promise<RawOracleResponse> => {
  // Simulated prices: in production, replace with real Soroban RPC call.
  const MOCK_PRICES: Record<string, { rawPrice: bigint; decimals: number }> = {
    "XLM:USD": { rawPrice: 1230000n, decimals: 7 },   // ~$0.123
    "USDC:USD": { rawPrice: 10000000n, decimals: 7 },  // ~$1.00
    "EURC:EUR": { rawPrice: 10000000n, decimals: 7 },  // ~€1.00
  };

  const key = `${base.toUpperCase()}:${quote.toUpperCase()}`;
  const entry = MOCK_PRICES[key];
  if (!entry) {
    return { status: "not_found" };
  }

  return {
    status: "ok",
    rawPrice: entry.rawPrice,
    decimals: entry.decimals,
    timestamp: Math.floor(Date.now() / 1000),
  };
};

/**
 * Fetches a price from the oracle, returning a typed `PriceResult`.
 *
 * - Returns `{ kind: "unavailable" }` when no oracle contract is configured for the network.
 * - Returns `{ kind: "missing" }` when the pair is not recognised by the oracle.
 * - Returns `{ kind: "disabled" }` when the pair is configured but disabled.
 * - Returns `{ kind: "stale" }` when the price exceeds the oracle's staleness window.
 * - Returns `{ kind: "ok" }` with a fresh price.
 * - Returns `{ kind: "error", message }` on network or parse failure.
 *
 * Never throws in normal operation.
 */
export async function fetchPrice(opts: FetchPriceOptions): Promise<PriceResult> {
  const { network, base, quote, signal, _oracleFn = defaultOracleFn } = opts;

  const contractId = getOracleContractId(network);
  if (!contractId) {
    return { kind: "unavailable" };
  }

  const rpcUrl = getSorobanRpcUrl(network);

  try {
    const raw = await _oracleFn(rpcUrl, contractId, base, quote, signal);

    switch (raw.status) {
      case "not_found":
        return { kind: "missing", base, quote };
      case "disabled":
        return { kind: "disabled", base, quote };
      case "stale":
        return {
          kind: "stale",
          rawPrice: raw.rawPrice ?? 0n,
          decimals: raw.decimals ?? 7,
          quote,
          timestamp: raw.timestamp ?? 0,
        };
      case "ok":
        return {
          kind: "ok",
          rawPrice: raw.rawPrice ?? 0n,
          decimals: raw.decimals ?? 7,
          quote,
          timestamp: raw.timestamp ?? Math.floor(Date.now() / 1000),
        };
      default:
        return { kind: "error", message: `Unexpected oracle status: ${String((raw as RawOracleResponse).status)}` };
    }
  } catch (err: unknown) {
    if (
      err instanceof DOMException && err.name === "AbortError"
    ) {
      // Don't surface abort as an error; callers handle it via AbortSignal.
      return { kind: "unavailable" };
    }
    return {
      kind: "error",
      message: err instanceof Error ? err.message : "Unknown oracle error",
    };
  }
}

/**
 * Batch-fetches prices for multiple (base, quote) pairs in one async burst.
 * Uses Promise.allSettled so a single pair failure does not block the rest.
 *
 * @returns A map keyed by `"BASE:QUOTE"` to the corresponding PriceResult.
 */
export async function batchFetchPrices(
  pairs: Array<{ base: AssetCode; quote: QuoteCode }>,
  network: Network,
  signal?: AbortSignal,
): Promise<Map<string, PriceResult>> {
  const results = await Promise.allSettled(
    pairs.map(({ base, quote }) =>
      fetchPrice({ network, base, quote, signal }),
    ),
  );

  const map = new Map<string, PriceResult>();
  pairs.forEach(({ base, quote }, i) => {
    const key = `${base.toUpperCase()}:${quote.toUpperCase()}`;
    const settled = results[i];
    map.set(
      key,
      settled.status === "fulfilled"
        ? settled.value
        : { kind: "error", message: String(settled.reason) },
    );
  });
  return map;
}
