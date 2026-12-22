import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildOpenItems,
  checkAccountPayments,
  fetchAccountPayments,
  getReconciliationCursorKey,
  loadReconciliationCursor,
  matchPayments,
  parseHorizonPayment,
  saveReconciliationCursor,
  type IncomingPayment,
  type OpenItem,
} from "./reconciliation";
import { createInvoice, loadInvoices } from "./invoices-store";
import type { InvoiceDraft } from "@/types/invoice";

const DEST =
  "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const OTHER =
  "GD5JF5GQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ";
const ISSUER =
  "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";

function item(overrides: Partial<OpenItem> = {}): OpenItem {
  return {
    id: "inv-1",
    kind: "invoice",
    destination: DEST,
    asset: { code: "XLM" },
    amount: "10",
    memo: "INV-0001",
    memoType: "text",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function payment(overrides: Partial<IncomingPayment> = {}): IncomingPayment {
  return {
    id: "pay-1",
    to: DEST,
    asset: { code: "XLM" },
    amount: "10",
    memo: "INV-0001",
    memoType: "text",
    transactionHash: "tx-1",
    createdAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

describe("matchPayments", () => {
  it("marks an exact payment as paid with the paying transaction", () => {
    const matches = matchPayments([item()], [payment()]);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      itemId: "inv-1",
      kind: "invoice",
      status: "paid",
      txHash: "tx-1",
      receivedAmount: "10",
      paidAt: "2026-01-02T00:00:00.000Z",
    });
  });

  it("marks an overpaid invoice as paid", () => {
    const matches = matchPayments([item({ amount: "10" })], [
      payment({ amount: "12.5" }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0].status).toBe("paid");
    expect(matches[0].receivedAmount).toBe("12.5");
  });

  it("marks an underpaid invoice as partially paid", () => {
    const matches = matchPayments([item({ amount: "10" })], [
      payment({ amount: "4.25" }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0].status).toBe("partially-paid");
    expect(matches[0].receivedAmount).toBe("4.25");
  });

  it("compares amounts at Stellar 7-decimal precision", () => {
    expect(
      matchPayments([item({ amount: "10" })], [payment({ amount: "9.9999999" })])[0]
        .status,
    ).toBe("partially-paid");
    expect(
      matchPayments([item({ amount: "10" })], [payment({ amount: "10.0000000" })])[0]
        .status,
    ).toBe("paid");
  });

  it("does not match the same amount with a different memo", () => {
    expect(
      matchPayments([item({ memo: "INV-0001" })], [payment({ memo: "INV-0002" })]),
    ).toEqual([]);
  });

  it("does not match a different destination", () => {
    expect(
      matchPayments([item()], [payment({ to: OTHER })]),
    ).toEqual([]);
  });

  it("requires both asset code and issuer to match", () => {
    const usdc = { code: "USDC", issuer: ISSUER };
    expect(
      matchPayments([item({ asset: usdc })], [
        payment({ asset: { code: "USDC", issuer: OTHER } }),
      ]),
    ).toEqual([]);
    expect(
      matchPayments([item({ asset: usdc })], [payment({ asset: usdc })]),
    ).toHaveLength(1);
    expect(
      matchPayments([item({ asset: usdc })], [payment({ asset: { code: "USDC" } })]),
    ).toEqual([]);
  });

  it("normalizes case and whitespace in text memos", () => {
    const matches = matchPayments([item({ memo: "INV-0001" })], [
      payment({ memo: "  inv-0001  ", memoType: "text" }),
    ]);
    expect(matches).toHaveLength(1);
  });

  it("matches id memos and rejects mismatched memo types", () => {
    const idItem = item({ memo: "12345", memoType: "id" });
    expect(
      matchPayments([idItem], [payment({ memo: " 12345 ", memoType: "id" })]),
    ).toHaveLength(1);
    expect(
      matchPayments([idItem], [payment({ memo: "12345", memoType: "text" })]),
    ).toEqual([]);
    expect(
      matchPayments([item({ memo: "INV-0001", memoType: "text" })], [
        payment({ memo: "INV-0001", memoType: "hash" }),
      ]),
    ).toEqual([]);
  });

  it("treats a missing memo type as text and never matches a payment without a memo", () => {
    expect(
      matchPayments([item({ memo: "INV-0001" })], [
        payment({ memo: "INV-0001", memoType: undefined }),
      ]),
    ).toHaveLength(1);
    expect(
      matchPayments([item({ memo: "INV-0001" })], [
        payment({ memo: undefined, memoType: undefined }),
      ]),
    ).toEqual([]);
  });

  it("matches only once for duplicate memos and picks the earliest item", () => {
    const older = item({
      id: "older",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const newer = item({
      id: "newer",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const matches = matchPayments([newer, older], [payment()]);
    expect(matches).toHaveLength(1);
    expect(matches[0].itemId).toBe("older");
  });

  it("prefers an exact amount match among duplicate memos", () => {
    const ten = item({ id: "ten", amount: "10" });
    const twenty = item({ id: "twenty", amount: "20" });
    const matches = matchPayments([ten, twenty], [payment({ amount: "20" })]);
    expect(matches).toHaveLength(1);
    expect(matches[0].itemId).toBe("twenty");
    expect(matches[0].status).toBe("paid");
  });

  it("matches each duplicate memo item with a separate payment", () => {
    const first = item({ id: "a" });
    const second = item({ id: "b" });
    const matches = matchPayments(
      [first, second],
      [payment({ id: "p1", transactionHash: "tx-a" }), payment({ id: "p2", transactionHash: "tx-b" })],
    );
    expect(matches.map((match) => match.itemId)).toEqual(["a", "b"]);
  });

  it("ignores duplicate payment records", () => {
    const matches = matchPayments(
      [item({ id: "a" }), item({ id: "b" })],
      [payment({ id: "same" }), payment({ id: "same" })],
    );
    expect(matches).toHaveLength(1);
  });

  it("matches requests without an amount to any positive payment", () => {
    const request = item({
      id: "req-1",
      kind: "request",
      amount: undefined,
      memo: "thanks",
    });
    const matches = matchPayments([request], [
      payment({ amount: "0.5", memo: "THANKS" }),
    ]);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      itemId: "req-1",
      kind: "request",
      status: "paid",
    });
  });

  it("matches items without a memo only to payments without a memo", () => {
    const request = item({ id: "req-1", kind: "request", memo: undefined });
    expect(
      matchPayments([request], [payment({ memo: undefined, memoType: undefined })]),
    ).toHaveLength(1);
    expect(
      matchPayments([request], [payment({ memo: "extra" })]),
    ).toEqual([]);
  });
});

describe("parseHorizonPayment and fetchAccountPayments", () => {
  const baseRecord = {
    id: "123-1",
    type: "payment",
    from: OTHER,
    to: DEST,
    asset_type: "native",
    amount: "10.0000000",
    transaction_hash: "abc123",
    paging_token: "token-1",
    created_at: "2026-01-02T00:00:00.000Z",
    transaction: {
      hash: "abc123",
      memo: "INV-0001",
      memo_type: "text",
      created_at: "2026-01-02T00:00:00Z",
    },
  };

  it("parses an incoming payment with its transaction memo", () => {
    expect(parseHorizonPayment(baseRecord, DEST)).toEqual({
      id: "123-1",
      from: OTHER,
      to: DEST,
      asset: { code: "XLM" },
      amount: "10.0000000",
      memo: "INV-0001",
      memoType: "text",
      transactionHash: "abc123",
      createdAt: "2026-01-02T00:00:00Z",
    });
  });

  it("ignores outgoing payments and non-payment operations", () => {
    expect(parseHorizonPayment({ ...baseRecord, to: OTHER }, DEST)).toBeNull();
    expect(
      parseHorizonPayment({ ...baseRecord, type: "create_account" }, DEST),
    ).toBeNull();
  });

  it("requests Horizon payments with join=transactions and the stored cursor", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({ _embedded: { records: [baseRecord] } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const result = await fetchAccountPayments({
      address: DEST,
      network: { id: "testnet", name: "Testnet" },
      cursor: "token-0",
      fetchImpl,
    });

    const fetchMock = fetchImpl as unknown as {
      mock: { calls: unknown[][] };
    };
    const calledUrl = String(fetchMock.mock.calls[0][0]);
    expect(calledUrl).toContain("/accounts/" + DEST + "/payments");
    expect(calledUrl).toContain("join=transactions");
    expect(calledUrl).toContain("cursor=token-0");
    expect(calledUrl).toContain("order=asc");
    expect(result.payments).toHaveLength(1);
    expect(result.cursor).toBe("token-1");
  });

  it("returns no payments for an unfunded account (404)", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    const result = await fetchAccountPayments({
      address: DEST,
      network: { id: "testnet", name: "Testnet" },
      fetchImpl,
    });
    expect(result).toEqual({ payments: [], cursor: undefined });
  });
});

describe("reconciliation cursor storage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("stores the cursor per account scope", () => {
    const scopeA = "testnet:" + DEST;
    const scopeB = "stellar:" + DEST;
    expect(getReconciliationCursorKey(scopeA)).not.toBe(
      getReconciliationCursorKey(scopeB),
    );
    saveReconciliationCursor(scopeA, "token-a");
    saveReconciliationCursor(scopeB, "token-b");
    expect(loadReconciliationCursor(scopeA)).toBe("token-a");
    expect(loadReconciliationCursor(scopeB)).toBe("token-b");
    expect(loadReconciliationCursor(null)).toBeUndefined();
  });
});

describe("buildOpenItems and checkAccountPayments", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  function draft(overrides: Partial<InvoiceDraft> = {}): InvoiceDraft {
    return {
      customerName: "Ada Lovelace",
      customerEmail: "ada@example.com",
      currency: "USD",
      issueDate: "2026-01-01",
      dueDate: "2026-01-31",
      status: "sent",
      taxRate: "0",
      notes: "",
      payTo: DEST,
      asset: { code: "XLM" },
      lineItems: [
        { id: "line-1", description: "Work", quantity: 2, unitPrice: "10.00" },
      ],
      ...overrides,
    };
  }

  it("builds invoice items from open sent invoices and skips drafts and paid ones", () => {
    const open = {
      id: "inv-1",
      status: "sent",
      payTo: DEST,
      referenceMemo: "INV-0001",
      asset: { code: "XLM" },
      lineItems: [{ quantity: 2, unitPrice: "10.00" }],
      taxRate: "0",
      createdAt: "2026-01-01T00:00:00.000Z",
    } as Parameters<typeof buildOpenItems>[0][number];
    expect(buildOpenItems([open], [])).toEqual([
      {
        id: "inv-1",
        kind: "invoice",
        destination: DEST,
        asset: { code: "XLM" },
        amount: "20.00",
        memo: "INV-0001",
        memoType: "text",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    expect(buildOpenItems([{ ...open, status: "draft" }], [])).toEqual([]);
    expect(buildOpenItems([{ ...open, status: "paid" }], [])).toEqual([]);
    expect(buildOpenItems([{ ...open, txHash: "tx" }], [])).toEqual([]);
  });

  it("skips expired requests and includes asset and amount", () => {
    const now = new Date("2026-01-02T00:00:00.000Z");
    const items = buildOpenItems(
      [],
      [
        {
          id: "req-open",
          destination: DEST,
          amount: "5",
          assetCode: "USDC",
          assetIssuer: ISSUER,
          memo: "abc",
          status: "Pending",
          expiresAt: "2026-01-03T00:00:00.000Z",
        },
        {
          id: "req-expired",
          destination: DEST,
          status: "Pending",
          expiresAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      now,
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: "req-open",
      kind: "request",
      asset: { code: "USDC", issuer: ISSUER },
      amount: "5",
    });
  });

  it("updates an invoice with a matched payment and advances the cursor", async () => {
    const account = "testnet:" + DEST;
    const invoice = createInvoice(account, draft());
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          _embedded: {
            records: [
              {
                id: "pay-1",
                type: "payment",
                from: OTHER,
                to: DEST,
                asset_type: "native",
                amount: "20.0000000",
                transaction_hash: "tx-match",
                paging_token: "token-9",
                transaction: {
                  hash: "tx-match",
                  memo: invoice.referenceMemo,
                  memo_type: "text",
                  created_at: "2026-01-05T00:00:00.000Z",
                },
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    const matches = await checkAccountPayments({
      account,
      address: DEST,
      network: { id: "testnet", name: "Testnet" },
      invoices: loadInvoices(account),
      fetchImpl,
    });

    expect(matches).toHaveLength(1);
    const [updated] = loadInvoices(account);
    expect(updated.status).toBe("paid");
    expect(updated.txHash).toBe("tx-match");
    expect(updated.paidAt).toBe("2026-01-05T00:00:00.000Z");
    expect(updated.receivedAmount).toBe("20.0000000");
    expect(loadReconciliationCursor(account)).toBe("token-9");
  });
});
