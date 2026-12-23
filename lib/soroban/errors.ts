/**
 * @file lib/soroban/errors.ts
 *
 * Typed error definitions and `PayrollError` code mappings for the
 * `stello_pay_contract` Soroban smart contract.
 *
 * Variant names and numeric values mirror `PayrollError` in
 * `Stellopay/stellopay-core`
 * `onchain/contracts/stello_pay_contract/src/storage.rs`.
 */

/**
 * Contract error codes emitted by `stello_pay_contract` as
 * `Error(Contract, #<code\>)`.
 *
 * Numeric values are locked on-chain and must stay aligned with `storage.rs`.
 */
export enum PayrollError {
  DisputeAlreadyRaised = 1,
  NotInGracePeriod = 2,
  NotParty = 3,
  NotArbiter = 4,
  InvalidPayout = 5,
  ActiveDispute = 6,
  AgreementNotFound = 7,
  NoDispute = 8,
  NoEmployee = 9,
  NotActivated = 10,
  Unauthorized = 11,
  InvalidEmployeeIndex = 12,
  InvalidData = 13,
  TransferFailed = 14,
  InsufficientEscrowBalance = 15,
  NoPeriodsToClaim = 16,
  AgreementNotActivated = 17,
  InvalidAgreementMode = 18,
  AgreementPaused = 19,
  AllPeriodsClaimed = 20,
  ZeroAmountPerPeriod = 21,
  ZeroPeriodDuration = 22,
  ZeroNumPeriods = 23,
  EmergencyPaused = 24,
  NotGuardian = 25,
  TimelockActive = 26,
  InvalidTimelock = 27,
  MultisigApprovalRequired = 28,
  ExchangeRateNotFound = 29,
  ExchangeRateOverflow = 30,
  ExchangeRateInvalid = 31,
  GraceExtensionInvalid = 32,
  GraceExtensionCapExceeded = 33,
  RateLimited = 34,
  BatchTooLarge = 35,
  MilestoneAmountInvalid = 36,
  MilestoneAgreementInvalidStatus = 37,
  MilestoneNotFound = 38,
  MilestoneAlreadyApproved = 39,
  MilestoneNotApproved = 40,
  MilestoneAlreadyClaimed = 41,
  EmployeeAlreadyExists = 42,
  ReentrancyDetected = 43,
  InvalidArbiter = 44,
  MilestoneAlreadyRejected = 45,
  MilestoneApprovedCannotReject = 46,
  MilestoneClaimedCannotReject = 47,
  MilestoneAlreadyExpired = 48,
  MilestoneRejectionReasonEmpty = 49,
  EmptyMilestoneList = 50,
}

/**
 * Exhaustive user-facing messages for every {@link PayrollError} code.
 */
