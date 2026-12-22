import { afterEach, describe, expect, it, vi } from "vitest";

import page1 from "./__fixtures__/horizon-payments-page-1.json";
import page2 from "./__fixtures__/horizon-payments-page-2.json";
import {
  ApiResponseValidationError,
  parseTransaction,
} from "@/lib/api/response-validation";
import {
  fetchHorizonPaymentsPage,
  fetchHorizonTransaction,
  formatPaidThisMonth,
  getMonthBounds,
  getMonthlyOutgoingSummary,
  HorizonNotFoundError,
  mapHorizonPaymentToTransaction,
  mapHorizonTransactionToTransaction,
} from "./history";

const ACCOUNT = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const TESTNET = { id: "testnet", name: "Testnet" };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Minimal fake Horizon that serves the two recorded fixture pages by cursor. */
function installFixtureFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/transactions/")) {
      const hash = url.pathname.split("/").pop()!;
      if (hash === "f".repeat(64)) return jsonResponse({}, 404);
      return jsonResponse({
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
    const source =
      cursor === "1004" ? page2 : cursor ? null : page1;
    const records = source ? source._embedded.records.slice(0, limit) : [];
    return jsonResponse({
      _links: {},
      _embedded: { records },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Horizon payment mapping", () => {
  it("maps payment, path payments, create_account and account_merge records", () => {
    const records = [
      ...page1._embedded.records,
      ...page2._embedded.records,
    ];
    const mapped = records.map((record) =>
      mapHorizonPaymentToTransaction(record, ACCOUNT),
    );

    expect(mapped[0]).toMatchObject({
      id: "1001",
      type: "Payment Sent",
      amount: -25,
      token: "XLM",
      status: "Completed",
      statusColor: "success",
      memo: "Invoice 1407",
      fee: "0.00001 XLM",
      hash: "1".repeat(64),
      counterparty:
        "GCEJ5BQNAVFGILHPGXXSH4TT727YU4DNPCKWJEOT4YI2L3QVXVR2TVBD",
      date: "2026-12-15",
      time: "12:00PM",
    });

    expect(mapped[1]).toMatchObject({
      id: "1002",
      type: "Payment Received",
      amount: 10,
      token: "USDC",
      memo: "internal",
      fee: "0.00002 XLM",
    });

    expect(mapped[2]).toMatchObject({
      id: "1003",
      type: "Payment Sent",
      amount: -5,
      token: "XLM",
      counterparty: "GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR",
    });
    expect(mapped[2]).not.toHaveProperty("memo");

    expect(mapped[3]).toMatchObject({
      id: "1004",
      type: "Payment Sent",
      amount: -2.75,
      token: "USDC",
    });

    expect(mapped[4]).toMatchObject({
      id: "1005",
      type: "Payment Received",
      amount: 2.5,
      token: "XLM",
    });

    expect(mapped[5]).toMatchObject({
      id: "1006",
      type: "Payment Received",
      amount: 0,
      token: "XLM",
      counterparty: "GAFK7XFZHMLSNV7OJTBO7BAIZA66X6QIBV5RMZZYXK4Q7ZSO52J5C3WQ",
    });

    // Every mapped record passes the app's Transaction runtime contract.
    mapped.forEach((transaction) => expect(parseTransaction(transaction)).toBeTruthy());
  });

  it("marks failed joined transactions as Failed", () => {
    const failed = {
      ...page1._embedded.records[0],
      transaction_successful: false,
      transaction: {
        ...page1._embedded.records[0].transaction,
        successful: false,
      },
    };
    expect(mapHorizonPaymentToTransaction(failed, ACCOUNT)).toMatchObject({
      status: "Failed",
      statusColor: "destructive",
    });
  });

  it("maps a Horizon transaction lookup and formats fees/memo", () => {
    const mapped = mapHorizonTransactionToTransaction({
      id: "abc",
      hash: "a".repeat(64),
      successful: true,
      created_at: "2026-12-15T09:05:00Z",
      source_account: ACCOUNT,
      fee_charged: "10000000",
      memo_type: "text",
      memo: "rent",
    });
    expect(mapped).toMatchObject({
      id: "abc",
      type: "Transaction",
      txId: `#${"a".repeat(8).toUpperCase()}`,
      address: ACCOUNT,
      token: "XLM",
      amount: 0,
      status: "Completed",
      memo: "rent",
      fee: "1 XLM",
      hash: "a".repeat(64),
      date: "2026-12-15",
      time: "09:05AM",
    });
  });
});

describe("Horizon history fetching", () => {
  it("requests descending joined payments with cursor and limit", async () => {
    const fetchMock = installFixtureFetch();
    const page = await fetchHorizonPaymentsPage({
      address: ACCOUNT,
      network: TESTNET,
      cursor: "1004",
      limit: 2,
    });

    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.origin).toBe("https://horizon-testnet.stellar.org");
    expect(url.pathname).toBe(`/accounts/${ACCOUNT}/payments`);
    expect(url.searchParams.get("order")).toBe("desc");
    expect(url.searchParams.get("join")).toBe("transactions");
    expect(url.searchParams.get("cursor")).toBe("1004");
    expect(url.searchParams.get("limit")).toBe("2");
    expect(page.records).toHaveLength(2);
    expect(page.records[0].id).toBe("1005");
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBe("1006");

    const lastPage = await fetchHorizonPaymentsPage({
      address: ACCOUNT,
      network: TESTNET,
      cursor: "1006",
    });
    expect(lastPage.records).toEqual([]);
    expect(lastPage.hasMore).toBe(false);
    expect(lastPage.nextCursor).toBeNull();
  });

  it("validates malformed Horizon pages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          _embedded: {
            records: [{ id: "x", paging_token: "1", type: "payment" }],
          },
        }),
      ),
    );
    await expect(
      fetchHorizonPaymentsPage({
        address: ACCOUNT,
        network: TESTNET,
      }),
    ).rejects.toBeInstanceOf(ApiResponseValidationError);
  });

  it("fetches a transaction by hash and surfaces 404s", async () => {
    installFixtureFetch();
    const raw = await fetchHorizonTransaction("a".repeat(64), TESTNET);
    expect(raw.hash).toBe("a".repeat(64));
    expect(raw.memo).toBe("Invoice 1407");

    await expect(
      fetchHorizonTransaction("f".repeat(64), TESTNET),
    ).rejects.toBeInstanceOf(HorizonNotFoundError);
  });
});

