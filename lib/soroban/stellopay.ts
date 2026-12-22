/**
 * @file lib/soroban/stellopay.ts
 *
 * Typed read-only bindings and `ScVal` <-> TypeScript decoders for the
 * `stello_pay_contract` Soroban smart contract in `Stellopay/stellopay-core`.
 *
 * Conventions:
 * - `i128` token amounts remain `bigint` (no floating-point rounding).
 * - `u128` agreement IDs are decimal strings in TypeScript.
 * - `u64` / `Option<u64>` timestamps and durations are `number` / `number | null` (seconds).
 */

import { nativeToScVal, scValToNative, type xdr } from "@stellar/stellar-sdk";
import type { SorobanClient } from "./client";

/** Maximum unsigned 128-bit integer value (`2^128 - 1`). */
const MAX_U128 = (BigInt(1) << BigInt(128)) - BigInt(1);
/** Maximum unsigned 32-bit integer value (`2^32 - 1`). */
const MAX_U32 = 0xffff_ffff;
const DECIMAL_UINT_PATTERN = /^\d+$/;

/** Operating mode for a `stello_pay_contract` agreement. */
export type AgreementMode = "Escrow" | "Payroll";

/** Lifecycle state of a `stello_pay_contract` agreement. */
export type AgreementStatus =
  | "Created"
  | "Active"
  | "Paused"
  | "Cancelled"
  | "Completed"
  | "Disputed";

/** Dispute lifecycle state of a `stello_pay_contract` agreement. */
export type DisputeStatus = "None" | "Raised" | "Resolved";

const AGREEMENT_MODES: readonly AgreementMode[] = ["Escrow", "Payroll"];
const AGREEMENT_STATUSES: readonly AgreementStatus[] = [
  "Created",
  "Active",
  "Paused",
  "Cancelled",
  "Completed",
  "Disputed",
];
const DISPUTE_STATUSES: readonly DisputeStatus[] = [
  "None",
  "Raised",
  "Resolved",
];

/**
 * Decoded representation of `storage::Agreement` from `stello_pay_contract`.
 */
export interface Agreement {
  /** `u128` agreement identifier represented as a decimal string. */
  id: string;
  /** Employer Stellar address (`G...` or `C...`). */
  employer: string;
  /** Payment token contract address (`C...`). */
  token: string;
  /** Operating mode (`Escrow` or `Payroll`). */
  mode: AgreementMode;
  /** Current lifecycle status. */
  status: AgreementStatus;
  /** Total funded/configured amount (`i128`). */
  totalAmount: bigint;
  /** Cumulative paid amount (`i128`). */
  paidAmount: bigint;
  /** Creation Unix timestamp in seconds (`u64`). */
  createdAt: number;
  /** Activation Unix timestamp in seconds (`Option<u64>`). */
  activatedAt: number | null;
  /** Cancellation Unix timestamp in seconds (`Option<u64>`). */
  cancelledAt: number | null;
  /** Grace period duration in seconds (`u64`). */
  gracePeriodSeconds: number;
  /** Current dispute status. */
  disputeStatus: DisputeStatus;
  /** Dispute raised Unix timestamp in seconds (`Option<u64>`). */
  disputeRaisedAt: number | null;
  /** Time-based payout amount per period (`Option<i128>`). */
  amountPerPeriod: bigint | null;
  /** Time-based payout period duration in seconds (`Option<u64>`). */
  periodSeconds: number | null;
  /** Total number of time-based payout periods (`Option<u32>`). */
  numPeriods: number | null;
  /** Number of claimed time-based payout periods (`Option<u32>`). */
  claimedPeriods: number | null;
}

/**
 * Decoded representation of `storage::EmployeeInfo` from `stello_pay_contract`.
 */
export interface EmployeeInfo {
  /** Employee Stellar address. */
  address: string;
  /** Salary amount per payroll period (`i128`). */
  salaryPerPeriod: bigint;
  /** Unix timestamp in seconds when the employee was added (`u64`). */
  addedAt: number;
}

/**
 * Decoded representation of `storage::Milestone` from `stello_pay_contract`.
 */
export interface Milestone {
  /** Milestone index (`u32`). */
  id: number;
  /** Milestone payout amount (`i128`). */
  amount: bigint;
  /** Whether the milestone has been approved. */
  approved: boolean;
  /** Whether the milestone payout has been claimed. */
  claimed: boolean;
}

