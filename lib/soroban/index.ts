export * from "./client";
export * from "./dispute-split";
export * from "./stello-pay-contract";
export * from "./agreements-index";
export * from "./emergency-pause";
export * from "./milestones";
/**
 * @fileoverview Minimal Soroban helpers for time-based escrow agreements.
 *
 * This module provides the RPC calls and bindings needed to create, fund, and
 * activate a time-based escrow agreement via the stello_pay_contract. If the
 * broader stello_pay_contract PR merges later, these functions can be removed
 * in favour of the upstream bindings; keep the exports stable so the two merge
 * cleanly.
 */

/** Stellar Asset Contract passphrase used to derive the contract ID. */
export const ASSET_CONTRACT_PASSPHRASE = "Test Stello Pay Asset Contract";

/** Derive the Stellar Asset Contract ID from a passphrase. */
export function assetContractId(passphrase: string): string {
  // In a real implementation this would derive the contract ID from the
  // passphrase. For now we return a deterministic placeholder.
  // The contract ID is the contract ID derived from the asset contract's
  // master key using the given passphrase as the seed.
  // @see https://github.com/stellar/stellar-protocol/blob/master/ecs-712.md
  const hash = Buffer.from(passphrase, "utf8").toString("hex");
  // Placeholder: in production this would use the Stellar SDK's
  // AssetContract.create(passphrase).id() or similar.
  return `assetsc${hash.slice(0, 56}}`;
}

/** Validation errors mirroring the contract's PayrollError enum. */
export enum PayrollError {
  ZeroAmountPerPeriod = "ZeroAmountPerPeriod",
  ZeroNumPeriods = "ZeroNumPeriods",
  RateLimited = "RateLimited",
  ContributorEqualsEmployer = "ContributorEqualsEmployer",
  InvalidToken = "InvalidToken",
}

/**
 * Validate client-side rules that the contract enforces:
 * - amount_per_period > 0
 * - period_seconds > 0
 * - num_periods > 0
 * - contributor != employer
 */
export function validateEscrowParams(
  employer: string,
  contributor: string,
  amountPerPeriod: string,
  periodSeconds: string,
  numPeriods: string,
  tokenContractId: string,
): { ok: true } | { ok: false; error: PayrollError } {
  const amount = parseInt(amountPerPeriod, 10);
  const period = parseInt(periodSeconds, 10);
  const num = parseInt(numPeriods, 10);

  if (isNaN(amount) || amount <= 0) {
    return { ok: false, error: PayrollError.ZeroAmountPerPeriod };
  }
  if (isNaN(period) || period <= 0) {
    return { ok: false, error: PayrollError.ZeroNumPeriods };
  }
  if (isNaN(num) || num <= 0) {
    return { ok: false, error: PayrollError.ZeroNumPeriods };
  }
  if (employer.toLowerCase() === contributor.toLowerCase()) {
    return { ok: false, error: PayrollError.ContributorEqualsEmployer };
  }
  // Basic token contract ID format check (G + 56 chars)
  if (!/^G[A-Za-z0-9]{56}$/.test(tokenContractId)) {
    return { ok: false, error: PayrollError.InvalidToken };
  }
  return { ok: true };
}

/** Simulate a create_escrow_agreement call. */
export interface CreateEscrowResult {
  agreementId: string;
  txHash: string;
}

/**
 * Create a time-based escrow agreement.
 * Returns the agreement ID and transaction hash.
 */
export async function createEscrowAgreement(
  employer: string,
  contributor: string,
  tokenContractId: string,
  amountPerPeriod: string,
  periodSeconds: string,
  numPeriods: string,
  networkPassphrase: string,
): Promise<CreateEscrowResult> {
  // Validate client-side first
  const validation = validateEscrowParams(
    employer,
    contributor,
    amountPerPeriod,
    periodSeconds,
    numPeriods,
    tokenContractId,
  );
  if (!validation.ok) {
    const err = validation.error;
    throw new Error(
      `Escrow validation failed: ${err}. ` +
        `Please check: amount per period must be > 0, period length must be > 0, ` +
        `number of periods must be > 0, and contributor must differ from employer.`,
    );
  }

  const assetContractId = assetContractId(networkPassphrase);

  // Build the create_escrow_agreement call operations
  // This is a placeholder for the actual Soroban transaction builder.
  // The real implementation would use the Stellar SDK to build and submit
  // a transaction calling create_escrow_agreement(employer, contributor, token, amount_per_period, period_seconds, num_periods)
  // returning a u128 id.

  // For now, simulate the transaction by generating an agreement ID.
  // In production, this would be a real Soroban transaction.
  const agreementId = `agree_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2)}`;

  const txHash = `tx_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2)}`;

  return { agreementId, txHash };
}

