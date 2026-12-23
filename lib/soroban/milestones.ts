import {
  bytesToBase64,
  encodeScValAddress,
  encodeScValVec,
  SCVAL_TYPE,
  XdrWriter,
  bytesToAccountAddress,
  bytesToContractAddress,
  type ScVal,
} from "./scval";
import { readContract, invokeContract, type InvokeContractResult } from "./rpc";
import { getSorobanRpcUrl } from "./config";

export type MilestoneStatus =
  | "Pending"
  | "Approved"
  | "Rejected"
  | "Expired"
  | "Claimed";

export interface Milestone {
  id: number;
  amount: bigint;
  approved: boolean;
  claimed: boolean;
  rejected: boolean;
  expired: boolean;
  rejectionReason: string | null;
  status: MilestoneStatus;
}

export interface MilestoneAgreement {
  id: string;
  employer: string;
  contributor: string;
  token: string;
  status: "Created" | "Active" | "Paused" | "Completed" | "Cancelled" | "Disputed";
  mode: "Escrow" | "Payroll";
  totalAmount: bigint;
  paidAmount: bigint;
  gracePeriodSeconds: number;
}

function encodeI128(value: bigint): string {
  if (value < -(BigInt(1) << BigInt(127)) || value >= (BigInt(1) << BigInt(127))) {
    throw new RangeError("i128 value is out of range.");
  }
  const signed = BigInt.asUintN(128, value);
  const hi = BigInt.asIntN(64, signed >> BigInt(64));
  const lo = signed & ((BigInt(1) << BigInt(64)) - BigInt(1));
  return bytesToBase64(
    new XdrWriter()
      .writeU32(SCVAL_TYPE.I128)
      .writeI64(hi)
      .writeU64(lo)
      .toUint8Array(),
  );
}

function encodeU32(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new RangeError("u32 value is out of range.");
  }
  return bytesToBase64(
    new XdrWriter().writeU32(SCVAL_TYPE.U32).writeU32(value).toUint8Array(),
  );
}

function encodeU128(value: string | bigint): string {
  const normalized = typeof value === "bigint" ? value : BigInt(value);
  if (normalized < BigInt(0) || normalized >= (BigInt(1) << BigInt(128))) {
    throw new RangeError("u128 value is out of range.");
  }
  const hi = (normalized >> BigInt(64)) & ((BigInt(1) << BigInt(64)) - BigInt(1));
  const lo = normalized & ((BigInt(1) << BigInt(64)) - BigInt(1));
  return bytesToBase64(
    new XdrWriter()
      .writeU32(SCVAL_TYPE.U128)
      .writeU64(hi)
      .writeU64(lo)
      .toUint8Array(),
  );
}

function scValAddress(value: string): string {
  return bytesToBase64(encodeScValAddress(value));
}

function base64Bytes(value: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = value.replace(/=+$/, "");
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error("Invalid base64 input.");
    buffer = (buffer << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

function encodeScValVecOfI128(values: readonly bigint[]): string {
  return bytesToBase64(
    encodeScValVec(values.map((value) => base64Bytes(encodeI128(value)))),
  );
}

function nativeRecord(scVal: ScVal): Record<string, unknown> | null {
  if (scVal.type !== "map") return null;
  const record: Record<string, unknown> = {};
  for (const [key, value] of scVal.value) {
    if (key.type === "symbol" || key.type === "string") {
      record[key.value] = scValNative(value);
    }
  }
  return record;
}

function scValNative(scVal: ScVal): unknown {
  if (scVal.type === "map") {
    return nativeRecord(scVal);
  }
  if (scVal.type === "vec") {
    return scVal.value.map(scValNative);
  }
  if (scVal.type === "address") {
    const bytes = scVal.value.key;
    return scVal.value.type === "contract"
      ? bytesToContractAddress(bytes)
      : bytesToAccountAddress(bytes);
  }
  if (scVal.type === "bool") return scVal.value;
  if (scVal.type === "u32" || scVal.type === "i32") return scVal.value;
  if (scVal.type === "u64" || scVal.type === "i64" || scVal.type === "u128" || scVal.type === "i128") {
    return scVal.value;
  }
  if (scVal.type === "symbol" || scVal.type === "string") return scVal.value;
  return null;
}

function recordValue(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined) return record[key];
  }
  return undefined;
}

function bigintValue(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  throw new Error("Invalid integer in contract response.");
}

function numberValue(value: unknown): number {
  const result = bigintValue(value);
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Integer overflow.");
  return Number(result);
}

function enumValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record[0] === "string") return record[0];
  }
  return "Unknown";
}

export async function getMilestoneAgreement(
  networkId: string,
  contractId: string,
  agreementId: string,
): Promise<MilestoneAgreement | null> {
  const result = await readContract({
    contractId,
    functionName: "get_agreement",
    args: [encodeU128(agreementId)],
    networkId,
  });
  if (result.type === "void") return null;
  const record =
    result.type === "vec" && result.value.length === 1
      ? nativeRecord(result.value[0])
      : nativeRecord(result);
  if (!record) return null;
  const employerValue = recordValue(record, "employer");
  const contributorValue = recordValue(record, "contributor", "employee");
  const tokenValue = recordValue(record, "token");
  const statusValue = recordValue(record, "status");
  const modeValue = recordValue(record, "mode");
  const idValue = recordValue(record, "id");
  if (
    typeof employerValue !== "string" ||
    typeof contributorValue !== "string" ||
    typeof tokenValue !== "string"
  ) {
    return null;
  }
  return {
    id: idValue === undefined ? agreementId : String(idValue),
    employer: employerValue,
    contributor: contributorValue,
    token: tokenValue,
    status: parseAgreementStatus(statusValue),
    mode: parseAgreementMode(modeValue),
    totalAmount: bigintValue(recordValue(record, "total_amount", "totalAmount")),
    paidAmount: bigintValue(recordValue(record, "paid_amount", "paidAmount")),
    gracePeriodSeconds: numberValue(recordValue(record, "grace_period_seconds", "gracePeriodSeconds")),
  };
}

function parseAgreementStatus(value: unknown): MilestoneAgreement["status"] {
  const status = enumValue(value);
  if (status === "Created" || status === "Active" || status === "Paused" ||
      status === "Completed" || status === "Cancelled" || status === "Disputed") {
    return status;
  }
  const normalized = status.toLowerCase();
  if (normalized === "created") return "Created";
  if (normalized === "active") return "Active";
  if (normalized === "paused") return "Paused";
  if (normalized === "completed") return "Completed";
  if (normalized === "cancelled" || normalized === "canceled") return "Cancelled";
  if (normalized === "disputed") return "Disputed";
  return "Created";
}

function parseAgreementMode(value: unknown): MilestoneAgreement["mode"] {
  const mode = enumValue(value).toLowerCase();
  return mode === "payroll" ? "Payroll" : "Escrow";
}

export async function getMilestoneCount(
  networkId: string,
  contractId: string,
  agreementId: string,
): Promise<number> {
  const result = await readContract({
    contractId,
    functionName: "get_milestone_count",
    args: [encodeU128(agreementId)],
    networkId,
  });
  return result.type === "u32" ? result.value : Number(scValNative(result));
}

export async function getMilestone(
  networkId: string,
  contractId: string,
  agreementId: string,
  milestoneId: number,
): Promise<Milestone | null> {
  const result = await readContract({
    contractId,
    functionName: "get_milestone",
    args: [encodeU128(agreementId), encodeU32(milestoneId)],
    networkId,
  });
  if (result.type === "void") return null;
  const record = result.type === "vec" && result.value.length === 1
    ? nativeRecord(result.value[0])
    : nativeRecord(result);
  if (!record) return null;
  const id = numberValue(recordValue(record, "id"));
  const amount = bigintValue(recordValue(record, "amount"));
  const approved = Boolean(recordValue(record, "approved"));
  const claimed = Boolean(recordValue(record, "claimed"));
  const rejected = Boolean(recordValue(record, "rejected"));
  const expired = Boolean(recordValue(record, "expired"));
  const rejectionReasonValue = recordValue(record, "rejection_reason", "rejectionReason");
  const rejectionReason =
    typeof rejectionReasonValue === "string" ? rejectionReasonValue : null;
  const status: MilestoneStatus = claimed
    ? "Claimed"
    : rejected
      ? "Rejected"
      : expired
        ? "Expired"
        : approved
          ? "Approved"
          : "Pending";
  return { id, amount, approved, claimed, rejected, expired, rejectionReason, status };
}

function invoke(
  networkId: string,
  contractId: string,
  sourceAddress: string,
  signTransaction: InvokeContractParams["signTransaction"],
  functionName: string,
  args: readonly string[],
) {
  return invokeContract({
    contractId,
    functionName,
    args: [...args],
    caller: sourceAddress,
    networkId,
    rpcUrl: getSorobanRpcUrl(networkId),
    signTransaction,
  });
}

