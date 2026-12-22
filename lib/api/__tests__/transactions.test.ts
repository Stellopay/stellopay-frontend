import {
  MAX_TRANSACTION_PAGE_SIZE,
  MIN_TRANSACTION_PAGE_SIZE,
  getTransactionById,
  getTransactions,
  getTransactionsCursor,
  getAccountSummary,
  getPaymentHistory,
  TransactionNotFoundError,
} from "../transactions";
import {
  parseAccountSummary,
  ApiResponseValidationError,
} from "../response-validation";
import { allTransactions } from "@/lib/transactions";
import {
  getAccount,
  HorizonAccountNotFoundError,
  type HorizonAccount,
} from "@/lib/stellar/horizon";
import { getMonthlyOutgoingSummary } from "@/lib/stellar/history";
import page1 from "@/lib/stellar/__fixtures__/horizon-payments-page-1.json";
import page2 from "@/lib/stellar/__fixtures__/horizon-payments-page-2.json";

vi.mock("@/lib/stellar/horizon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stellar/horizon")>()),
  getAccount: vi.fn(),
}));

vi.mock("@/lib/stellar/history", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stellar/history")>()),
  getMonthlyOutgoingSummary: vi.fn(),
}));

beforeAll(() => {
  vi.stubEnv("NODE_ENV", "test");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("getTransactions", () => {
  it("returns first page with default params", async () => {
    const result = await getTransactions();
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(6);
    expect(result.data.length).toBeLessThanOrEqual(6);
    expect(result.total).toBeGreaterThan(0);
    expect(result.totalPages).toBeGreaterThanOrEqual(1);
  });

  it("paginates correctly", async () => {
    const page1 = await getTransactions({ page: 1, pageSize: 2 });
    const page2 = await getTransactions({ page: 2, pageSize: 2 });
    expect(page1.data.length).toBe(2);
    expect(page2.data[0]?.id).not.toBe(page1.data[0]?.id);
  });

  it("clamps page to valid range", async () => {
    const result = await getTransactions({ page: 9999, pageSize: 6 });
    expect(result.page).toBe(result.totalPages);
  });

  it("clamps negative page to the first page", async () => {
    const result = await getTransactions({ page: -4, pageSize: 2 });
    expect(result.page).toBe(1);
    expect(result.data).toHaveLength(2);
  });

  it("clamps zero and negative pageSize to the minimum", async () => {
    const zeroPageSize = await getTransactions({ pageSize: 0 });
    const negativePageSize = await getTransactions({ pageSize: -10 });

    expect(zeroPageSize.pageSize).toBe(MIN_TRANSACTION_PAGE_SIZE);
    expect(zeroPageSize.totalPages).toBe(zeroPageSize.total);
    expect(zeroPageSize.data).toHaveLength(MIN_TRANSACTION_PAGE_SIZE);
    expect(negativePageSize.pageSize).toBe(MIN_TRANSACTION_PAGE_SIZE);
    expect(negativePageSize.data).toHaveLength(MIN_TRANSACTION_PAGE_SIZE);
  });

  it("clamps pageSize to the maximum", async () => {
    const result = await getTransactions({ pageSize: 10_000 });

    expect(result.pageSize).toBe(MAX_TRANSACTION_PAGE_SIZE);
    expect(result.totalPages).toBe(1);
    expect(result.data).toHaveLength(result.total);
  });

  it("falls back to the default pageSize for non-finite values", async () => {
    const result = await getTransactions({ pageSize: Number.NaN });

    expect(result.pageSize).toBe(6);
    expect(Number.isFinite(result.totalPages)).toBe(true);
  });

  it("rejects invalid fromDate and toDate filters", async () => {
    await expect(
      getTransactions({ filters: { fromDate: "not-a-date" } }),
    ).rejects.toThrow("Invalid fromDate");
    await expect(
      getTransactions({ filters: { toDate: "also-not-a-date" } }),
    ).rejects.toThrow("Invalid toDate");
  });

  it("treats empty date filters as unset", async () => {
    const result = await getTransactions({
      filters: { fromDate: "", toDate: "   " },
    });

    expect(result.total).toBeGreaterThan(0);
    expect(result.data.length).toBeGreaterThan(0);
  });

  it("filters by searchQuery USDC", async () => {
    const result = await getTransactions({
      filters: { searchQuery: "USDC" },
      pageSize: 100,
    });
    result.data.forEach((t) => expect(t.token).toBe("USDC"));
  });

  it("filters by selectedFilter Payment Sent", async () => {
    const result = await getTransactions({
      filters: { selectedFilter: "Payment Sent" },
      pageSize: 100,
    });
    result.data.forEach((t) => expect(t.type).toBe("Payment Sent"));
  });

  it("sorts by absolute amount ascending", async () => {
    const result = await getTransactions({
      filters: { sortConfigs: [{ field: "amount", direction: "asc" }] },
      pageSize: 100,
    });
    const amounts = result.data.map((t) => Math.abs(t.amount));
    const sorted = [...amounts].sort((a, b) => a - b);
    expect(amounts).toEqual(sorted);
  });

  it("sorts by absolute amount descending", async () => {
    const result = await getTransactions({
      filters: { sortConfigs: [{ field: "amount", direction: "desc" }] },
      pageSize: 100,
    });
    const amounts = result.data.map((t) => Math.abs(t.amount));
    const sorted = [...amounts].sort((a, b) => b - a);
    expect(amounts).toEqual(sorted);
  });

  it("returns empty when no match", async () => {
    const result = await getTransactions({
      filters: { searchQuery: "DOESNOTEXIST_XYZ" },
    });
    expect(result.data).toHaveLength(0);
    expect(result.total).toBe(0);
  });

  it("filters by plain-text transaction filter query across status and address", async () => {
    const failed = await getTransactions({
      filters: { filterQuery: "failed" },
      pageSize: 100,
    });
    expect(failed.total).toBeGreaterThan(0);
    failed.data.forEach((t) =>
      expect(t.status.toLowerCase()).toContain("failed"),
    );

    const address = failed.data[0]?.address.slice(0, 8);
    expect(address).toBeTruthy();

    const byAddress = await getTransactions({
      filters: { filterQuery: address },
      pageSize: 100,
    });
    expect(byAddress.total).toBeGreaterThan(0);
    byAddress.data.forEach((t) =>
      expect(t.address.toLowerCase()).toContain(address!.toLowerCase()),
    );
  });

  it("each transaction has required fields", async () => {
    const result = await getTransactions({ pageSize: 100 });
    result.data.forEach((t) => {
      expect(t).toHaveProperty("id");
      expect(t).toHaveProperty("type");
      expect(t).toHaveProperty("address");
      expect(t).toHaveProperty("date");
      expect(t).toHaveProperty("token");
      expect(typeof t.amount).toBe("number");
      expect(["Completed", "Pending", "Failed"]).toContain(t.status);
    });
  });
});

describe("getTransactionById", () => {
  it("returns a validated transaction by its id", async () => {
    const transaction = await getTransactionById("1");

    expect(transaction).toMatchObject({
      id: "1",
      txId: "#TXNT2345",
      amount: -607.87,
    });
  });

  it("trims a valid id and rejects invalid or unknown ids with a typed error", async () => {
    await expect(getTransactionById(" 1 ")).resolves.toMatchObject({ id: "1" });
    await expect(getTransactionById("  ")).rejects.toBeInstanceOf(
      TransactionNotFoundError,
    );
    await expect(getTransactionById("not-a-transaction")).rejects.toMatchObject(
      { code: "TRANSACTION_NOT_FOUND" },
    );
  });

  it("rejects when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      getTransactionById("1", controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

// ─── Resilient cursor (keyset) pagination ──────────────────────────────────
//
// Cursor pagination resumes "after the boundary record" in a stable total
// order (sort criteria + id tiebreaker) instead of by a numeric offset, so
// records deleted or reordered between requests cannot duplicate or skip rows.

describe("getTransactionsCursor", () => {
  // Snapshot/restore the shared mock dataset so deletion tests never leak.
  const originalData = [...allTransactions];

  afterEach(() => {
    allTransactions.splice(0, allTransactions.length, ...originalData);
  });

  it("walks the whole list with no duplicate ids across adjacent pages", async () => {
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pageCount = 0;

    do {
      const page = await getTransactionsCursor({ pageSize: 2, cursor });
      expect(page.data.length).toBeGreaterThan(0);
      for (const t of page.data) {
        expect(seen.has(t.id)).toBe(false); // adjacent pages never duplicate
        seen.add(t.id);
      }
      pageCount += 1;
      cursor = page.nextCursor;
      expect(page.hasMore).toBe(cursor !== null);
    } while (cursor !== null);

    expect(pageCount).toBeGreaterThan(1);
    expect(seen.size).toBe(originalData.length);
  });

  it("overlap across pages is impossible: next page never re-sends a returned id", async () => {
    const page1 = await getTransactionsCursor({ pageSize: 2 });
    const page1Ids = page1.data.map((t) => t.id);

    const page2 = await getTransactionsCursor({ pageSize: 2, cursor: page1.nextCursor });
    const page2Ids = page2.data.map((t) => t.id);

    const intersection = page1Ids.filter((id) => page2Ids.includes(id));
    expect(intersection).toEqual([]);
  });

  it("deleted records do not break subsequent pagination", async () => {
    const page1 = await getTransactionsCursor({ pageSize: 2 });
    const sentIds = new Set(page1.data.map((t) => t.id));

    // Simulate a backend deletion of a record that was already returned.
    const toDelete = allTransactions.find((t) => sentIds.has(t.id));
    expect(toDelete).toBeDefined();
    const deleteIndex = allTransactions.indexOf(toDelete!);
    allTransactions.splice(deleteIndex, 1);

    const page2 = await getTransactionsCursor({ pageSize: 2, cursor: page1.nextCursor });
    expect(page2.total).toBe(originalData.length - 1);

    // No duplicate of an already-seen id, and it still completes the walk.
    const allIds = new Set(sentIds);
    for (const t of page2.data) {
      expect(allIds.has(t.id)).toBe(false);
      allIds.add(t.id);
    }
  });

  it("deleting a record before the boundary does not shift the next page", async () => {
    const pageSize = 2;
    const page1 = await getTransactionsCursor({ pageSize });
    const boundary = page1.nextCursor;

    // Record the full expected continuation by walking the *unmodified* data.
    const page2Unmodified = await getTransactionsCursor({ pageSize, cursor: boundary });
    const expectedIds = page2Unmodified.data.map((t) => t.id);

    // Now delete one of the *earlier* (already-returned) records and re-request.
    const toDelete = allTransactions.find((t) => !expectedIds.includes(t.id));
    expect(toDelete).toBeDefined();
    allTransactions.splice(allTransactions.indexOf(toDelete!), 1);

    const page2AfterDeletion = await getTransactionsCursor({ pageSize, cursor: boundary });
    const actualIds = page2AfterDeletion.data.map((t) => t.id);
    expect(actualIds).toEqual(expectedIds);
  });

  it("repeated cursors are deterministic and never loop", async () => {
    const page1 = await getTransactionsCursor({ pageSize: 2 });
    const page1Ids = page1.data.map((t) => t.id);

    const repeatA = await getTransactionsCursor({ pageSize: 2, cursor: page1.nextCursor });
    const repeatB = await getTransactionsCursor({ pageSize: 2, cursor: page1.nextCursor });

    expect(repeatA.data.map((t) => t.id)).toEqual(repeatB.data.map((t) => t.id));
    expect(repeatA.nextCursor).toBe(repeatB.nextCursor);
    expect(repeatA.hasMore).toBe(repeatB.hasMore);
    expect(repeatA.nextCursor).not.toBe(page1.nextCursor); // advanced past page 1
    expect(page1Ids.includes(repeatA.data[0]?.id)).toBe(false);
  });

  it("stops cleanly at the end of the list", async () => {
    // With a page size >= total, one request returns everything and ends the list.
    const first = await getTransactionsCursor({ pageSize: 100 });
    expect(first.hasMore).toBe(false);
    expect(first.nextCursor).toBeNull();
  });

  it("treats an invalid cursor as the first page instead of looping", async () => {
    const result = await getTransactionsCursor({ pageSize: 2, cursor: "!!!not-a-cursor!!!" });
    expect(result.data).toHaveLength(2);
    expect(result.total).toBe(originalData.length);
  });

  it("honours filters and reports the filtered total", async () => {
    const result = await getTransactionsCursor({
      filters: { selectedFilter: "Payment Sent" },
      pageSize: 100,
    });
    expect(result.total).toBeGreaterThan(0);
    result.data.forEach((t) => expect(t.type).toBe("Payment Sent"));
  });
});

// ─── AbortSignal / AbortController support ────────────────────────────────────
//
// getTransactions accepts an optional AbortSignal.  A cancelled request must
// throw a DOMException named "AbortError" so callers (e.g. useTransactions)
// can distinguish intentional cancellations from real errors and avoid
// committing stale state.

describe("AbortSignal support", () => {
  it("rejects with AbortError when signal is already aborted before the call", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(getTransactions({}, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("resolves normally when a non-aborted signal is passed", async () => {
    const controller = new AbortController();
    const result = await getTransactions({ pageSize: 2 }, controller.signal);
    expect(result.data).toHaveLength(2);
  });

  it("resolves normally when no signal is passed", async () => {
    const result = await getTransactions({ pageSize: 2 });
    expect(result.data).toHaveLength(2);
  });
});

// The data layer applies an artificial delay only in development so the demo
// UI exercises its loading states. These tests drive that branch with fake
// timers to keep the suite fast while still covering the dev-only path.
describe("dev-only demo delay", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("NODE_ENV", "development");
  });

  afterEach(() => {
    vi.useRealTimers();
    // Restore the suite-wide default set in the top-level beforeAll.
    vi.stubEnv("NODE_ENV", "test");
  });

  it("delays getTransactions in development", async () => {
    const pending = getTransactions({ pageSize: 2 });
    await vi.advanceTimersByTimeAsync(400);
    const result = await pending;
    expect(result.data).toHaveLength(2);
  });

  it("delays getAccountSummary in development", async () => {
    const pending = getAccountSummary();
    await vi.advanceTimersByTimeAsync(400);
    const summary = await pending;
    expect(summary).toHaveProperty("walletAddress");
  });

  it("delays getPaymentHistory in development", async () => {
    const pending = getPaymentHistory();
    await vi.advanceTimersByTimeAsync(400);
    const items = await pending;
    expect(items.length).toBeGreaterThan(0);
  });

  it("rejects with AbortError when signal is aborted before the dev delay resolves", async () => {
    const controller = new AbortController();

    const pending = getTransactions({ pageSize: 2 }, controller.signal);

    // Abort mid-delay, before the 400 ms timeout fires.
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects with AbortError when signal is already aborted at call time (dev path)", async () => {
    const controller = new AbortController();
    controller.abort();

    const pending = getTransactions({ pageSize: 2 }, controller.signal);
    // No need to advance timers — the pre-abort check fires immediately.
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

const mainnet = { id: "stellar", name: "Stellar" };
const testnet = { id: "testnet", name: "Testnet" };
const horizonAccount: HorizonAccount = {
  id: "GABC",
  accountId: "GABC",
  subentryCount: 1,
  balances: [
    {
      assetCode: "XLM", assetType: "native", assetIssuer: null,
      balance: "72.8563792", limit: null, isAuthorized: null,
      buyingLiabilities: "0", sellingLiabilities: "1.0000000",
    },
    {
      assetCode: "USDC", assetType: "credit_alphanum4", assetIssuer: "GISSUER",
      balance: "3.0000000", limit: null, isAuthorized: true,
      buyingLiabilities: "0", sellingLiabilities: "0",
    },
  ],
  trustlines: [
    {
      assetCode: "USDC", assetType: "credit_alphanum4", assetIssuer: "GISSUER",
      balance: "3.0000000", limit: null, isAuthorized: true,
      buyingLiabilities: "0", sellingLiabilities: "0",
    },
  ],
  nativeBalance: "72.8563792",
  nativeSellingLiabilities: "1.0000000",
  spendableBalance: "70.8563792",
};

describe("getAccountSummary", () => {
  beforeEach(() => {
    vi.mocked(getAccount).mockReset();
    vi.mocked(getMonthlyOutgoingSummary).mockReset();
    vi.mocked(getMonthlyOutgoingSummary).mockResolvedValue({
      amount: 0,
      count: 0,
      truncated: false,
    });
  });

  it("fills paidThisMonth and paidThisMonthCount from Horizon outgoing payments", async () => {
    vi.mocked(getAccount).mockResolvedValueOnce(horizonAccount);
    vi.mocked(getMonthlyOutgoingSummary).mockResolvedValueOnce({
      amount: 32.75,
      count: 3,
      truncated: false,
    });

    const summary = await getAccountSummary({
      address: "GABC",
      network: testnet,
    });

    expect(summary.paidThisMonth).toBe("$ 32.75");
    expect(summary.paidThisMonthCount).toBe(3);
  });

  it("keeps balances when the supplementary history request fails", async () => {
    vi.mocked(getAccount).mockResolvedValueOnce(horizonAccount);
    vi.mocked(getMonthlyOutgoingSummary).mockRejectedValueOnce(
      new Error("history down"),
    );

    const summary = await getAccountSummary({
      address: "GABC",
      network: testnet,
    });
    expect(summary.source).toBe("horizon");
    expect(summary.paidThisMonth).toBe("$ 0");
    expect(summary.paidThisMonthCount).toBe(0);
  });

  it("returns summary with required fields", async () => {
    const summary = await getAccountSummary();
    expect(summary).toHaveProperty("balance");
    expect(summary).toHaveProperty("balanceRaw");
    expect(summary).toHaveProperty("paidThisMonth");
    expect(summary).toHaveProperty("toBePaid");
    expect(summary).toHaveProperty("walletAddress");
    expect(typeof summary.balanceRaw).toBe("number");
    expect(summary.source).toBe("mock");
    expect(getAccount).not.toHaveBeenCalled();
  });

  it("maps real Horizon balances and trustlines for a connected wallet", async () => {
    vi.mocked(getAccount).mockResolvedValueOnce(horizonAccount);

    const summary = await getAccountSummary({
      address: "GABC",
      network: testnet,
    });

    expect(getAccount).toHaveBeenCalledWith("GABC", testnet, undefined);
    expect(summary).toMatchObject({
      source: "horizon",
      network: "testnet",
      walletAddress: "GABC",
      balance: "70.8563792 XLM",
      spendableBalance: "70.8563792",
      nativeBalance: "72.8563792",
      isUnfunded: false,
    });
    expect(summary.balances).toHaveLength(2);
    expect(summary.trustlines).toEqual(horizonAccount.trustlines);
  });

  it("turns a Horizon 404 into an unfunded state", async () => {
    vi.mocked(getAccount).mockRejectedValueOnce(
      new HorizonAccountNotFoundError("GABC"),
    );

    const summary = await getAccountSummary({
      address: "GABC",
      network: mainnet,
    });

    expect(summary).toMatchObject({
      source: "horizon",
      network: "stellar",
      walletAddress: "GABC",
      isUnfunded: true,
      balance: "0 XLM",
      balances: [],
      trustlines: [],
    });
  });

  it("propagates network failures to the hook's error state", async () => {
    vi.mocked(getAccount).mockRejectedValueOnce(
      new Error("Horizon request timed out."),
    );

    await expect(
      getAccountSummary({ address: "GABC", network: testnet }),
    ).rejects.toThrow("Horizon request timed out.");
  });

  it("rejects unsupported networks instead of silently serving mock data", async () => {
    await expect(
      getAccountSummary({
        address: "GABC",
        network: { id: "unknown", name: "Unknown" },
      }),
    ).rejects.toThrow("unavailable on network");
    expect(getAccount).not.toHaveBeenCalled();
  });

  it("uses the labelled mock only when explicitly enabled", async () => {
    vi.stubEnv("NEXT_PUBLIC_ACCOUNT_SUMMARY_MOCK", "true");
    try {
      const summary = await getAccountSummary({
        address: "GABC",
        network: testnet,
      });
      expect(summary.source).toBe("mock");
      expect(summary.walletAddress).toBe("GABC");
      expect(getAccount).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.stubEnv("NODE_ENV", "test");
    }
  });

  it("forwards a backend response failure to the data-layer entry point", async () => {
    // A backend swap that returns a malformed payload should surface a typed
    // ApiResponseValidationError at the same boundary the functions consume. This
    // test proves that contract without depending on a live network round trip.
    try {
      await parseAccountSummary({ balanceRaw: "12.5" });
      throw new Error("expected parseAccountSummary to reject");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiResponseValidationError);
    }
  });
});

describe("Horizon transaction history", () => {
  const ACCOUNT = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
  const allRecords = [
    ...page1._embedded.records,
    ...page2._embedded.records,
  ];

  function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  function installFetch() {
    const mock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.includes("/transactions/")) {
        const hash = url.pathname.split("/").pop()!;
        if (hash === "f".repeat(64)) return json({}, 404);
        return json({
          id: hash,
          hash,
          successful: true,
          created_at: "2026-12-15T12:00:00Z",
          source_account: ACCOUNT,
          fee_charged: "100",
          memo_type: "text",
          memo: "Invoice 1407",
        });
      }
      const cursor = url.searchParams.get("cursor");
      const limit = Number(url.searchParams.get("limit") ?? "20");
      const start = cursor
        ? allRecords.findIndex((record) => record.paging_token === cursor) + 1
        : 0;
      const records = start >= 0 ? allRecords.slice(start, start + limit) : [];
      return json({ _links: {}, _embedded: { records } });
    });
    vi.stubGlobal("fetch", mock);
    return mock;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.stubEnv("NODE_ENV", "test");
  });

  it("pages through fixture pages with no duplicates or gaps and a null total", async () => {
    installFetch();
    const seen: string[] = [];
    let cursor: string | null = null;
    const pages: Array<{ nextCursor: string | null; hasMore: boolean; total: number | null }> = [];

    do {
      const page = await getTransactionsCursor({
        address: ACCOUNT,
        network: testnet,
        pageSize: 4,
        cursor,
      });
      pages.push({
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        total: page.total,
      });
      seen.push(...page.data.map((tx) => tx.id));
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(seen).toEqual(["1001", "1002", "1003", "1004", "1005", "1006"]);
    expect(new Set(seen).size).toBe(seen.length);
    expect(pages).toEqual([
      { nextCursor: "1004", hasMore: true, total: null },
      { nextCursor: null, hasMore: false, total: null },
    ]);
  });

  it("filters the fetched Horizon window client-side", async () => {
    installFetch();
    const page = await getTransactionsCursor({
      address: ACCOUNT,
      network: testnet,
      pageSize: 2,
      filters: { searchQuery: "USDC" },
    });

    expect(page.total).toBeNull();
    expect(page.data.length).toBeGreaterThan(0);
    page.data.forEach((tx) => expect(tx.token).toBe("USDC"));
  });

  it("stops walking once records are older than fromDate", async () => {
    const fetchMock = installFetch();
    const page = await getTransactionsCursor({
      address: ACCOUNT,
      network: testnet,
      pageSize: 10,
      filters: { fromDate: "2026-12-10" },
    });

    expect(page.data.map((tx) => tx.id)).toEqual(["1001", "1002", "1003"]);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serves offset list pages from a bounded Horizon window", async () => {
    installFetch();
    const result = await getTransactions({
      address: ACCOUNT,
      network: testnet,
      page: 1,
      pageSize: 2,
      filters: {
        fromDate: "2026-12-01",
        toDate: "2026-12-31",
        selectedFilter: "All Transactions",
      },
    });

    expect(result.data).toHaveLength(2);
    expect(result.data[0].id).toBe("1001");
    expect(result.total).toBeNull();
  });

  it("resolves a transaction hash from Horizon and maps 404 to TransactionNotFoundError", async () => {
    installFetch();
    const hash = "a".repeat(64);
    const transaction = await getTransactionById(hash, undefined, testnet);
    expect(transaction).toMatchObject({
      id: hash,
      type: "Transaction",
      hash,
      memo: "Invoice 1407",
      fee: "0.00001 XLM",
      status: "Completed",
    });

    await expect(
      getTransactionById("f".repeat(64), undefined, testnet),
    ).rejects.toBeInstanceOf(TransactionNotFoundError);
  });

  it("falls back to mock data when NEXT_PUBLIC_TRANSACTIONS_MOCK=true", async () => {
    vi.stubEnv("NEXT_PUBLIC_TRANSACTIONS_MOCK", "true");
    const fetchMock = installFetch();
    try {
      const page = await getTransactionsCursor({
        address: ACCOUNT,
        network: testnet,
        pageSize: 100,
      });
      expect(page.total).toBe(allTransactions.length);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.stubEnv("NODE_ENV", "test");
    }
  });
});

describe("getPaymentHistory", () => {
  it("returns array of payment history items", async () => {
    const items = await getPaymentHistory();
    expect(Array.isArray(items)).toBe(true);
    expect(items.length).toBeGreaterThan(0);
    items.forEach((item) => {
      expect(item).toHaveProperty("id");
      expect(item).toHaveProperty("paymentDescription");
      expect(item).toHaveProperty("paymentId");
      expect(item).toHaveProperty("history");
    });
  });
});
