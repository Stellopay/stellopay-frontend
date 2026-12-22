/**
 * BigInt payout split math and validation for Soroban dispute resolution.
 *
 * Ensures pay_employee + refund_employer === (total_amount - paid_amount)
 * without floating-point rounding drift.
 */

export const DEFAULT_TOKEN_DECIMALS = 7;

export type SplitValidationErrorCode =
  | "NEGATIVE_AMOUNT"
  | "OVER_ALLOCATED"
  | "UNDER_ALLOCATED";

export interface DisputeSplitValidation {
  valid: boolean;
  remainingBalance: bigint;
  sum: bigint;
  /**
   * remainingBalance - (payEmployee + refundEmployer).
   * 0n when exact, > 0n when under-allocated, < 0n when over-allocated.
   */
  remainder: bigint;
  code?: SplitValidationErrorCode;
  error?: string;
}

export type ParseBigIntResult =
  | { ok: true; value: bigint }
  | { ok: false; error: string };

/**
 * Returns remaining escrow balance = max(0n, totalAmount - paidAmount).
 */
export function getRemainingEscrowBalance(
  totalAmount: bigint,
  paidAmount: bigint,
): bigint {
  if (totalAmount <= paidAmount) {
    return BigInt(0);
  }
  return totalAmount - paidAmount;
}

/**
 * Parses a decimal string (e.g. "12.50") into integer base units (bigint)
 * for the given number of token decimals. Rejects negative numbers, invalid
 * syntax, and precision exceeding `decimals` so values are never silently rounded.
 */
export function parseAmountToBigInt(
  input: string,
  decimals: number = DEFAULT_TOKEN_DECIMALS,
): ParseBigIntResult {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Amount is required." };
  }

  if (trimmed.startsWith("-")) {
    return { ok: false, error: "Amount must not be negative." };
  }

  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    return { ok: false, error: "Enter a valid non-negative number." };
  }

  const [wholePart, fracPart = ""] = trimmed.split(".");
  if (fracPart.length > decimals) {
    return {
      ok: false,
      error: `Amount supports at most ${decimals} decimal places.`,
    };
  }

  const paddedFrac = fracPart.padEnd(decimals, "0");
  const scale = BigInt(10) ** BigInt(decimals);
  const whole = BigInt(wholePart);
  const frac = paddedFrac.length > 0 ? BigInt(paddedFrac) : BigInt(0);

  return { ok: true, value: whole * scale + frac };
}

/**
 * Formats a bigint base-unit amount into a decimal string.
 */
export function formatBigIntAmount(
  amount: bigint,
  decimals: number = DEFAULT_TOKEN_DECIMALS,
): string {
  const isNegative = amount < BigInt(0);
  const abs = isNegative ? -amount : amount;
  if (decimals === 0) {
    return `${isNegative ? "-" : ""}${abs.toString()}`;
  }

  const scale = BigInt(10) ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, "0");
  const trimmedFrac = frac.replace(/0+$/, "");

  const formatted =
    trimmedFrac.length > 0 ? `${whole.toString()}.${trimmedFrac}` : whole.toString();
  return isNegative ? `-${formatted}` : formatted;
}

/**
 * Validates that payEmployee + refundEmployer === remainingBalance using exact
 * bigint arithmetic.
 */
export function validateDisputeSplit(params: {
  payEmployee: bigint;
  refundEmployer: bigint;
  remainingBalance: bigint;
}): DisputeSplitValidation {
  const { payEmployee, refundEmployer, remainingBalance } = params;
  const sum = payEmployee + refundEmployer;
  const remainder = remainingBalance - sum;

  const zero = BigInt(0);

  if (payEmployee < zero || refundEmployer < zero) {
    return {
      valid: false,
      remainingBalance,
      sum,
      remainder,
      code: "NEGATIVE_AMOUNT",
      error: "Payout amounts must be zero or greater.",
    };
  }

  if (remainder < zero) {
    return {
      valid: false,
      remainingBalance,
      sum,
      remainder,
      code: "OVER_ALLOCATED",
      error: "Total split exceeds the remaining escrow balance.",
    };
  }

  if (remainder > zero) {
    return {
      valid: false,
      remainingBalance,
      sum,
      remainder,
      code: "UNDER_ALLOCATED",
      error: "Total split must equal the remaining escrow balance.",
    };
  }

  return {
    valid: true,
    remainingBalance,
    sum,
    remainder: zero,
  };
}
