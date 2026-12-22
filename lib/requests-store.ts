/**
 * lib/requests-store.ts
 *
 * Provides typed load/save helpers for payment requests, stored in
 * localStorage per account scope.
 *
 * Key pattern: stellopay.requests.<scope>
 *
 * @module requests-store
 */

import { z } from "zod";
import { safeStorage } from "@/utils/safeStorage";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export const paymentRequestSchema = z.object({
  id: z.string().min(1),
  recipientId: z.string().min(1),
  amount: z.number().finite(),
  currency: z.string().min(1),
  description: z.string().optional(),
  status: z.enum(["pending", "approved", "rejected", "paid", "cancelled"]),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type PaymentRequest = z.infer<typeof paymentRequestSchema>;

// ---------------------------------------------------------------------------
// Storage key
// ---------------------------------------------------------------------------

/** Returns the localStorage key for a given account scope. */
export function requestsKey(scope: string): string {
  return `stellopay.requests.${scope}`;
}

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Loads and validates all payment requests for the given scope.
 *
 * Records that fail schema validation are silently dropped so a corrupted
 * entry can never block the whole list.
 *
 * @returns An array of valid {@link PaymentRequest} objects, possibly empty.
 */
export function loadRequests(scope: string): PaymentRequest[] {
  const raw = safeStorage.getItem(requestsKey(scope));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: PaymentRequest[] = [];
    for (const item of parsed) {
      const r = paymentRequestSchema.safeParse(item);
      if (r.success) result.push(r.data);
    }
    return result;
  } catch {
    return [];
  }
}

/**
 * Persists the payment requests list for the given scope.
 *
 * @returns `true` when the write succeeded, `false` when localStorage refused.
 */
export function saveRequests(scope: string, requests: PaymentRequest[]): boolean {
  return safeStorage.setItem(requestsKey(scope), JSON.stringify(requests));
}
