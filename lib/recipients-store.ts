/**
 * lib/recipients-store.ts
 *
 * Provides typed load/save helpers for the recipients list, stored in
 * localStorage per account scope.
 *
 * Key pattern: stellopay_recipients_<scope>
 *
 * @module recipients-store
 */

import { z } from "zod";
import { safeStorage } from "@/utils/safeStorage";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export const recipientSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  address: z.string().min(1),
  /**
   * Optional short label (e.g. "payroll", "vendor").  Plain text, no PII
   * beyond what the user explicitly types.
   */
  label: z.string().optional(),
  createdAt: z.string().min(1),
});

export type Recipient = z.infer<typeof recipientSchema>;

// ---------------------------------------------------------------------------
// Storage key
// ---------------------------------------------------------------------------

/** Returns the localStorage key for a given account scope. */
export function recipientsKey(scope: string): string {
  return `stellopay_recipients_${scope}`;
}

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Loads and validates all recipients for the given scope.
 *
 * Unknown keys are stripped by zod; records that fail schema validation are
 * silently dropped so a corrupted entry can never block the whole list.
 *
 * @returns An array of valid {@link Recipient} objects, possibly empty.
 */
export function loadRecipients(scope: string): Recipient[] {
  const raw = safeStorage.getItem(recipientsKey(scope));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: Recipient[] = [];
    for (const item of parsed) {
      const r = recipientSchema.safeParse(item);
      if (r.success) result.push(r.data);
    }
    return result;
  } catch {
    return [];
  }
}

/**
 * Persists the recipients list for the given scope.
 *
 * @returns `true` when the write succeeded, `false` when localStorage refused.
 */
export function saveRecipients(scope: string, recipients: Recipient[]): boolean {
  return safeStorage.setItem(recipientsKey(scope), JSON.stringify(recipients));
}
