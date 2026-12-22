/**
 * lib/approvals-store.ts
 *
 * Provides typed load/save helpers for approval thresholds, stored in
 * localStorage per account scope.
 *
 * Key pattern: stellopay.approvals.<scope>
 *
 * @module approvals-store
 */

import { z } from "zod";
import { safeStorage } from "@/utils/safeStorage";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export const approvalThresholdSchema = z.object({
  id: z.string().min(1),
  /**
   * Human-readable rule name, e.g. "High-value payment".
   */
  name: z.string().min(1),
  /**
   * Minimum amount (inclusive) that triggers this approval rule.
   */
  thresholdAmount: z.number().finite().nonnegative(),
  currency: z.string().min(1),
  /**
   * Number of approvals required before the payment proceeds.
   */
  requiredApprovals: z.number().int().min(1),
  enabled: z.boolean(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type ApprovalThreshold = z.infer<typeof approvalThresholdSchema>;

// ---------------------------------------------------------------------------
// Storage key
// ---------------------------------------------------------------------------

/** Returns the localStorage key for a given account scope. */
export function approvalsKey(scope: string): string {
  return `stellopay.approvals.${scope}`;
}

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Loads and validates all approval thresholds for the given scope.
 *
 * Records that fail schema validation are silently dropped so a corrupted
 * entry can never block the whole list.
 *
 * @returns An array of valid {@link ApprovalThreshold} objects, possibly empty.
 */
export function loadApprovals(scope: string): ApprovalThreshold[] {
  const raw = safeStorage.getItem(approvalsKey(scope));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: ApprovalThreshold[] = [];
    for (const item of parsed) {
      const r = approvalThresholdSchema.safeParse(item);
      if (r.success) result.push(r.data);
    }
    return result;
  } catch {
    return [];
  }
}

/**
 * Persists the approval thresholds list for the given scope.
 *
 * @returns `true` when the write succeeded, `false` when localStorage refused.
 */
export function saveApprovals(scope: string, thresholds: ApprovalThreshold[]): boolean {
  return safeStorage.setItem(approvalsKey(scope), JSON.stringify(thresholds));
}
