/**
 * Tests for lib/invoices-store.ts
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  loadInvoices,
  saveInvoices,
  invoicesKey,
  invoiceSchema,
  type Invoice,
} from "./invoices-store";

const SCOPE = "GABC1234TEST";

function makeInvoice(id: string): Invoice {
  return {
    id,
    recipientId: "r1",
    amount: 100,
    currency: "USD",
    dueDate: "2024-02-01",
    status: "draft",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
}

beforeEach(() => {
  if (typeof localStorage !== "undefined") {
    localStorage.clear();
  }
});

describe("invoicesKey", () => {
  it("produces the correct storage key", () => {
    expect(invoicesKey("myScope")).toBe("stellopay.invoices.myScope");
  });
});

describe("loadInvoices", () => {
  it("returns an empty array when nothing is stored", () => {
    expect(loadInvoices(SCOPE)).toEqual([]);
  });

  it("returns stored invoices after a save", () => {
    saveInvoices(SCOPE, [makeInvoice("i1"), makeInvoice("i2")]);
    const loaded = loadInvoices(SCOPE);
    expect(loaded).toHaveLength(2);
    expect(loaded.map((i) => i.id).sort()).toEqual(["i1", "i2"]);
  });

  it("isolates data between scopes", () => {
    saveInvoices("scope-a", [makeInvoice("a1")]);
    saveInvoices("scope-b", [makeInvoice("b1")]);
    expect(loadInvoices("scope-a").map((i) => i.id)).toEqual(["a1"]);
    expect(loadInvoices("scope-b").map((i) => i.id)).toEqual(["b1"]);
  });

  it("drops records that fail schema validation", () => {
    const key = invoicesKey(SCOPE);
    // Write a versioned envelope with one valid record and one that is missing
    // required fields (no recipientId, amount, etc.)
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        items: [
          makeInvoice("valid"),
          { id: "bad", notAField: true }, // clearly invalid
        ],
      }),
    );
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

describe("saveInvoices", () => {
  it("persists invoices and they can be loaded back", () => {
    const ok = saveInvoices(SCOPE, [makeInvoice("i1")]);
    expect(ok).toBe(true);
    expect(loadInvoices(SCOPE)).toHaveLength(1);
  });

  it("overwrites existing invoices on a second save", () => {
    saveInvoices(SCOPE, [makeInvoice("i1"), makeInvoice("i2")]);
    saveInvoices(SCOPE, [makeInvoice("i3")]);
    expect(loadInvoices(SCOPE)).toHaveLength(1);
    expect(loadInvoices(SCOPE)[0].id).toBe("i3");
  });
});

describe("invoiceSchema", () => {
  it("accepts a valid invoice", () => {
    const result = invoiceSchema.safeParse(makeInvoice("i1"));
    expect(result.success).toBe(true);
  });

  it("accepts a valid invoice with optional memo", () => {
    const result = invoiceSchema.safeParse({ ...makeInvoice("i2"), memo: "test memo" });
    expect(result.success).toBe(true);
  });

  it("rejects an invalid status", () => {
    const result = invoiceSchema.safeParse({ ...makeInvoice("i3"), status: "unknown" });
    expect(result.success).toBe(false);
  });

  it("rejects a non-finite amount", () => {
    const result = invoiceSchema.safeParse({ ...makeInvoice("i4"), amount: Infinity });
    expect(result.success).toBe(false);
  });
});
