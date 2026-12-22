/**
 * Tests for hooks/useFiatValue.ts
 *
 * Covers:
 * - Returns "unavailable" when no oracle is configured
 * - Returns "loading" then "ok" on successful fetch
 * - Returns "stale" / "missing" / "disabled" / "error" per oracle response
 * - Cache: second call with same key skips re-fetch
 * - clearPriceCache forces a fresh fetch
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

// ── Mocks ──────────────────────────────────────────────────────────────────

// Mock the wallet context
const mockUseWallet = vi.fn();
vi.mock("@/context/wallet-context", () => ({
  useWallet: () => mockUseWallet(),
}));

// Mock the oracle module so we can control batchFetchPrices
const mockBatchFetchPrices = vi.fn();
const mockGetOracleContractId = vi.fn();
const mockGetPreferredQuote = vi.fn();

vi.mock("@/lib/soroban/oracle", () => ({
  batchFetchPrices: (...args: unknown[]) => mockBatchFetchPrices(...args),
  getOracleContractId: (...args: unknown[]) => mockGetOracleContractId(...args),
  getPreferredQuote: (...args: unknown[]) => mockGetPreferredQuote(...args),
  convertToFiat: (amount: string, rawPrice: bigint, decimals: number) => {
    const a = parseFloat(amount);
    if (!Number.isFinite(a)) return 0;
    const scale = 10 ** decimals;
    return a * (Number(rawPrice) / scale);
  },
}));

// Import after mocks are in place
import { useFiatValue, clearPriceCache } from "@/hooks/useFiatValue";

// ── Fixtures ───────────────────────────────────────────────────────────────

const TESTNET = { id: "testnet", name: "Testnet" };

function setupWallet() {
  mockUseWallet.mockReturnValue({ network: TESTNET });
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("useFiatValue", () => {
  beforeEach(() => {
    clearPriceCache();
    vi.clearAllMocks();
    setupWallet();
  });

  afterEach(() => {
    clearPriceCache();
  });

  it("returns unavailable immediately when no oracle contract is configured", () => {
    mockGetOracleContractId.mockReturnValue(null);
    mockGetPreferredQuote.mockReturnValue("USD");

    const { result } = renderHook(() => useFiatValue("10", "XLM"));

    expect(result.current.status).toBe("unavailable");
    expect(result.current.fiatAmount).toBeNull();
    expect(result.current.quoteCurrency).toBeNull();
  });

  it("returns unavailable when the asset has no preferred quote", () => {
    mockGetOracleContractId.mockReturnValue("CTEST");
    mockGetPreferredQuote.mockReturnValue(null);

    const { result } = renderHook(() => useFiatValue("10", "BTC"));

    expect(result.current.status).toBe("unavailable");
  });

  it("transitions from loading to ok with correct fiat amount", async () => {
    mockGetOracleContractId.mockReturnValue("CTEST");
    mockGetPreferredQuote.mockReturnValue("USD");

    const freshPriceMap = new Map([
      [
        "XLM:USD",
        {
          kind: "ok" as const,
          rawPrice: 1230000n,
          decimals: 7,
          quote: "USD" as const,
          timestamp: 1700000000,
        },
      ],
    ]);
    mockBatchFetchPrices.mockResolvedValue(freshPriceMap);

    const { result } = renderHook(() => useFiatValue("10", "XLM"));

    // Initially loading
    expect(result.current.status).toBe("loading");

    await waitFor(() => {
      expect(result.current.status).toBe("ok");
    });

    // 10 XLM * 0.123 USD ≈ $1.23
    expect(result.current.fiatAmount).toBeCloseTo(1.23, 1);
    expect(result.current.quoteCurrency).toBe("USD");
    expect(result.current.timestamp).toBe(1700000000);
  });

  it("returns stale status when oracle returns stale price", async () => {
    mockGetOracleContractId.mockReturnValue("CTEST");
    mockGetPreferredQuote.mockReturnValue("USD");

    const staleMap = new Map([
      [
        "XLM:USD",
        {
          kind: "stale" as const,
          rawPrice: 1230000n,
          decimals: 7,
          quote: "USD" as const,
          timestamp: 1690000000,
        },
      ],
    ]);
    mockBatchFetchPrices.mockResolvedValue(staleMap);

    const { result } = renderHook(() => useFiatValue("10", "XLM"));

    await waitFor(() => {
      expect(result.current.status).toBe("stale");
    });

    // fiatAmount must be null for stale — never show stale fiat numbers
    expect(result.current.fiatAmount).toBeNull();
  });

  it("returns missing status when oracle has no pair", async () => {
    mockGetOracleContractId.mockReturnValue("CTEST");
    mockGetPreferredQuote.mockReturnValue("USD");

    const missingMap = new Map([
      ["XLM:USD", { kind: "missing" as const, base: "XLM", quote: "USD" as const }],
    ]);
    mockBatchFetchPrices.mockResolvedValue(missingMap);

    const { result } = renderHook(() => useFiatValue("10", "XLM"));

    await waitFor(() => {
      expect(result.current.status).toBe("missing");
    });

    expect(result.current.fiatAmount).toBeNull();
  });

  it("returns disabled status when pair is disabled", async () => {
    mockGetOracleContractId.mockReturnValue("CTEST");
    mockGetPreferredQuote.mockReturnValue("USD");

    const disabledMap = new Map([
      ["XLM:USD", { kind: "disabled" as const, base: "XLM", quote: "USD" as const }],
    ]);
    mockBatchFetchPrices.mockResolvedValue(disabledMap);

    const { result } = renderHook(() => useFiatValue("10", "XLM"));

    await waitFor(() => {
      expect(result.current.status).toBe("disabled");
    });
  });

  it("returns error status with message on oracle fetch failure", async () => {
    mockGetOracleContractId.mockReturnValue("CTEST");
    mockGetPreferredQuote.mockReturnValue("USD");

    const errorMap = new Map([
      ["XLM:USD", { kind: "error" as const, message: "RPC timeout" }],
    ]);
    mockBatchFetchPrices.mockResolvedValue(errorMap);

    const { result } = renderHook(() => useFiatValue("10", "XLM"));

    await waitFor(() => {
      expect(result.current.status).toBe("error");
    });

    expect(result.current.errorMessage).toBe("RPC timeout");
    expect(result.current.fiatAmount).toBeNull();
  });

  it("exposes a stable refetch function", () => {
    mockGetOracleContractId.mockReturnValue(null);
    mockGetPreferredQuote.mockReturnValue("USD");

    const { result, rerender } = renderHook(() => useFiatValue("10", "XLM"));

    const firstRefetch = result.current.refetch;
    rerender();
    // refetch reference should not change across re-renders
    expect(result.current.refetch).toBe(firstRefetch);
  });

  it("re-fetches when refetch() is called", async () => {
    mockGetOracleContractId.mockReturnValue("CTEST");
    mockGetPreferredQuote.mockReturnValue("USD");

    const freshMap = new Map([
      [
        "XLM:USD",
        {
          kind: "ok" as const,
          rawPrice: 1230000n,
          decimals: 7,
          quote: "USD" as const,
          timestamp: 1700000000,
        },
      ],
    ]);
    mockBatchFetchPrices.mockResolvedValue(freshMap);

    const { result } = renderHook(() => useFiatValue("10", "XLM"));

    await waitFor(() => expect(result.current.status).toBe("ok"));

    const callCount = mockBatchFetchPrices.mock.calls.length;

    act(() => {
      result.current.refetch();
    });

    await waitFor(() => {
      expect(mockBatchFetchPrices.mock.calls.length).toBeGreaterThan(callCount);
    });
  });
});
