import type { Invoice, InvoiceDraft } from "@/types/invoice";
import { invoiceSchema } from "@/types/invoice";
/**
 * lib/invoices-store.ts
 *
 * Provides typed load/save helpers for the invoices list, stored in
 * localStorage per account scope.
 *
 * Key pattern: stellopay.invoices.<scope>
 * Format version: 1
 *
 * @module invoices-store
 */

import { z } from "zod";
import { safeStorage } from "@/utils/safeStorage";

export const INVOICES_STORAGE_KEY_PREFIX = "stellopay.invoices";
export const INVOICES_STORAGE_VERSION = 2;

/** Oldest stored envelope version that can be migrated on load. */
const MIGRATABLE_STORAGE_VERSIONS = new Set([1]);

export type InvoiceStoreErrorCode =
  "INVALID_INVOICE" | "NOT_FOUND" | "INVALID_STATE" | "STORAGE_WRITE_FAILED";

export class InvoiceStoreError extends Error {
  readonly code: InvoiceStoreErrorCode;

  constructor(code: InvoiceStoreErrorCode, message: string) {
    super(message);
    this.name = "InvoiceStoreError";
    this.code = code;
  }
}

interface InvoiceEnvelope {
  version: number;
  invoices: Invoice[];
}

export function getInvoicesStorageKey(
  account: string | null | undefined,
): string {
  const scope = typeof account === "string" ? account.trim() : "";
  return scope
    ? `${INVOICES_STORAGE_KEY_PREFIX}.${scope}`
    : `${INVOICES_STORAGE_KEY_PREFIX}.default`;
}

/**
 * Adds fields introduced after v1 without dropping any stored data.
 * v1 invoices had no payTo, asset or referenceMemo fields.
 */
function migrateInvoice(candidate: unknown): unknown {
  if (typeof candidate !== "object" || candidate === null) return candidate;
  const record = candidate as Record<string, unknown>;
  if (record.referenceMemo !== undefined) return record;
  const number = typeof record.number === "string" ? record.number.trim() : "";
  return number ? { ...record, referenceMemo: number } : record;
}

