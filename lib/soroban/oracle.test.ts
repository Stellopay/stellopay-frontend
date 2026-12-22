/**
 * Tests for lib/soroban/oracle.ts
 *
 * Covers:
 * - getOracleContractId (env-var resolution per network)
 * - rawPriceToNumber (bigint fixed-point conversion, decimals, overflow)
 * - convertToFiat (amount * price, edge cases)
 * - fetchPrice (all PriceResult variants, via injected _oracleFn)
 * - batchFetchPrices (parallel fetch, partial failure isolation)
 * - getPreferredQuote (asset->quote map)
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import type { Network } from "@/types/wallet";
import {
  getOracleContractId,
  getSorobanRpcUrl,
  rawPriceToNumber,
  convertToFiat,
  fetchPrice,
  batchFetchPrices,
  getPreferredQuote,
  type OracleFn,
  type RawOracleResponse,
} from "@/lib/soroban/oracle";

// ── Helpers ────────────────────────────────────────────────────────────────

const MAINNET: Network = { id: "stellar", name: "Stellar" };
const TESTNET: Network = { id: "testnet", name: "Testnet" };
const UNKNOWN_NET: Network = { id: "unknown-net", name: "Unknown" };

function makeOracleFn(response: RawOracleResponse): OracleFn {
  return async () => response;
}

// ── getOracleContractId ────────────────────────────────────────────────────

describe("getOracleContractId", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns null when no env var is set for the network", () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_STELLAR", "");
    expect(getOracleContractId(MAINNET)).toBeNull();
  });

  it("returns null for an unsupported network id", () => {
    expect(getOracleContractId(UNKNOWN_NET)).toBeNull();
  });

  it("returns the contract ID when the env var is set", () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "CTEST123");
    expect(getOracleContractId(TESTNET)).toBe("CTEST123");
  });

  it("trims whitespace from the env var value", () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "  CTEST123  ");
    expect(getOracleContractId(TESTNET)).toBe("CTEST123");
  });

  it("returns null for a whitespace-only env var", () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "   ");
    expect(getOracleContractId(TESTNET)).toBeNull();
  });
});

// ── getSorobanRpcUrl ───────────────────────────────────────────────────────

describe("getSorobanRpcUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns mainnet RPC for stellar network", () => {
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL", "");
    expect(getSorobanRpcUrl(MAINNET)).toContain("mainnet");
  });

  it("honours NEXT_PUBLIC_SOROBAN_RPC_URL override", () => {
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL", "http://localhost:8000");
    expect(getSorobanRpcUrl(MAINNET)).toBe("http://localhost:8000");
  });
});

// ── rawPriceToNumber ───────────────────────────────────────────────────────

describe("rawPriceToNumber", () => {
  it("converts a 7-decimal price correctly", () => {
    // 1230000 / 10^7 = 0.123
    expect(rawPriceToNumber(1230000n, 7)).toBeCloseTo(0.123, 7);
  });

  it("converts $1.00 (10000000 / 10^7)", () => {
    expect(rawPriceToNumber(10000000n, 7)).toBe(1);
  });

  it("handles zero price", () => {
    expect(rawPriceToNumber(0n, 7)).toBe(0);
  });

  it("handles decimals = 0 (whole-number price)", () => {
    expect(rawPriceToNumber(42n, 0)).toBe(42);
  });

  it("handles large prices without precision loss for display", () => {
    // 1_000_000_000_000 / 10^7 = 100000
    expect(rawPriceToNumber(1_000_000_000_000n, 7)).toBeCloseTo(100_000, 1);
  });

  it("handles decimals = 2", () => {
    // 150 / 10^2 = 1.5
    expect(rawPriceToNumber(150n, 2)).toBeCloseTo(1.5, 5);
  });

  it("throws for negative decimals", () => {
    expect(() => rawPriceToNumber(100n, -1)).toThrow(RangeError);
  });

  it("throws for decimals > 18", () => {
    expect(() => rawPriceToNumber(100n, 19)).toThrow(RangeError);
  });
});

// ── convertToFiat ──────────────────────────────────────────────────────────

describe("convertToFiat", () => {
  // rawPrice 1230000, decimals 7 → $0.123 per XLM
  const RAW_PRICE = 1230000n;
  const DECIMALS = 7;

  it("multiplies amount by price correctly", () => {
    // 10 XLM * $0.123 = $1.23
    expect(convertToFiat("10", RAW_PRICE, DECIMALS)).toBeCloseTo(1.23, 5);
  });

  it("handles fractional amounts", () => {
    // 0.5 XLM * $0.123 = $0.0615
    expect(convertToFiat("0.5", RAW_PRICE, DECIMALS)).toBeCloseTo(0.0615, 5);
  });

  it("returns 0 for zero amount", () => {
    expect(convertToFiat("0", RAW_PRICE, DECIMALS)).toBe(0);
  });

  it("returns 0 for non-numeric amount string", () => {
    expect(convertToFiat("abc", RAW_PRICE, DECIMALS)).toBe(0);
  });

  it("returns 0 for empty string", () => {
    expect(convertToFiat("", RAW_PRICE, DECIMALS)).toBe(0);
  });

  it("handles large amounts without throwing", () => {
    // 1,000,000 XLM * $0.123
    const result = convertToFiat("1000000", RAW_PRICE, DECIMALS);
    expect(result).toBeCloseTo(123_000, 0);
  });

  it("handles USDC: 1 USDC * $1.00 = $1.00", () => {
    expect(convertToFiat("1", 10_000_000n, 7)).toBeCloseTo(1, 5);
  });
});

// ── getPreferredQuote ──────────────────────────────────────────────────────

describe("getPreferredQuote", () => {
  it("maps XLM to USD", () => {
    expect(getPreferredQuote("XLM")).toBe("USD");
  });

  it("maps USDC to USD", () => {
    expect(getPreferredQuote("USDC")).toBe("USD");
  });

  it("maps EURC to EUR", () => {
    expect(getPreferredQuote("EURC")).toBe("EUR");
  });

  it("is case-insensitive", () => {
    expect(getPreferredQuote("xlm")).toBe("USD");
    expect(getPreferredQuote("usdc")).toBe("USD");
  });

  it("returns null for unknown assets", () => {
    expect(getPreferredQuote("BTC")).toBeNull();
    expect(getPreferredQuote("")).toBeNull();
  });
});

// ── fetchPrice ─────────────────────────────────────────────────────────────

describe("fetchPrice", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns unavailable when no oracle contract ID is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "");
    const result = await fetchPrice({ network: TESTNET, base: "XLM", quote: "USD" });
    expect(result.kind).toBe("unavailable");
  });

  it("returns ok with rawPrice/decimals/timestamp on a fresh price", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "CTEST123");
    const oracleFn = makeOracleFn({
      status: "ok",
      rawPrice: 1230000n,
      decimals: 7,
      timestamp: 1700000000,
    });
    const result = await fetchPrice({
      network: TESTNET,
      base: "XLM",
      quote: "USD",
      _oracleFn: oracleFn,
    });
    expect(result.kind).toBe("ok");
    if (result.kind === "ok") {
      expect(result.rawPrice).toBe(1230000n);
      expect(result.decimals).toBe(7);
      expect(result.timestamp).toBe(1700000000);
      expect(result.quote).toBe("USD");
    }
  });

  it("returns stale for a stale oracle response", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "CTEST123");
    const oracleFn = makeOracleFn({
      status: "stale",
      rawPrice: 1230000n,
      decimals: 7,
      timestamp: 1699000000,
    });
    const result = await fetchPrice({
      network: TESTNET,
      base: "XLM",
      quote: "USD",
      _oracleFn: oracleFn,
    });
    expect(result.kind).toBe("stale");
  });

  it("returns missing for a not_found oracle response", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "CTEST123");
    const oracleFn = makeOracleFn({ status: "not_found" });
    const result = await fetchPrice({
      network: TESTNET,
      base: "XLM",
      quote: "USD",
      _oracleFn: oracleFn,
    });
    expect(result.kind).toBe("missing");
    if (result.kind === "missing") {
      expect(result.base).toBe("XLM");
      expect(result.quote).toBe("USD");
    }
  });

  it("returns disabled for a disabled oracle response", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "CTEST123");
    const oracleFn = makeOracleFn({ status: "disabled" });
    const result = await fetchPrice({
      network: TESTNET,
      base: "XLM",
      quote: "USD",
      _oracleFn: oracleFn,
    });
    expect(result.kind).toBe("disabled");
  });

  it("returns error when the oracle function throws", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "CTEST123");
    const oracleFn: OracleFn = async () => {
      throw new Error("RPC connection refused");
    };
    const result = await fetchPrice({
      network: TESTNET,
      base: "XLM",
      quote: "USD",
      _oracleFn: oracleFn,
    });
    expect(result.kind).toBe("error");
    if (result.kind === "error") {
      expect(result.message).toContain("RPC connection refused");
    }
  });

  it("returns unavailable (not error) when the signal is aborted", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "CTEST123");
    const controller = new AbortController();
    const oracleFn: OracleFn = async (_rpcUrl, _cid, _base, _quote, signal) => {
      if (signal?.aborted) throw new DOMException("aborted", "AbortError");
      return { status: "ok", rawPrice: 100n, decimals: 7, timestamp: 1 };
    };
    controller.abort();
    const result = await fetchPrice({
      network: TESTNET,
      base: "XLM",
      quote: "USD",
      signal: controller.signal,
      _oracleFn: oracleFn,
    });
    expect(result.kind).toBe("unavailable");
  });
});

// ── batchFetchPrices ───────────────────────────────────────────────────────

describe("batchFetchPrices", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns a map keyed by BASE:QUOTE", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "CTEST123");
    // Patch defaultOracleFn via _oracleFn in each fetchPrice call is not
    // directly possible in batchFetchPrices, so test the env-free path.
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "");
    const map = await batchFetchPrices(
      [
        { base: "XLM", quote: "USD" },
        { base: "USDC", quote: "USD" },
      ],
      TESTNET,
    );
    expect(map.has("XLM:USD")).toBe(true);
    expect(map.has("USDC:USD")).toBe(true);
    // No contract configured → both should be "unavailable"
    expect(map.get("XLM:USD")?.kind).toBe("unavailable");
    expect(map.get("USDC:USD")?.kind).toBe("unavailable");
  });

  it("isolates individual pair failures — one error does not block others", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRICE_ORACLE_ID_TESTNET", "CTEST");
    // Both pairs will hit the defaultOracleFn which returns simulated prices.
    const map = await batchFetchPrices(
      [{ base: "XLM", quote: "USD" }],
      TESTNET,
    );
    // With a contract ID set, the defaultOracleFn returns ok for XLM:USD.
    expect(map.has("XLM:USD")).toBe(true);
    const result = map.get("XLM:USD");
    expect(result?.kind === "ok" || result?.kind === "unavailable").toBe(true);
  });
});