export const PAYROLL_ERROR_MESSAGES: Record<PayrollError, string> = {
  [PayrollError.DisputeAlreadyRaised]:
    "A dispute has already been raised for this agreement.",
  [PayrollError.NotInGracePeriod]:
    "This action can only be performed during the agreement grace period.",
  [PayrollError.NotParty]:
    "You are not a party to this agreement.",
  [PayrollError.NotArbiter]:
    "Only the assigned arbiter can perform this action.",
  [PayrollError.InvalidPayout]:
    "The requested payout configuration is invalid.",
  [PayrollError.ActiveDispute]:
    "This action is blocked while an active dispute is open.",
  [PayrollError.AgreementNotFound]:
    "The requested agreement could not be found.",
  [PayrollError.NoDispute]:
    "There is no open dispute for this agreement.",
  [PayrollError.NoEmployee]:
    "No employee is registered for this agreement action.",
  [PayrollError.NotActivated]:
    "This agreement has not been activated yet.",
  [PayrollError.Unauthorized]:
    "You are not authorized to perform this action.",
  [PayrollError.InvalidEmployeeIndex]:
    "The specified employee index is invalid.",
  [PayrollError.InvalidData]:
    "The supplied agreement data is invalid.",
  [PayrollError.TransferFailed]:
    "The token transfer failed. Check balances and allowances.",
  [PayrollError.InsufficientEscrowBalance]:
    "The agreement escrow balance is insufficient for this payout.",
  [PayrollError.NoPeriodsToClaim]:
    "There are no payroll or escrow periods available to claim yet.",
  [PayrollError.AgreementNotActivated]:
    "The agreement must be activated before calling this action.",
  [PayrollError.InvalidAgreementMode]:
    "This operation is not supported for the agreement's payment mode.",
  [PayrollError.AgreementPaused]:
    "This agreement is currently paused.",
  [PayrollError.AllPeriodsClaimed]:
    "All payment periods for this agreement have already been claimed.",
  [PayrollError.ZeroAmountPerPeriod]:
    "Amount per period must be greater than zero.",
  [PayrollError.ZeroPeriodDuration]:
    "Period duration must be greater than zero.",
  [PayrollError.ZeroNumPeriods]:
    "Number of periods must be greater than zero.",
  [PayrollError.EmergencyPaused]:
    "The payroll contract is temporarily paused for an emergency.",
  [PayrollError.NotGuardian]:
    "Only an authorized guardian can perform this action.",
  [PayrollError.TimelockActive]:
    "This operation is blocked until the active timelock expires.",
  [PayrollError.InvalidTimelock]:
    "The configured timelock duration is invalid.",
  [PayrollError.MultisigApprovalRequired]:
    "Multisig approval is required before executing this action.",
  [PayrollError.ExchangeRateNotFound]:
    "No exchange rate is configured for the requested currency pair.",
  [PayrollError.ExchangeRateOverflow]:
    "Exchange rate conversion overflowed.",
  [PayrollError.ExchangeRateInvalid]:
    "The exchange rate is invalid, stale, or out of bounds.",
  [PayrollError.GraceExtensionInvalid]:
    "The requested grace period extension is invalid.",
  [PayrollError.GraceExtensionCapExceeded]:
    "The requested grace period extension exceeds the allowed maximum.",
  [PayrollError.RateLimited]:
    "Too many requests. Please wait and try again.",
  [PayrollError.BatchTooLarge]:
    "The batch contains more items than the contract allows.",
  [PayrollError.MilestoneAmountInvalid]:
    "Milestone amount must be greater than zero.",
  [PayrollError.MilestoneAgreementInvalidStatus]:
    "The milestone agreement is not in a valid status for this action.",
  [PayrollError.MilestoneNotFound]:
    "The requested milestone could not be found.",
  [PayrollError.MilestoneAlreadyApproved]:
    "This milestone has already been approved.",
  [PayrollError.MilestoneNotApproved]:
    "This milestone must be approved before it can be claimed.",
  [PayrollError.MilestoneAlreadyClaimed]:
    "This milestone has already been claimed.",
  [PayrollError.EmployeeAlreadyExists]:
    "This employee is already added to the agreement.",
  [PayrollError.ReentrancyDetected]:
    "A reentrant contract call was detected and blocked.",
  [PayrollError.InvalidArbiter]:
    "The supplied arbiter address is invalid or already assigned.",
  [PayrollError.MilestoneAlreadyRejected]:
    "This milestone has already been rejected.",
  [PayrollError.MilestoneApprovedCannotReject]:
    "An approved milestone cannot be rejected.",
  [PayrollError.MilestoneClaimedCannotReject]:
    "A claimed milestone cannot be rejected.",
  [PayrollError.MilestoneAlreadyExpired]:
    "This milestone has already expired.",
  [PayrollError.MilestoneRejectionReasonEmpty]:
    "A non-empty reason is required to reject a milestone.",
  [PayrollError.EmptyMilestoneList]:
    "At least one milestone is required to create a milestone agreement.",
};

/** List of every numeric code defined in {@link PayrollError}. */
export const ALL_PAYROLL_ERROR_CODES: readonly PayrollError[] = Object.values(
  PayrollError,
).filter((value): value is PayrollError => typeof value === "number");

/**
 * Returns the user-facing message for a numeric contract error code.
 * Falls back to a descriptive generic message for unknown future codes.
 */
export function getPayrollErrorMessage(code: number): string {
  if (Object.prototype.hasOwnProperty.call(PAYROLL_ERROR_MESSAGES, code)) {
    return PAYROLL_ERROR_MESSAGES[code as PayrollError];
  }
  return `The payroll contract returned an unrecognized error (code #${code}).`;
}

