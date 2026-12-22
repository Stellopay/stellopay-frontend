/**
 * lib/contracts-store.ts
 *
 * Provides typed load/save helpers for contract drafts, stored in
 * localStorage per account scope.
 *
 * Key pattern: stellopay.contracts.<scope>
 *
 * @module contracts-store
 */

import { z } from "zod";
import { safeStorage } from "@/utils/safeStorage";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export const contractSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  counterparty: z.string().optional(),
  amount: z.number().finite().optional(),
  currency: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  status: z.enum(["draft", "review", "active", "expired", "terminated"]),
  body: z.string().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export type Contract = z.infer<typeof contractSchema>;

// ---------------------------------------------------------------------------
// Storage key
// ---------------------------------------------------------------------------

/** Returns the localStorage key for a given account scope. */
export function contractsKey(scope: string): string {
  return `stellopay.contracts.${scope}`;
}

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Loads and validates all contract drafts for the given scope.
 *
 * Records that fail schema validation are silently dropped so a corrupted
 * entry can never block the whole list.
 *
 * @returns An array of valid {@link Contract} objects, possibly empty.
 */
export function loadContracts(scope: string): Contract[] {
  const raw = safeStorage.getItem(contractsKey(scope));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: Contract[] = [];
    for (const item of parsed) {
      const r = contractSchema.safeParse(item);
      if (r.success) result.push(r.data);
    }
    return result;
  } catch {
    return [];
  }
}

/**
 * Persists the contract drafts list for the given scope.
 *
 * @returns `true` when the write succeeded, `false` when localStorage refused.
 */
export function saveContracts(scope: string, contracts: Contract[]): boolean {
  return safeStorage.setItem(contractsKey(scope), JSON.stringify(contracts));
}