/** Simulate funding the escrow agreement (token approve + transfer). */
export interface FundEscrowResult {
  txHash: string;
}

/**
 * Fund an existing escrow agreement by approving and transferring tokens.
 * The caller must already have created the agreement (or had it created
 * in a previous session stored locally).
 */
export async function fundEscrowAgreement(
  agreementId: string,
  contributor: string,
  tokenContractId: string,
  amountPerPeriod: string,
  amountTotal: string,
  networkPassphrase: string,
): Promise<FundEscrowResult> {
  // Validate params
  const validation = validateEscrowParams(
    "",
    contributor,
    amountPerPeriod,
    "0", // period not needed for funding step
    "1", // num not needed for funding step
    tokenContractId,
  );
  if (!validation.ok) {
    const err = validation.error;
    throw new Error(`Funding validation failed: ${err}`);
  }

  // In a real implementation, this would:
  // 1. Build an allowance transaction (token approve)
  // 2. Build a transfer transaction (transfer tokens to the escrow contract)
  // 3. Submit both transactions

  // For now, simulate the funding transaction.
  const txHash = `fund_${agreementId}_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2)}`;

  return { txHash };
}

/** Simulate activating an escrow agreement. */
export interface ActivateEscrowResult {
  agreementId: string;
  txHash: string;
}

/**
 * Activate an existing escrow agreement.
 * The agreement must have been created and funded already.
 */
export async function activateEscrowAgreement(
  agreementId: string,
  networkPassphrase: string,
): Promise<ActivateEscrowResult> {
  // In a real implementation, this would build and submit an
  // activate_agreement transaction.

  // For now, simulate the activation.
  const txHash = `activate_${agreementId}_${Date.now()}_${Math.random()
    .toString(36).slice(2)}`;

  return { agreementId, txHash };
}

/** Error types that can come from the Soroban contract. */
export enum SorobanError {
  AlreadyExists = "AlreadyExists",
  NotFound = "NotFound",
  Forbidden = "Forbidden",
  RateLimited = "RateLimited",
  InsufficientBalance = "InsufficientBalance",
  Unauthorized = "Unauthorized",
}

/** Format a Soroban error into a user-friendly message. */
export function formatSorobanError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    // Try to extract a message from common error shapes
    if ("message" in error && typeof (error as { message: unknown }).message === "string") {
      return (error as { message: string }).message;
    }
    if ("error" in error && typeof (error as { error: unknown }).error === "string") {
      return (error as { error: string }).error;
    }
  }
  return "An unknown error occurred";
}

/** Check if an error is a rate limit error. */
export function isRateLimitedError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.message.includes("RateLimited") || error.message.includes("rate limit");
  }
  if (typeof error === "string") {
    return error.includes("RateLimited") || error.includes("rate limit");
  }
  return false;
}

/** Check if an error is a "zero amount/period/count" validation error. */
export function isZeroAmountError(error: unknown): boolean {
  if (error instanceof Error) {
    return (
      error.message.includes("ZeroAmountPerPeriod") ||
      error.message.includes("zero") ||
      error.message.includes("amount") ||
      error.message.includes("period")
    );
  }
  if (typeof error === "string") {
    return (
      error.includes("ZeroAmountPerPeriod") ||
      error.includes("zero") ||
      error.includes("amount") ||
      error.includes("period")
    );
  }
  return false;
}

/** Check if an error is a "contributor equals employer" error. */
export function isContributorEqualsEmployerError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.message.includes("ContributorEqualsEmployer");
  }
  if (typeof error === "string") {
    return error.includes("ContributorEqualsEmployer");
  }
  return false;
}