/**
 * Returns the `PayrollError` enum name for a known numeric error code, or
 * `undefined` if the code is unknown.
 */
export function getPayrollErrorName(code: number): string | undefined {
  const name = PayrollError[code];
  return typeof name === "string" ? name : undefined;
}

const CONTRACT_ERROR_PATTERN = /Error\(\s*Contract\s*,\s*#(\d+)\s*\)/i;

/**
 * Extracts the numeric contract error code from a Soroban host error string
 * or Error object (e.g. `HostError: Error(Contract, #7)`).
 *
 * Returns `null` when no contract error code can be found.
 */
export function parseContractErrorCode(rawError: unknown): number | null {
  const text =
    typeof rawError === "string"
      ? rawError
      : rawError instanceof Error
        ? rawError.message
        : rawError !== null &&
            typeof rawError === "object" &&
            "message" in rawError &&
            typeof (rawError as { message: unknown }).message === "string"
          ? (rawError as { message: string }).message
          : null;

  if (!text) return null;

  const match = CONTRACT_ERROR_PATTERN.exec(text);
  if (!match) return null;

  const code = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(code) ? code : null;
}

/**
 * Typed error representing a contract-level `PayrollError` returned by
 * `stello_pay_contract`.
 */
export class StellopayContractError extends Error {
  /** Numeric contract error code (`PayrollError` value when known). */
  readonly code: PayrollError | number;
  /** Enum variant name from `PayrollError`, if known. */
  readonly errorName?: string;
  /** Friendly user-facing message mapped from `code`. */
  readonly userMessage: string;
  /** Original raw error string/object from RPC simulation or submission. */
  readonly rawError?: unknown;

  constructor(code: PayrollError | number, rawError?: unknown) {
    const userMessage = getPayrollErrorMessage(code);
    super(userMessage);
    this.name = "StellopayContractError";
    this.code = code;
    this.errorName = getPayrollErrorName(code);
    this.userMessage = userMessage;
    this.rawError = rawError;
  }
}

/**
 * Converts a raw Soroban error into a {@link StellopayContractError} if it
 * contains a `Error(Contract, #n)` code; otherwise returns `null`.
 */
export function toStellopayContractError(
  error: unknown,
): StellopayContractError | null {
  if (error instanceof StellopayContractError) {
    return error;
  }
  const code = parseContractErrorCode(error);
  if (code === null) return null;
  return new StellopayContractError(code, error);
}

/**
 * Error thrown when a Soroban RPC simulation fails without matching a typed
 * `PayrollError` code (or when simulation yields no return value).
 */
export class SorobanSimulationError extends Error {
  /** Raw simulation error payload or message. */
  readonly rawError?: unknown;

  constructor(message: string, rawError?: unknown) {
    super(message);
    this.name = "SorobanSimulationError";
    this.rawError = rawError;
  }
}

/**
 * Error thrown when submitting or executing a Soroban transaction fails.
 */
export class SorobanTransactionError extends Error {
  /** Transaction status reported by RPC (`ERROR`, `FAILED`, etc.). */
  readonly status: string;
  /** Transaction hash, when returned by RPC. */
  readonly hash?: string;
  /** Raw RPC response or error detail. */
  readonly rawError?: unknown;

  constructor(
    message: string,
    status: string,
    hash?: string,
    rawError?: unknown,
  ) {
    super(message);
    this.name = "SorobanTransactionError";
    this.status = status;
    this.hash = hash;
    this.rawError = rawError;
  }
}

/**
 * Error thrown when polling `getTransaction` exceeds the configured attempt
 * limit before reaching `SUCCESS` or `FAILED`.
 */
export class SorobanPollTimeoutError extends Error {
  /** Transaction hash that was being polled. */
  readonly hash: string;
  /** Number of poll attempts completed before timing out. */
  readonly attempts: number;

  constructor(hash: string, attempts: number) {
    super(
      `Timed out waiting for transaction ${hash} after ${attempts} attempts.`,
    );
    this.name = "SorobanPollTimeoutError";
    this.hash = hash;
    this.attempts = attempts;
  }
}

/**
 * Error thrown when Soroban contract features are invoked without valid
 * per-network configuration.
 */
export class SorobanConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SorobanConfigError";
  }
}
