"use client";

/**
 * @fileoverview useFiatValue — React hook that converts an on-chain asset amount
 * into its fiat equivalent using the price_oracle contract.
 *
 * Usage:
 * ```tsx
 * const { fiat, status, timestamp } = useFiatValue("12.5", "XLM");
 * ```
 *
 * Returns `{ status: "unavailable" }` when no oracle is configured for the
 * active network, so callers can hide the fiat line without conditional branching.
 * Never surfaces a fiat number derived from a stale or missing price.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "@/context/wallet-context";
import {
  batchFetchPrices,
  convertToFiat,
  getPreferredQuote,
  getOracleContractId,
  type AssetCode,
  type PriceResult,
  type QuoteCode,
} from "@/lib/soroban/oracle";

// ── Cache ──────────────────────────────────────────────────────────────────
// Module-level cache shared across all hook instances to avoid duplicate
// RPC calls for the same pair on the same screen.

const PRICE_CACHE_TTL_MS = 30_000; // 30 s
const PRICE_REFRESH_INTERVAL_MS = 60_000; // re-fetch every 60 s

interface PriceCacheEntry {
  result: PriceResult;
  fetchedAt: number;
}

const priceCache = new Map<string, PriceCacheEntry>();

function readPriceCache(key: string): PriceCacheEntry | null {
  const entry = priceCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt > PRICE_CACHE_TTL_MS) {
    priceCache.delete(key);
    return null;
  }
  return entry;
}

/** Clears the price cache (useful in tests or after network switch). */
export function clearPriceCache(): void {
  priceCache.clear();
}

// ── Hook result ────────────────────────────────────────────────────────────

export type FiatValueStatus =
  | "loading"
  | "ok"
  | "stale"
  | "missing"
  | "disabled"
  | "unavailable"
  | "error";

export interface UseFiatValueResult {
  /**
   * Fiat-equivalent amount (e.g. 1.53 for $1.53).
   * Only present when status is "ok".
   */
  fiatAmount: number | null;
  /**
   * ISO 4217 quote currency code for the fiat amount (e.g. "USD").
   * Only present when status is "ok".
   */
  quoteCurrency: QuoteCode | null;
  /**
   * Overall lifecycle status:
   * - "loading":     fetch in progress
   * - "ok":          fresh price, fiatAmount is valid
   * - "stale":       oracle rejected price as stale — do not display the amount
   * - "missing":     no price pair exists for this asset
   * - "disabled":    pair is configured but disabled by oracle
   * - "unavailable": no oracle configured for the active network
   * - "error":       unexpected fetch failure
   */
  status: FiatValueStatus;
  /**
   * Unix timestamp (s) of the price reading.
   * Present when status is "ok" or "stale".
   */
  timestamp: number | null;
  /** Human-readable error message when status is "error". */
  errorMessage: string | null;
  /** Call to force a re-fetch, bypassing the cache. */
  refetch: () => void;
}

// ── Hook ───────────────────────────────────────────────────────────────────

/**
 * Converts `amount` of `assetCode` to its fiat equivalent using the price oracle.
 *
 * @param amount    - Decimal string of the asset quantity (e.g. "12.5").
 * @param assetCode - Asset identifier (e.g. "XLM", "USDC").
 * @returns A `UseFiatValueResult` with the conversion and status information.
 *
 * @example
 * ```tsx
 * function BalanceLine({ xlm }: { xlm: string }) {
 *   const { fiatAmount, quoteCurrency, status, timestamp } = useFiatValue(xlm, "XLM");
 *
 *   if (status === "unavailable" || status === "missing" || status === "disabled") {
 *     return null;
 *   }
 *   if (status === "loading") return <Skeleton />;
 *   if (status === "stale") return <span aria-live="polite">Price unavailable</span>;
 *   if (status === "error") return null;
 *
 *   return (
 *     <span title={`Price as of ${new Date(timestamp! * 1000).toLocaleTimeString()}`}>
 *       ≈ {formatFiatValue(fiatAmount!, quoteCurrency!)}
 *     </span>
 *   );
 * }
 * ```
 */