describe("monthly outgoing summary", () => {
  it("computes the UTC calendar month bounds", () => {
    const bounds = getMonthBounds(new Date("2026-12-31T23:59:59Z"));
    expect(bounds.start).toBe(Date.UTC(2026, 11, 1));
    expect(bounds.end).toBe(Date.UTC(2027, 0, 1));
  });

  it("sums only outgoing payments in the current month and stops at the month boundary", async () => {
    installFixtureFetch();
    const summary = await getMonthlyOutgoingSummary({
      address: ACCOUNT,
      network: TESTNET,
      now: new Date("2026-12-15T12:00:00Z"),
    });

    // 1001 (25 XLM) + 1003 (5 XLM) + 1004 (2.75 USDC), both incoming excluded.
    expect(summary).toMatchObject({ amount: 32.75, count: 3, truncated: false });
    expect(formatPaidThisMonth(summary.amount)).toBe("$ 32.75");
    expect(formatPaidThisMonth(0)).toBe("$ 0");
  });

  it("handles a boundary timestamp exactly at month start and late previous-month records", async () => {
    const basePayment = page1._embedded.records[0];
    const makeRecord = (id: string, created_at: string, amount: string) => ({
      ...basePayment,
      id,
      paging_token: id,
      created_at,
      amount,
    });
    const records = [
      makeRecord("2001", "2026-12-01T00:00:00Z", "4.0000000"),
      makeRecord("2002", "2026-11-30T23:59:59Z", "9.0000000"),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ _links: {}, _embedded: { records } }),
      ),
    );

    const summary = await getMonthlyOutgoingSummary({
      address: ACCOUNT,
      network: TESTNET,
      now: new Date("2026-12-10T00:00:00Z"),
    });
    expect(summary).toMatchObject({ amount: 4, count: 1 });
    // The Nov 30 record is older than fromDate (month start) and must not count.
  });
});