type InvokeContractParams = Parameters<typeof invokeContract>[0];

export async function createMilestoneAgreement(
  params: {
    networkId: string;
    contractId: string;
    sourceAddress: string;
    signTransaction: InvokeContractParams["signTransaction"];
    contributor: string;
    token: string;
    milestones: readonly bigint[];
  },
): Promise<InvokeContractResult> {
  if (params.sourceAddress.trim().toUpperCase() === params.contributor.trim().toUpperCase()) {
    throw new Error("Employer and contributor must be different addresses.");
  }
  if (params.milestones.length === 0) {
    throw new Error("At least one milestone is required.");
  }
  if (params.milestones.some((amount) => amount <= BigInt(0))) {
    throw new Error("Milestone amount must be greater than zero.");
  }
  return invoke(
    params.networkId,
    params.contractId,
    params.sourceAddress,
    params.signTransaction,
    "create_milestone_agreement",
    [
      scValAddress(params.sourceAddress),
      scValAddress(params.contributor),
      scValAddress(params.token),
      encodeScValVecOfI128(params.milestones),
    ],
  );
}

export function fundMilestoneAgreement(params: {
  networkId: string;
  contractId: string;
  sourceAddress: string;
  signTransaction: InvokeContractParams["signTransaction"];
  agreementId: string;
  amount: bigint;
}): Promise<InvokeContractResult> {
  if (params.amount <= BigInt(0)) throw new Error("Funding amount must be greater than zero.");
  return invoke(params.networkId, params.contractId, params.sourceAddress, params.signTransaction,
    "fund_milestone_agreement", [encodeU128(params.agreementId), encodeI128(params.amount)]);
}

export function addMilestone(params: {
  networkId: string;
  contractId: string;
  sourceAddress: string;
  signTransaction: InvokeContractParams["signTransaction"];
  agreementId: string;
  amount: bigint;
}): Promise<InvokeContractResult> {
  if (params.amount <= BigInt(0)) throw new Error("Milestone amount must be greater than zero.");
  return invoke(params.networkId, params.contractId, params.sourceAddress, params.signTransaction,
    "add_milestone", [encodeU128(params.agreementId), encodeI128(params.amount)]);
}

export function approveMilestone(params: {
  networkId: string;
  contractId: string;
  sourceAddress: string;
  signTransaction: InvokeContractParams["signTransaction"];
  agreementId: string;
  milestoneId: number;
}): Promise<InvokeContractResult> {
  return invoke(params.networkId, params.contractId, params.sourceAddress, params.signTransaction,
    "approve_milestone", [encodeU128(params.agreementId), encodeU32(params.milestoneId)]);
}

export function rejectMilestone(params: {
  networkId: string;
  contractId: string;
  sourceAddress: string;
  signTransaction: InvokeContractParams["signTransaction"];
  agreementId: string;
  milestoneId: number;
  reason: string;
}): Promise<InvokeContractResult> {
  if (!params.reason.trim()) throw new Error("A rejection reason is required.");
  return invoke(params.networkId, params.contractId, params.sourceAddress, params.signTransaction,
    "reject_milestone", [
      encodeU128(params.agreementId),
      encodeU32(params.milestoneId),
      bytesToBase64(new XdrWriter().writeU32(SCVAL_TYPE.STRING).writeString(params.reason.trim()).toUint8Array()),
    ]);
}

export function claimMilestone(params: {
  networkId: string;
  contractId: string;
  sourceAddress: string;
  signTransaction: InvokeContractParams["signTransaction"];
  agreementId: string;
  milestoneId: number;
}): Promise<InvokeContractResult> {
  return invoke(params.networkId, params.contractId, params.sourceAddress, params.signTransaction,
    "claim_milestone", [encodeU128(params.agreementId), encodeU32(params.milestoneId)]);
}

export function batchClaimMilestones(params: {
  networkId: string;
  contractId: string;
  sourceAddress: string;
  signTransaction: InvokeContractParams["signTransaction"];
  agreementId: string;
  milestoneIds: readonly number[];
}): Promise<InvokeContractResult> {
  if (params.milestoneIds.length === 0) throw new Error("Select at least one approved milestone.");
  return invoke(params.networkId, params.contractId, params.sourceAddress, params.signTransaction,
    "batch_claim_milestones", [
      encodeU128(params.agreementId),
      bytesToBase64(
        encodeScValVec(params.milestoneIds.map((id) => base64Bytes(encodeU32(id)))),
      ),
    ]);
}