export function useFiatValue(
  amount: string | number,
  assetCode: AssetCode,
): UseFiatValueResult {
  const { network } = useWallet();
  const oracleConfigured = !!getOracleContractId(network);

  const normalizedAmount = String(amount);
  const quote = getPreferredQuote(assetCode);

  // Stable cache key
  const cacheKey = `${network.id}:${assetCode.toUpperCase()}:${quote ?? "none"}`;

  const [priceResult, setPriceResult] = useState<PriceResult | null>(() => {
    return readPriceCache(cacheKey)?.result ?? null;
  });
  const [isLoading, setIsLoading] = useState(() => {
    return oracleConfigured && !!quote && !readPriceCache(cacheKey);
  });
  const [fetchTick, setFetchTick] = useState(0);
  const latestRequestId = useRef(0);

  const refetch = useCallback(() => {
    priceCache.delete(cacheKey);
    setFetchTick((t) => t + 1);
  }, [cacheKey]);

  // Sync state when cacheKey changes (network/asset switch)
  const prevCacheKey = useRef(cacheKey);
  if (prevCacheKey.current !== cacheKey) {
    prevCacheKey.current = cacheKey;
    const cached = readPriceCache(cacheKey);
    setPriceResult(cached?.result ?? null);
    setIsLoading(oracleConfigured && !!quote && !cached);
  }

  // Fetch effect
  useEffect(() => {
    if (!oracleConfigured || !quote) {
      setIsLoading(false);
      return;
    }

    const cached = readPriceCache(cacheKey);
    if (cached && fetchTick === 0) {
      setPriceResult(cached.result);
      setIsLoading(false);
      return;
    }

    const controller = new AbortController();
    const requestId = ++latestRequestId.current;
    setIsLoading(true);

    batchFetchPrices(
      [{ base: assetCode.toUpperCase() as AssetCode, quote }],
      network,
      controller.signal,
    ).then((map) => {
      if (requestId !== latestRequestId.current) return;
      const result = map.get(`${assetCode.toUpperCase()}:${quote}`) ?? {
        kind: "missing" as const,
        base: assetCode.toUpperCase(),
        quote,
      };
      priceCache.set(cacheKey, { result, fetchedAt: Date.now() });
      setPriceResult(result);
      setIsLoading(false);
    });

    return () => {
      controller.abort();
    };
    // fetchTick intentionally drives re-fetches; eslint-disable-next-line is correct here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, fetchTick, oracleConfigured]);

  // Periodic refresh
  useEffect(() => {
    if (!oracleConfigured || !quote) return;
    const id = setInterval(() => {
      priceCache.delete(cacheKey);
      setFetchTick((t) => t + 1);
    }, PRICE_REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [cacheKey, oracleConfigured, quote]);

  // ── Derive result ──────────────────────────────────────────────────────

  if (!oracleConfigured || !quote) {
    return {
      fiatAmount: null,
      quoteCurrency: null,
      status: "unavailable",
      timestamp: null,
      errorMessage: null,
      refetch,
    };
  }

  if (isLoading) {
    return {
      fiatAmount: null,
      quoteCurrency: quote,
      status: "loading",
      timestamp: null,
      errorMessage: null,
      refetch,
    };
  }

  if (!priceResult) {
    return {
      fiatAmount: null,
      quoteCurrency: quote,
      status: "unavailable",
      timestamp: null,
      errorMessage: null,
      refetch,
    };
  }

  switch (priceResult.kind) {
    case "ok": {
      const fiatAmount = convertToFiat(
        normalizedAmount,
        priceResult.rawPrice,
        priceResult.decimals,
      );
      return {
        fiatAmount,
        quoteCurrency: quote,
        status: "ok",
        timestamp: priceResult.timestamp,
        errorMessage: null,
        refetch,
      };
    }
    case "stale":
      return {
        fiatAmount: null,
        quoteCurrency: quote,
        status: "stale",
        timestamp: priceResult.timestamp,
        errorMessage: null,
        refetch,
      };
    case "missing":
      return {
        fiatAmount: null,
        quoteCurrency: quote,
        status: "missing",
        timestamp: null,
        errorMessage: null,
        refetch,
      };
    case "disabled":
      return {
        fiatAmount: null,
        quoteCurrency: quote,
        status: "disabled",
        timestamp: null,
        errorMessage: null,
        refetch,
      };
    case "unavailable":
      return {
        fiatAmount: null,
        quoteCurrency: quote,
        status: "unavailable",
        timestamp: null,
        errorMessage: null,
        refetch,
      };
    case "error":
      return {
        fiatAmount: null,
        quoteCurrency: quote,
        status: "error",
        timestamp: null,
        errorMessage: priceResult.message,
        refetch,
      };
    default:
      return {
        fiatAmount: null,
        quoteCurrency: quote,
        status: "unavailable",
        timestamp: null,
        errorMessage: null,
        refetch,
      };
  }
}
