/**
 * @fileoverview Payments data-access layer.
 *
 * The legacy bulk batch submission mock remains available behind
 * NEXT_PUBLIC_PAYMENTS_MOCK for tests and offline demos. Real batch payroll
 * submits chunked Stellar transactions through lib/stellar/submit.ts.
 */

export interface BatchPaymentItem {
  address: string;
  amount: string;
  asset: string;
  memo?: string;
}

export interface SubmitBatchPayload {
  items: BatchPaymentItem[];
  batchName?: string;
}

export interface SubmitBatchResponse {
  success: boolean;
  batchId: string;
  totalPayments: number;
  submittedAt: string;
  message: string;
}

export function isPaymentsMockEnabled(): boolean {
  return process.env.NEXT_PUBLIC_PAYMENTS_MOCK === "true";
}

/**
 * Mock batch endpoint. Kept for tests and demos behind NEXT_PUBLIC_PAYMENTS_MOCK.
 */
export async function submitBatch(
  payload: SubmitBatchPayload,
): Promise<SubmitBatchResponse> {
  await new Promise((resolve) => setTimeout(resolve, 600));

  if (!payload.items || payload.items.length === 0) {
    throw new Error("Cannot submit an empty payment batch.");
  }

  const batchId = "batch_" + Math.random().toString(36).substring(2, 10);
  const submittedAt = new Date().toISOString();

  return {
    success: true,
    batchId,
    totalPayments: payload.items.length,
    submittedAt,
    message: `Batch ${batchId} with ${payload.items.length} payments queued successfully.`,
  };
}