/**
 * Error thrown when an `ScVal` payload does not match the expected contract type.
 */
export class SorobanDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SorobanDecodeError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertBigInt(value: unknown, field: string): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number" && Number.isInteger(value)) {
    return BigInt(value);
  }
  throw new SorobanDecodeError(`Expected integer/bigint for "${field}".`);
}

function assertOptionalBigInt(value: unknown, field: string): bigint | null {
  if (value === null || value === undefined) {
    return null;
  }
  return assertBigInt(value, field);
}

function assertSeconds(value: unknown, field: string): number {
  const numeric =
    typeof value === "bigint"
      ? Number(value)
      : typeof value === "number"
        ? value
        : Number.NaN;
  if (!Number.isSafeInteger(numeric) || numeric < 0) {
    throw new SorobanDecodeError(
      `Expected non-negative safe integer seconds for "${field}".`,
    );
  }
  return numeric;
}

function assertOptionalSeconds(value: unknown, field: string): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return assertSeconds(value, field);
}

function assertU32(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new SorobanDecodeError(`Expected u32 integer for "${field}".`);
  }
  return value;
}

function assertOptionalU32(value: unknown, field: string): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return assertU32(value, field);
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new SorobanDecodeError(`Expected non-empty string for "${field}".`);
  }
  return value;
}

function assertBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new SorobanDecodeError(`Expected boolean for "${field}".`);
  }
  return value;
}

function parseEnumVariant<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  enumName: string,
): T {
  const candidate = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
  if (typeof candidate === "string" && (allowed as readonly string[]).includes(candidate)) {
    return candidate as T;
  }
  throw new SorobanDecodeError(
    `Invalid ${enumName} variant: ${String(candidate)}.`,
  );
}

function toStructRecord(val: xdr.ScVal, typeName: string): Record<string, unknown> {
  const native = scValToNative(val);
  if (!isRecord(native)) {
    throw new SorobanDecodeError(`Expected map/struct ScVal for ${typeName}.`);
  }
  return native;
}

/**
 * Encodes a `u128` agreement ID (decimal string or `bigint`) into an `ScVal`.
 *
 * @throws {RangeError} when `value` is negative, non-integer, or exceeds `2^128 - 1`.
 */
export function encodeU128(value: string | bigint): xdr.ScVal {
  let asBigInt: bigint;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!DECIMAL_UINT_PATTERN.test(trimmed)) {
      throw new RangeError(`Invalid u128 decimal string: "${value}".`);
    }
    asBigInt = BigInt(trimmed);
  } else {
    asBigInt = value;
  }

  if (asBigInt < BigInt(0) || asBigInt > MAX_U128) {
    throw new RangeError(`u128 value out of range: ${asBigInt.toString()}.`);
  }

  return nativeToScVal(asBigInt, { type: "u128" });
}

/**
 * Encodes a `u32` milestone ID into an `ScVal`.
 *
 * @throws {RangeError} when `value` is not an integer in `[0, 2^32 - 1]`.
 */
export function encodeU32(value: number): xdr.ScVal {
  if (!Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new RangeError(`u32 value out of range: ${value}.`);
  }
  return nativeToScVal(value, { type: "u32" });
}

/**
 * Decodes a `u128` `ScVal` to a decimal string.
 */
export function decodeU128(val: xdr.ScVal): string {
  const native = scValToNative(val);
  const asBigInt = assertBigInt(native, "u128");
  if (asBigInt < BigInt(0) || asBigInt > MAX_U128) {
    throw new SorobanDecodeError(`u128 value out of range: ${asBigInt.toString()}.`);
  }
  return asBigInt.toString(10);
}

/**
 * Decodes an `i128` `ScVal` to a `bigint`.
 */
export function decodeI128(val: xdr.ScVal): bigint {
  return assertBigInt(scValToNative(val), "i128");
}

/**
 * Decodes an `Option<i128>` `ScVal` to `bigint | null`.
 */
export function decodeOptionalI128(val: xdr.ScVal): bigint | null {
  if (val.type === "scvVoid") return null;
  return decodeI128(val);
}

/**
 * Decodes a `u64` `ScVal` representing Unix seconds or a duration to `number`.
 */
