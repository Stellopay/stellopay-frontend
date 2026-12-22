import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InvoiceDraft } from "@/types/invoice";
/**
 * Tests for lib/invoices-store.ts
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  createInvoice,
  deleteInvoice,
  getInvoicesStorageKey,
  getNextInvoiceNumber,
  INVOICES_STORAGE_VERSION,
  loadInvoices,
  recordInvoicePayment,
  saveInvoices,
  setInvoiceStatus,
  updateDraftInvoice,
  InvoiceStoreError,
  type InvoiceStoreErrorCode,
  invoicesKey,
  invoiceSchema,
  type Invoice,
} from "./invoices-store";
import { safeStorage } from "@/utils/safeStorage";

const ACCOUNT = "stellar:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER_ACCOUNT =
  "testnet:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const SCOPE = "GABC1234TEST";

function draft(overrides: Partial<InvoiceDraft> = {}): InvoiceDraft {
function makeInvoice(id: string): Invoice {
  return {
    customerName: "Ada Lovelace",
    customerEmail: "ada@example.com",
    id,
    recipientId: "r1",
    amount: 100,
    currency: "USD",
    issueDate: "2026-01-01",
    dueDate: "2026-01-31",
    dueDate: "2024-02-01",
    status: "draft",
    taxRate: "7.5",
    notes: "Thank you.",
    lineItems: [
      {
        id: "line-1",
        description: "Consulting",
        quantity: 2,
        unitPrice: "19.99",
      },
    ],
    ...overrides,
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
}

function expectStoreError(
  code: InvoiceStoreErrorCode,
  fn: () => unknown,
): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(InvoiceStoreError);
    expect((error as InvoiceStoreError).code).toBe(code);
    return;
beforeEach(() => {
  if (typeof localStorage !== "undefined") {
    localStorage.clear();
  }
  throw new Error(`Expected InvoiceStoreError with code ${code}`);
}
});

describe("invoice storage keys and envelope", () => {
  beforeEach(() => {
    window.localStorage.clear();
describe("invoicesKey", () => {
  it("produces the correct storage key", () => {
    expect(invoicesKey("myScope")).toBe("stellopay.invoices.myScope");
  });
});

describe("loadInvoices", () => {
  it("returns an empty array when nothing is stored", () => {
    expect(loadInvoices(SCOPE)).toEqual([]);
  });

  it("scopes keys by account and keeps a default scope", () => {
    expect(getInvoicesStorageKey(ACCOUNT)).toBe(
      `stellopay.invoices.${ACCOUNT}`,
    );
    expect(getInvoicesStorageKey(OTHER_ACCOUNT)).not.toBe(
      getInvoicesStorageKey(ACCOUNT),
    );
    expect(getInvoicesStorageKey(null)).toBe("stellopay.invoices.default");
  it("returns stored invoices after a save", () => {
    saveInvoices(SCOPE, [makeInvoice("i1"), makeInvoice("i2")]);
    const loaded = loadInvoices(SCOPE);
    expect(loaded).toHaveLength(2);
    expect(loaded.map((i) => i.id).sort()).toEqual(["i1", "i2"]);
  });

  it("writes a versioned envelope that can be read back", () => {
    const invoice = createInvoice(ACCOUNT, draft());

    const raw = window.localStorage.getItem(getInvoicesStorageKey(ACCOUNT));
    expect(raw).not.toBeNull();
    expect(JSON.parse(raw!)).toEqual({
      version: INVOICES_STORAGE_VERSION,
      invoices: [invoice],
    });
    expect(loadInvoices(ACCOUNT)).toEqual([invoice]);
  it("isolates data between scopes", () => {
    saveInvoices("scope-a", [makeInvoice("a1")]);
    saveInvoices("scope-b", [makeInvoice("b1")]);
    expect(loadInvoices("scope-a").map((i) => i.id)).toEqual(["a1"]);
    expect(loadInvoices("scope-b").map((i) => i.id)).toEqual(["b1"]);
  });

  it("keeps accounts isolated", () => {
    const invoice = createInvoice(ACCOUNT, draft());
    expect(loadInvoices(OTHER_ACCOUNT)).toEqual([]);
    expect(loadInvoices(ACCOUNT)).toEqual([invoice]);
  });

  it("ignores corrupt, unversioned and invalid payloads", () => {
    const key = getInvoicesStorageKey(ACCOUNT);
    window.localStorage.setItem(key, "not json");
    expect(loadInvoices(ACCOUNT)).toEqual([]);

    window.localStorage.setItem(
      key,
      JSON.stringify({ version: 99, invoices: [] }),
    );
    expect(loadInvoices(ACCOUNT)).toEqual([]);

    window.localStorage.setItem(
  it("drops records that fail schema validation", () => {
    const key = invoicesKey(SCOPE);
    // Write a versioned envelope with one valid record and one that is missing
    // required fields (no recipientId, amount, etc.)
    localStorage.setItem(
      key,
      JSON.stringify({
        version: INVOICES_STORAGE_VERSION,
        invoices: [{ id: 1 }],
        version: 1,
        items: [
          makeInvoice("valid"),
          { id: "bad", notAField: true }, // clearly invalid
        ],
      }),
    );
    expect(loadInvoices(ACCOUNT)).toEqual([]);
  });

  it("migrates v1 invoices without data loss and upgrades the envelope", () => {
    const id = "legacy-invoice-1";
    const legacy = {
      id,
      number: "INV-0007",
      customerName: "Legacy Customer",
      customerEmail: "legacy@example.com",
      currency: "USD",
      issueDate: "2025-01-01",
      dueDate: "2025-01-31",
      status: "sent",
      taxRate: "5",
      notes: "Old notes",
      lineItems: [
        {
          id: "line-1",
          description: "Old work",
          quantity: 3,
          unitPrice: "12.50",
        },
      ],
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
    };
    window.localStorage.setItem(
      getInvoicesStorageKey(ACCOUNT),
      JSON.stringify({ version: 1, invoices: [legacy] }),
    );

    const loaded = loadInvoices(ACCOUNT);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toEqual({ ...legacy, referenceMemo: "INV-0007" });

    const stored = JSON.parse(
      window.localStorage.getItem(getInvoicesStorageKey(ACCOUNT))!,
    );
    expect(stored.version).toBe(INVOICES_STORAGE_VERSION);
    expect(stored.invoices[0]).toMatchObject({
      ...legacy,
      referenceMemo: "INV-0007",
    });
  });

  it("generates a reference memo from the invoice number", () => {
    const invoice = createInvoice(ACCOUNT, draft());
    expect(invoice.referenceMemo).toBe("INV-0001");
    expect(invoice.number).toBe("INV-0001");
  });

  it("persists payTo and asset fields when provided", () => {
    const payTo = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
    const invoice = createInvoice(
      ACCOUNT,
      draft({ payTo, asset: { code: "USDC", issuer: payTo } }),
    );
    expect(loadInvoices(ACCOUNT)[0]).toMatchObject({
      payTo,
      asset: { code: "USDC", issuer: payTo },
    });
    expect(invoice.referenceMemo).toBeTruthy();
  });

  it("reports a refused write", () => {
    const spy = vi.spyOn(safeStorage, "setItem").mockReturnValue(false);
    expect(saveInvoices(ACCOUNT, [])).toBe(false);
    expectStoreError("STORAGE_WRITE_FAILED", () =>
      createInvoice(ACCOUNT, draft()),
    );
    spy.mockRestore();
    const loaded = loadInvoices(SCOPE);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe("valid");
  });

  it("falls back gracefully when stored value is a raw array (v0)", () => {
    // No version envelope – simulate an old format
    localStorage.setItem(invoicesKey(SCOPE), JSON.stringify([makeInvoice("legacy")]));
    const loaded = loadInvoices(SCOPE);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe("legacy");
  });

  it("returns empty array when stored value is malformed JSON", () => {
    localStorage.setItem(invoicesKey(SCOPE), "not json");
    expect(loadInvoices(SCOPE)).toEqual([]);
  });
});

describe("invoice numbering", () => {
  beforeEach(() => {
    window.localStorage.clear();
describe("saveInvoices", () => {
  it("persists invoices and they can be loaded back", () => {
    const ok = saveInvoices(SCOPE, [makeInvoice("i1")]);
    expect(ok).toBe(true);
    expect(loadInvoices(SCOPE)).toHaveLength(1);
  });

  it("starts at INV-0001 and increments sequentially", () => {
    expect(getNextInvoiceNumber([])).toBe("INV-0001");

    const first = createInvoice(ACCOUNT, draft());
    expect(first.number).toBe("INV-0001");

    const second = createInvoice(ACCOUNT, draft({ customerName: "Grace" }));
    expect(second.number).toBe("INV-0002");
  });

  it("ignores malformed numbers and uses the highest suffix", () => {
    const invoices = [
      { number: "INV-0042" },
      { number: "random" },
      { number: "INV-9" },
    ] as ReturnType<typeof loadInvoices>;
    expect(getNextInvoiceNumber(invoices)).toBe("INV-0043");
  });

  it("does not reuse a number after deletion", () => {
    const first = createInvoice(ACCOUNT, draft());
    const second = createInvoice(ACCOUNT, draft());
    deleteInvoice(ACCOUNT, first.id);
    expect(createInvoice(ACCOUNT, draft()).number).not.toBe(second.number);
  it("overwrites existing invoices on a second save", () => {
    saveInvoices(SCOPE, [makeInvoice("i1"), makeInvoice("i2")]);
    saveInvoices(SCOPE, [makeInvoice("i3")]);
    expect(loadInvoices(SCOPE)).toHaveLength(1);
    expect(loadInvoices(SCOPE)[0].id).toBe("i3");
  });
});

describe("invoice lifecycle", () => {
  beforeEach(() => {
    window.localStorage.clear();
describe("invoiceSchema", () => {
  it("accepts a valid invoice", () => {
    const result = invoiceSchema.safeParse(makeInvoice("i1"));
    expect(result.success).toBe(true);
  });

  it("rejects invalid drafts without writing", () => {
    expectStoreError("INVALID_INVOICE", () =>
      createInvoice(ACCOUNT, draft({ customerEmail: "not-an-email" })),
    );
    expect(loadInvoices(ACCOUNT)).toEqual([]);
  it("accepts a valid invoice with optional memo", () => {
    const result = invoiceSchema.safeParse({ ...makeInvoice("i2"), memo: "test memo" });
    expect(result.success).toBe(true);
  });

  it("edits a draft and persists the change", () => {
    const invoice = createInvoice(ACCOUNT, draft());
    const updated = updateDraftInvoice(
      ACCOUNT,
      invoice.id,
      draft({
        customerName: "Ada Byron",
        lineItems: [
          {
            id: "line-1",
            description: "Consulting",
            quantity: 1,
            unitPrice: "20.00",
          },
        ],
      }),
    );

    expect(updated.customerName).toBe("Ada Byron");
    expect(updated.number).toBe(invoice.number);
    expect(loadInvoices(ACCOUNT)[0]).toEqual(updated);
  });

  it("refuses to edit a sent or paid invoice", () => {
    const invoice = createInvoice(ACCOUNT, draft({ status: "sent" }));
    expectStoreError("INVALID_STATE", () =>
      updateDraftInvoice(ACCOUNT, invoice.id, draft()),
    );
  });

  it("marks invoices as sent and paid", () => {
    const invoice = createInvoice(ACCOUNT, draft());
    expect(setInvoiceStatus(ACCOUNT, invoice.id, "sent").status).toBe("sent");
    expect(setInvoiceStatus(ACCOUNT, invoice.id, "paid").status).toBe("paid");
    expect(loadInvoices(ACCOUNT)[0].status).toBe("paid");
  it("rejects an invalid status", () => {
    const result = invoiceSchema.safeParse({ ...makeInvoice("i3"), status: "unknown" });
    expect(result.success).toBe(false);
  });

  it("records a partial payment without changing the stored status", () => {
    const invoice = createInvoice(ACCOUNT, draft({ status: "sent" }));
    const updated = recordInvoicePayment(ACCOUNT, invoice.id, {
      status: "partially-paid",
      txHash: "tx-partial",
      paidAt: "2026-02-01T00:00:00.000Z",
      receivedAmount: "5",
    });
    expect(updated.status).toBe("sent");
    expect(updated.txHash).toBe("tx-partial");
    expect(updated.paidAt).toBe("2026-02-01T00:00:00.000Z");
    expect(updated.receivedAmount).toBe("5");
    expect(loadInvoices(ACCOUNT)[0]).toMatchObject({
      status: "sent",
      txHash: "tx-partial",
      receivedAmount: "5",
    });
  });

  it("records a full reconciled payment as paid", () => {
    const invoice = createInvoice(ACCOUNT, draft({ status: "sent" }));
    const updated = recordInvoicePayment(ACCOUNT, invoice.id, {
      status: "paid",
      txHash: "tx-full",
      paidAt: "2026-02-01T00:00:00.000Z",
      receivedAmount: "40",
    });
    expect(updated.status).toBe("paid");
    expect(loadInvoices(ACCOUNT)[0].txHash).toBe("tx-full");
  });

  it("deletes an invoice and reports unknown ids", () => {
    const invoice = createInvoice(ACCOUNT, draft());
    deleteInvoice(ACCOUNT, invoice.id);
    expect(loadInvoices(ACCOUNT)).toEqual([]);
    expectStoreError("NOT_FOUND", () => deleteInvoice(ACCOUNT, invoice.id));
    expectStoreError("NOT_FOUND", () =>
      setInvoiceStatus(ACCOUNT, "missing", "paid"),
    );
  it("rejects a non-finite amount", () => {
    const result = invoiceSchema.safeParse({ ...makeInvoice("i4"), amount: Infinity });
    expect(result.success).toBe(false);
  });
});