function parseInvoices(value: unknown): Invoice[] {
  const candidate = Array.isArray(value)
    ? value
    : typeof value === "object" && value !== null && "invoices" in value
      ? (value as { invoices: unknown }).invoices
      : null;
  if (!Array.isArray(candidate)) return [];

  const result = invoiceSchema.array().safeParse(candidate.map(migrateInvoice));
  return result.success ? [...result.data] : [];
// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export const invoiceSchema = z.object({
  id: z.string().min(1),
  recipientId: z.string().min(1),
  amount: z.number().finite(),
  currency: z.string().min(1),
  dueDate: z.string().min(1),
  status: z.enum(["draft", "sent", "paid", "overdue", "cancelled"]),
  memo: z.string().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type Invoice = z.infer<typeof invoiceSchema>;

/** Wire envelope for versioned persistence. */
const invoiceEnvelopeSchema = z.object({
  version: z.literal(1),
  items: z.array(z.unknown()),
});

// ---------------------------------------------------------------------------
// Storage key
// ---------------------------------------------------------------------------

/** Returns the localStorage key for a given account scope. */
export function invoicesKey(scope: string): string {
  return `stellopay.invoices.${scope}`;
}

export function loadInvoices(account: string | null | undefined): Invoice[] {
  const raw = safeStorage.getItem(getInvoicesStorageKey(account));
// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Loads and validates all invoices for the given scope.
 *
 * Records that fail schema validation are silently dropped so a corrupted
 * entry can never block the whole list.
 *
 * @returns An array of valid {@link Invoice} objects, possibly empty.
 */
export function loadInvoices(scope: string): Invoice[] {
  const raw = safeStorage.getItem(invoicesKey(scope));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parseInvoices(parsed);
    if (typeof parsed !== "object" || parsed === null) return [];

    const version = (parsed as InvoiceEnvelope).version;
    if (version === INVOICES_STORAGE_VERSION) return parseInvoices(parsed);
    if (!MIGRATABLE_STORAGE_VERSIONS.has(version)) return [];

    const rawInvoices = (parsed as { invoices?: unknown }).invoices;
    const migrated = parseInvoices(parsed);
    // Upgrade the stored envelope only when every v1 record migrated cleanly.
    if (
      Array.isArray(rawInvoices) &&
      rawInvoices.length > 0 &&
      migrated.length === rawInvoices.length
    ) {
      saveInvoices(account, migrated);
    }
    return migrated;
  } catch {
    return [];
  }
}

export function saveInvoices(
  account: string | null | undefined,
  invoices: readonly Invoice[],
): boolean {
  const envelope: InvoiceEnvelope = {
    version: INVOICES_STORAGE_VERSION,
    invoices: [...invoices],
  };
  return safeStorage.setItem(
    getInvoicesStorageKey(account),
    JSON.stringify(envelope),
  );
}
    // Try versioned envelope first, then fall back to raw array (v0)
    const envelope = invoiceEnvelopeSchema.safeParse(parsed);
    if (envelope.success) {
      const result: Invoice[] = [];
      for (const item of envelope.data.items) {
        const r = invoiceSchema.safeParse(item);
        if (r.success) result.push(r.data);
      }
      return result;
    }

export function getNextInvoiceNumber(invoices: readonly Invoice[]): string {
  let highest = 0;
  for (const invoice of invoices) {
    const match = /^INV-(\d+)$/.exec(invoice.number);
    if (match) {
      const value = Number(match[1]);
      if (Number.isSafeInteger(value) && value > highest) highest = value;
    if (!Array.isArray(parsed)) return [];
    const result: Invoice[] = [];
    for (const item of parsed) {
      const r = invoiceSchema.safeParse(item);
      if (r.success) result.push(r.data);
    }
    return result;
  } catch {
    return [];
  }
  return `INV-${String(highest + 1).padStart(4, "0")}`;
}

function makeId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `invoice-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function parseOrThrow(candidate: unknown): Invoice {
  const result = invoiceSchema.safeParse(candidate);
  if (!result.success) {
    const first = result.error.issues[0];
    const path = first?.path.join(".") || "invoice";
    throw new InvoiceStoreError(
      "INVALID_INVOICE",
      `Invalid invoice (${path}): ${first?.message ?? "unknown error"}`,
    );
  }
  return result.data;
}

function persist(
  account: string | null | undefined,
  invoices: readonly Invoice[],
): void {
  if (!saveInvoices(account, invoices)) {
    throw new InvoiceStoreError(
      "STORAGE_WRITE_FAILED",
      "Invoice could not be saved to this browser.",
    );
  }
}

export function createInvoice(
  account: string | null | undefined,
  draft: InvoiceDraft,
  now: Date = new Date(),
): Invoice {
  const existing = loadInvoices(account);
  const timestamp = now.toISOString();
  const number = getNextInvoiceNumber(existing);
  const invoice = parseOrThrow({
    ...draft,
    id: makeId(),
    number,
    referenceMemo: draft.referenceMemo?.trim() || number,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  persist(account, [...existing, invoice]);
  return invoice;
}

function update(
  account: string | null | undefined,
  id: string,
  change: (invoice: Invoice, now: Date) => Invoice,
  now: Date,
): Invoice {
  const invoices = loadInvoices(account);
  const index = invoices.findIndex((invoice) => invoice.id === id);
  if (index < 0) {
    throw new InvoiceStoreError("NOT_FOUND", "Invoice not found.");
  }
  const updated = parseOrThrow(change(invoices[index], now));
  const next = [...invoices];
  next[index] = updated;
  persist(account, next);
  return updated;
}

export function updateDraftInvoice(
  account: string | null | undefined,
  id: string,
  values: InvoiceDraft,
  now: Date = new Date(),
): Invoice {
  return update(
    account,
    id,
    (invoice, current) => {
      if (invoice.status !== "draft") {
        throw new InvoiceStoreError(
          "INVALID_STATE",
          "Only draft invoices can be edited.",
        );
      }
      return { ...invoice, ...values, updatedAt: current.toISOString() };
    },
    now,
  );
}

export function setInvoiceStatus(
  account: string | null | undefined,
  id: string,
  status: "sent" | "paid",
  now: Date = new Date(),
): Invoice {
  return update(
    account,
    id,
    (invoice, current) => ({
      ...invoice,
      status,
      updatedAt: current.toISOString(),
    }),
    now,
  );
}

export interface InvoicePaymentUpdate {
  status: "paid" | "partially-paid";
  txHash: string;
  paidAt: string;
  /** Amount received in the invoice asset, as a decimal string. */
  receivedAmount: string;
}

/**
 * Records a reconciled payment on an invoice. A full payment moves the
 * invoice to "paid"; a partial payment keeps the stored "sent" status and
 * stores the received amount so the display status becomes "partially paid".
 */
export function recordInvoicePayment(
  account: string | null | undefined,
  id: string,
  payment: InvoicePaymentUpdate,
  now: Date = new Date(),
): Invoice {
  return update(
    account,
    id,
    (invoice, current) => {
      if (invoice.status === "paid") return invoice;
      return {
        ...invoice,
        status: payment.status === "paid" ? "paid" : invoice.status,
        txHash: payment.txHash,
        paidAt: payment.paidAt,
        receivedAmount: payment.receivedAmount,
        updatedAt: current.toISOString(),
      };
    },
    now,
  );
}

export function deleteInvoice(
  account: string | null | undefined,
  id: string,
): void {
  const invoices = loadInvoices(account);
  const next = invoices.filter((invoice) => invoice.id !== id);
  if (next.length === invoices.length) {
    throw new InvoiceStoreError("NOT_FOUND", "Invoice not found.");
  }
  persist(account, next);
}

/**
 * Persists the invoices list for the given scope.
 *
 * @returns `true` when the write succeeded, `false` when localStorage refused.
 */
export function saveInvoices(scope: string, invoices: Invoice[]): boolean {
  const envelope = { version: 1 as const, items: invoices };
  return safeStorage.setItem(invoicesKey(scope), JSON.stringify(envelope));
}