export function decodeU64Seconds(val: xdr.ScVal): number {
  return assertSeconds(scValToNative(val), "u64");
}

/**
 * Decodes an `Option<u64>` `ScVal` representing Unix seconds or a duration to
 * `number | null`.
 */
export function decodeOptionalU64Seconds(val: xdr.ScVal): number | null {
  if (val.type === "scvVoid") return null;
  return decodeU64Seconds(val);
}

/**
 * Decodes a `u32` `ScVal` to `number`.
 */
export function decodeU32(val: xdr.ScVal): number {
  return assertU32(scValToNative(val), "u32");
}

/**
 * Decodes an `Option<u32>` `ScVal` to `number | null`.
 */
export function decodeOptionalU32(val: xdr.ScVal): number | null {
  if (val.type === "scvVoid") return null;
  return decodeU32(val);
}

/**
 * Decodes a `bool` `ScVal` to `boolean`.
 */
export function decodeBool(val: xdr.ScVal): boolean {
  return assertBoolean(scValToNative(val), "bool");
}

/**
 * Decodes a `Vec<Address>` `ScVal` to `string[]`.
 */
export function decodeAddressVec(val: xdr.ScVal): string[] {
  const native = scValToNative(val);
  if (!Array.isArray(native)) {
    throw new SorobanDecodeError("Expected Vec<Address> ScVal.");
  }
  return native.map((item, index) =>
    assertString(item, `addresses[${index}]`),
  );
}

/**
 * Decodes a `storage::AgreementMode` enum `ScVal`.
 */
export function decodeAgreementMode(val: xdr.ScVal): AgreementMode {
  return parseEnumVariant(scValToNative(val), AGREEMENT_MODES, "AgreementMode");
}

/**
 * Decodes a `storage::AgreementStatus` enum `ScVal`.
 */
export function decodeAgreementStatus(val: xdr.ScVal): AgreementStatus {
  return parseEnumVariant(
    scValToNative(val),
    AGREEMENT_STATUSES,
    "AgreementStatus",
  );
}

/**
 * Decodes a `storage::DisputeStatus` enum `ScVal`.
 */
export function decodeDisputeStatus(val: xdr.ScVal): DisputeStatus {
  return parseEnumVariant(scValToNative(val), DISPUTE_STATUSES, "DisputeStatus");
}

/**
 * Decodes a `storage::Agreement` struct `ScVal` into a typed {@link Agreement}.
 */
export function decodeAgreement(val: xdr.ScVal): Agreement {
  const record = toStructRecord(val, "Agreement");
  const idBigInt = assertBigInt(record.id, "id");
  if (idBigInt < BigInt(0) || idBigInt > MAX_U128) {
    throw new SorobanDecodeError(`Agreement id out of u128 range: ${idBigInt.toString()}.`);
  }

  return {
    id: idBigInt.toString(10),
    employer: assertString(record.employer, "employer"),
    token: assertString(record.token, "token"),
    mode: parseEnumVariant(record.mode, AGREEMENT_MODES, "AgreementMode"),
    status: parseEnumVariant(record.status, AGREEMENT_STATUSES, "AgreementStatus"),
    totalAmount: assertBigInt(record.total_amount, "total_amount"),
    paidAmount: assertBigInt(record.paid_amount, "paid_amount"),
    createdAt: assertSeconds(record.created_at, "created_at"),
    activatedAt: assertOptionalSeconds(record.activated_at, "activated_at"),
    cancelledAt: assertOptionalSeconds(record.cancelled_at, "cancelled_at"),
    gracePeriodSeconds: assertSeconds(
      record.grace_period_seconds,
      "grace_period_seconds",
    ),
    disputeStatus: parseEnumVariant(
      record.dispute_status,
      DISPUTE_STATUSES,
      "DisputeStatus",
    ),
    disputeRaisedAt: assertOptionalSeconds(
      record.dispute_raised_at,
      "dispute_raised_at",
    ),
    amountPerPeriod: assertOptionalBigInt(
      record.amount_per_period,
      "amount_per_period",
    ),
    periodSeconds: assertOptionalSeconds(record.period_seconds, "period_seconds"),
    numPeriods: assertOptionalU32(record.num_periods, "num_periods"),
    claimedPeriods: assertOptionalU32(record.claimed_periods, "claimed_periods"),
  };
}

