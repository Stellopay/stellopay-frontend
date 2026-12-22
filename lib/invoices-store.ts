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