/**
 * Decodes an `Option<Agreement>` `ScVal` into `Agreement | null`.
 */
export function decodeOptionalAgreement(val: xdr.ScVal): Agreement | null {
  if (val.type === "scvVoid") return null;
  return decodeAgreement(val);
}

/**
 * Decodes a `storage::EmployeeInfo` struct `ScVal` into a typed {@link EmployeeInfo}.
 */
export function decodeEmployeeInfo(val: xdr.ScVal): EmployeeInfo {
  const record = toStructRecord(val, "EmployeeInfo");
  return {
    address: assertString(record.address, "address"),
    salaryPerPeriod: assertBigInt(record.salary_per_period, "salary_per_period"),
    addedAt: assertSeconds(record.added_at, "added_at"),
  };
}

/**
 * Decodes a `storage::Milestone` struct `ScVal` into a typed {@link Milestone}.
 */
export function decodeMilestone(val: xdr.ScVal): Milestone {
  const record = toStructRecord(val, "Milestone");
  return {
    id: assertU32(record.id, "id"),
    amount: assertBigInt(record.amount, "amount"),
    approved: assertBoolean(record.approved, "approved"),
    claimed: assertBoolean(record.claimed, "claimed"),
  };
}

/**
 * Decodes an `Option<Milestone>` `ScVal` into `Milestone | null`.
 */
export function decodeOptionalMilestone(val: xdr.ScVal): Milestone | null {
  if (val.type === "scvVoid") return null;
  return decodeMilestone(val);
}

/**
 * Calls `get_agreement(agreement_id)` via simulation.
 * Returns the decoded {@link Agreement}, or `null` if not found.
 */
export function getAgreement(
  client: SorobanClient,
  agreementId: string | bigint,
  signal?: AbortSignal,
): Promise<Agreement | null> {
  return client.simulateRead("get_agreement", [encodeU128(agreementId)], {
    decode: decodeOptionalAgreement,
    signal,
  });
}

/**
 * Calls `get_agreement_employees(agreement_id)` via simulation.
 * Returns the list of employee Stellar addresses registered on the agreement.
 */
export function getAgreementEmployees(
  client: SorobanClient,
  agreementId: string | bigint,
  signal?: AbortSignal,
): Promise<string[]> {
  return client.simulateRead(
    "get_agreement_employees",
    [encodeU128(agreementId)],
    {
      decode: decodeAddressVec,
      signal,
    },
  );
}

/**
 * Calls `get_milestone_count(agreement_id)` via simulation.
 * Returns the number of milestones attached to the agreement.
 */
export function getMilestoneCount(
  client: SorobanClient,
  agreementId: string | bigint,
  signal?: AbortSignal,
): Promise<number> {
  return client.simulateRead("get_milestone_count", [encodeU128(agreementId)], {
    decode: decodeU32,
    signal,
  });
}

/**
 * Calls `get_milestone(agreement_id, milestone_id)` via simulation.
 * Returns the decoded {@link Milestone}, or `null` if not found.
 */
export function getMilestone(
  client: SorobanClient,
  agreementId: string | bigint,
  milestoneId: number,
  signal?: AbortSignal,
): Promise<Milestone | null> {
  return client.simulateRead(
    "get_milestone",
    [encodeU128(agreementId), encodeU32(milestoneId)],
    {
      decode: decodeOptionalMilestone,
      signal,
    },
  );
}

/**
 * Calls `get_dispute_status(agreement_id)` via simulation.
 * Returns the agreement's {@link DisputeStatus}.
 */
export function getDisputeStatus(
  client: SorobanClient,
  agreementId: string | bigint,
  signal?: AbortSignal,
): Promise<DisputeStatus> {
  return client.simulateRead("get_dispute_status", [encodeU128(agreementId)], {
    decode: decodeDisputeStatus,
    signal,
  });
}

/**
 * Calls `is_emergency_paused()` via simulation.
 * Returns `true` when the payroll contract is emergency-paused.
 */
export function isEmergencyPaused(
  client: SorobanClient,
  signal?: AbortSignal,
): Promise<boolean> {
  return client.simulateRead("is_emergency_paused", [], {
    decode: decodeBool,
    signal,
  });
}
