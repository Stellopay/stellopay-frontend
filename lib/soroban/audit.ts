/**
 * Minimal, self-contained Soroban bindings and decoders for the lifecycle
 * audit trail kept by `stello_pay_contract` (`src/audit.rs` in
 * Stellopay/stellopay-core).
 *
 * The contract stores append-only `LifecycleAuditEntry` values and exposes:
 * - `get_audit_entry_count() -> u64`
 * - `get_audit_entry(id: u64) -> Option<LifecycleAuditEntry>`
 * - `get_audit_entries_by_employer(employer, start_id, limit) -> EmployerAuditPage`
 * - `get_audit_retention() -> u64` (0 means unlimited)
 *
 * This module intentionally keeps its transport small so it can coexist with
 * the fuller `lib/soroban/client.ts` + contract bindings layer.
 */

import type {
  AuditEvent,
  AuditEventSeverity,
  AuditEventType,
} from "@/types/audit";

export type LifecycleAuditEventName =
  | "AgreementCreated"
  | "AgreementActivated"
  | "AgreementCancelled"
  | "DisputeRaised"
  | "DisputeResolved"
  | "MultisigConfigChanged"
  | "ArbiterSet";

export const LIFECYCLE_AUDIT_EVENTS: readonly LifecycleAuditEventName[] = [
  "AgreementCreated",
  "AgreementActivated",
  "AgreementCancelled",
  "DisputeRaised",
  "DisputeResolved",
  "MultisigConfigChanged",
  "ArbiterSet",
] as const;

export interface LifecycleAuditEntry {
  id: number;
  /** Unix timestamp in seconds (contract ledger timestamp). */
  timestamp: number;
  actor: string;
  event: LifecycleAuditEventName;
  /** u128 agreement id as a decimal string. */
  agreementId: string;
  subject: string | null;
  amount: bigint | null;
  externalLogId: number | null;
}

export interface EmployerAuditPage {
  entries: LifecycleAuditEntry[];
  nextStartId: number | null;
}

export type SorobanAuditErrorCode = "config" | "rpc" | "decode" | "network";

export class SorobanAuditError extends Error {
  readonly code: SorobanAuditErrorCode;
  readonly details?: string;

  constructor(
    code: SorobanAuditErrorCode,
    message: string,
    details?: string,
  ) {
    super(message);
    this.name = "SorobanAuditError";
    this.code = code;
    this.details = details;
  }
}

export type SorobanNetworkId = "stellar" | "testnet" | "futurenet";

const DEFAULT_RPC_URLS: Record<SorobanNetworkId, string> = {
  stellar: "https://soroban-rpc.mainnet.stellar.gateway.fm",
  testnet: "https://soroban-testnet.stellar.org",
  futurenet: "https://rpc-futurenet.stellar.org",
};

function normalizeNetworkId(networkId: string | undefined): SorobanNetworkId {
  if (networkId === "stellar" || networkId === "testnet" || networkId === "futurenet") {
    return networkId;
  }
  return "testnet";
}

function readEnv(name: string): string | undefined {
  if (typeof process === "undefined") return undefined;
  const value = process.env[name];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Resolves the Soroban RPC URL for a wallet network id. Supports both the
 * `NEXT_PUBLIC_SOROBAN_RPC_URL_<NET>` and `NEXT_PUBLIC_SOROBAN_RPC_<NET>`
 * environment conventions.
 */
export function getSorobanAuditRpcUrl(networkId: string): string {
  const network = normalizeNetworkId(networkId);
  if (network === "stellar") {
    return (
      readEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET") ??
      readEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_STELLAR") ??
      readEnv("NEXT_PUBLIC_SOROBAN_RPC_MAINNET") ??
      DEFAULT_RPC_URLS.stellar
    );
  }
  if (network === "futurenet") {
    return (
      readEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_FUTURENET") ??
      readEnv("NEXT_PUBLIC_SOROBAN_RPC_FUTURENET") ??
      DEFAULT_RPC_URLS.futurenet
    );
  }
  return (
    readEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET") ??
    readEnv("NEXT_PUBLIC_SOROBAN_RPC_TESTNET") ??
    DEFAULT_RPC_URLS.testnet
  );
}

/**
 * Resolves the stello_pay_contract id for a network, or undefined when it is
 * not configured. `null` from `getSorobanAuditConfig` means on-chain features
 * are unavailable on that network.
 */
export function getStelloPayAuditContractId(networkId: string): string | undefined {
  const network = normalizeNetworkId(networkId);
  if (network === "stellar") {
    return (
      readEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_MAINNET") ??
      readEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_STELLAR") ??
      readEnv("NEXT_PUBLIC_STELLO_PAY_CONTRACT_MAINNET")
    );
  }
  if (network === "futurenet") {
    return (
      readEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_FUTURENET") ??
      readEnv("NEXT_PUBLIC_STELLO_PAY_CONTRACT_FUTURENET")
    );
  }
  return (
    readEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_TESTNET") ??
    readEnv("NEXT_PUBLIC_STELLO_PAY_CONTRACT_TESTNET")
  );
}

export interface SorobanAuditConfig {
  rpcUrl: string;
  contractId: string;
}

export function getSorobanAuditConfig(networkId: string): SorobanAuditConfig | null {
  const contractId = getStelloPayAuditContractId(networkId);
  if (!contractId) return null;
  return {
    rpcUrl: getSorobanAuditRpcUrl(networkId),
    contractId,
  };
}

export interface SorobanAuditCallRequest {
  contractId: string;
  method: string;
  args: readonly unknown[];
  networkId: string;
}

export interface SorobanAuditRpcClient {
  simulate<T = unknown>(request: SorobanAuditCallRequest): Promise<T>;
}

function serializeRpcArg(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serializeRpcArg);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = serializeRpcArg(v);
    }
    return out;
  }
  return value;
}

/**
 * Default minimal JSON-RPC client. Uses a single `simulateTransaction`
 * request per read call and unwraps `retval` when present.
 */
export function createSorobanAuditRpcClient(
  fetcher: typeof fetch = fetch,
): SorobanAuditRpcClient {
  return {
    async simulate<T = unknown>(request: SorobanAuditCallRequest): Promise<T> {
      const rpcUrl = getSorobanAuditRpcUrl(request.networkId);
      let response: Response;
      try {
        response = await fetcher(rpcUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "simulateTransaction",
            params: {
              contractId: request.contractId,
              method: request.method,
              args: request.args.map(serializeRpcArg),
            },
          }),
        });
      } catch (error) {
        throw new SorobanAuditError(
          "network",
          "Unable to reach the Soroban RPC endpoint.",
          error instanceof Error ? error.message : undefined,
        );
      }

      if (!response.ok) {
        throw new SorobanAuditError(
          "rpc",
          `Soroban RPC request failed with status ${response.status}.`,
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new SorobanAuditError("rpc", "Soroban RPC returned invalid JSON.");
      }

      if (isRecord(payload) && payload.error) {
        const errorObj = isRecord(payload.error) ? payload.error : {};
        const message =
          typeof errorObj.message === "string"
            ? errorObj.message
            : "Soroban RPC returned an error.";
        throw new SorobanAuditError("rpc", message);
      }

      if (!isRecord(payload)) {
        throw new SorobanAuditError("rpc", "Soroban RPC returned an unexpected response.");
      }

      let result: unknown = payload.result;
      if (isRecord(result) && "retval" in result) {
        result = result.retval;
      }
      return result as T;
    },
  };
}

// ---------------------------------------------------------------------------
// ScVal JSON decoders
// ---------------------------------------------------------------------------

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeError(message: string, details?: string): SorobanAuditError {
  return new SorobanAuditError("decode", message, details);
}

function decodeMapKey(value: unknown): string {
  if (typeof value === "string") return value;
  if (isRecord(value)) {
    if (typeof value.symbol === "string") return value.symbol;
    if (typeof value.string === "string") return value.string;
    const decoded = decodeScVal(value);
    if (typeof decoded === "string") return decoded;
    if (typeof decoded === "number" || typeof decoded === "bigint") {
      return String(decoded);
    }
  }
  return String(value);
}

function parseMapEntries(input: unknown): UnknownRecord {
  const result: UnknownRecord = {};
  if (Array.isArray(input)) {
    for (const item of input) {
      if (Array.isArray(item) && item.length >= 2) {
        result[decodeMapKey(item[0])] = decodeScVal(item[1]);
      } else if (isRecord(item) && "key" in item) {
        const rawValue = "val" in item ? item.val : item.value;
        result[decodeMapKey(item.key)] = decodeScVal(rawValue);
      }
    }
    return result;
  }
  if (isRecord(input)) {
    for (const [key, value] of Object.entries(input)) {
      result[key] = decodeScVal(value);
    }
  }
  return result;
}

function decodeAddress(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (isRecord(value)) {
    for (const key of [
      "accountId",
      "account_id",
      "address",
      "contractId",
      "contract_id",
      "strkey",
      "value",
    ]) {
      if (typeof value[key] === "string") {
        return (value[key] as string).trim();
      }
    }
  }
  return String(value ?? "").trim();
}

function decodeSymbolValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (isRecord(value)) {
    if (typeof value.symbol === "string") return value.symbol;
    if (typeof value.value === "string") return value.value;
  }
  return String(value ?? "");
}

function toBigIntValue(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw decodeError(`Invalid integer for ${field}.`, String(value));
    }
    return BigInt(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      throw decodeError(`Invalid integer for ${field}.`, value);
    }
    return BigInt(trimmed);
  }
  if (isRecord(value)) {
    for (const key of ["u64", "u32", "i64", "u128", "i128", "value"]) {
      if (key in value) return toBigIntValue(value[key], field);
    }
  }
  throw decodeError(`Invalid integer for ${field}.`, String(value));
}

function toSafeNumber(value: unknown, field: string): number {
  const big = toBigIntValue(value, field);
  if (big < BigInt(0) || big > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw decodeError(`Value for ${field} is out of safe integer range.`, big.toString());
  }
  return Number(big);
}

/**
 * Generic decoder for the JSON ScVal representation returned by Soroban RPC
 * simulations. It also passes through already-decoded native values so
 * fixtures and tests can use either representation.
 */
export function decodeScVal(value: unknown): unknown {
  if (
    value === null ||
    value === undefined ||
    typeof value === "bigint" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(decodeScVal);
  }

  if (!isRecord(value)) return value;

  if ("map" in value) return parseMapEntries(value.map);
  if ("vec" in value) {
    const vec = value.vec;
    if (Array.isArray(vec)) return vec.map(decodeScVal);
    if (vec === null || vec === undefined) return [];
    return [decodeScVal(vec)];
  }
  if ("u64" in value) return toSafeNumber(value.u64, "u64");
  if ("u32" in value) return toSafeNumber(value.u32, "u32");
  if ("i64" in value) return Number(toBigIntValue(value.i64, "i64"));
  if ("u128" in value) return toBigIntValue(value.u128, "u128").toString();
  if ("i128" in value) return toBigIntValue(value.i128, "i128");
  if ("symbol" in value) return decodeSymbolValue(value.symbol);
  if ("string" in value) return String(value.string ?? "");
  if ("bytes" in value) return String(value.bytes ?? "");
  if ("address" in value) return decodeAddress(value.address);
  if ("bool" in value) return Boolean(value.bool);
  if ("void" in value) return null;
  if ("option" in value) {
    return value.option === null || value.option === undefined
      ? null
      : decodeScVal(value.option);
  }
  if ("some" in value) return decodeScVal(value.some);
  if ("value" in value && Object.keys(value).length === 1) {
    return decodeScVal(value.value);
  }

  const out: UnknownRecord = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = decodeScVal(child);
  }
  return out;
}

function asRecord(value: unknown, label: string): UnknownRecord {
  if (!isRecord(value)) {
    throw decodeError(`Expected ${label} to decode to a struct.`);
  }
  return value;
}

function readField(record: UnknownRecord, ...names: string[]): unknown {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(record, name)) {
      return record[name];
    }
  }
  return undefined;
}

const EVENT_NAME_LOOKUP = new Map<string, LifecycleAuditEventName>(
  LIFECYCLE_AUDIT_EVENTS.map((name) => [name.toLowerCase(), name]),
);

function normalizeLifecycleEventName(raw: unknown): LifecycleAuditEventName {
  let decoded = decodeScVal(raw);
  if (Array.isArray(decoded)) {
    decoded = decoded[0];
  }
  if (isRecord(decoded)) {
    if (typeof decoded.name === "string") decoded = decoded.name;
    else if (typeof decoded.tag === "string") decoded = decoded.tag;
    else if (typeof decoded.variant === "string") decoded = decoded.variant;
    else if (typeof decoded.value === "string") decoded = decoded.value;
    else {
      const keys = Object.keys(decoded);
      if (keys.length === 1) decoded = keys[0];
    }
  }
  if (typeof decoded !== "string") {
    throw decodeError("Invalid lifecycle audit event variant.", String(decoded));
  }
  const normalized = decoded.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  const matched = EVENT_NAME_LOOKUP.get(normalized);
  if (!matched) {
    throw decodeError(`Unknown lifecycle audit event variant "${decoded}".`);
  }
  return matched;
}

function decodeOptionalAddress(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const decoded = decodeScVal(value);
  if (decoded === null || decoded === undefined) return null;
  if (isRecord(decoded) && Object.keys(decoded).length === 0) return null;
  const address = decodeAddress(decoded);
  return address.length > 0 ? address : null;
}

function decodeOptionalU64(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const decoded = decodeScVal(value);
  if (decoded === null || decoded === undefined) return null;
  if (isRecord(decoded) && Object.keys(decoded).length === 0) return null;
  return toSafeNumber(decoded, "external_log_id");
}

function decodeOptionalI128(value: unknown): bigint | null {
  if (value === null || value === undefined) return null;
  const decoded = decodeScVal(value);
  if (decoded === null || decoded === undefined) return null;
  if (isRecord(decoded) && Object.keys(decoded).length === 0) return null;
  return toBigIntValue(decoded, "amount");
}

function decodeRequiredU64(value: unknown, field: string): number {
  if (value === null || value === undefined) {
    throw decodeError(`Missing required field "${field}".`);
  }
  return toSafeNumber(decodeScVal(value), field);
}

function decodeRequiredAddress(value: unknown, field: string): string {
  if (value === null || value === undefined) {
    throw decodeError(`Missing required field "${field}".`);
  }
  const decoded = decodeScVal(value);
  const address = decodeAddress(decoded);
  if (!address) throw decodeError(`Invalid address for "${field}".`);
  return address;
}

function decodeRequiredU128(value: unknown, field: string): string {
  if (value === null || value === undefined) {
    throw decodeError(`Missing required field "${field}".`);
  }
  const decoded = decodeScVal(value);
  return toBigIntValue(decoded, field).toString();
}

/**
 * Decodes a `LifecycleAuditEntry` ScVal (or already-decoded struct).
 */
export function decodeLifecycleAuditEntry(raw: unknown): LifecycleAuditEntry {
  const decoded = decodeScVal(raw);
  const record = asRecord(decoded, "LifecycleAuditEntry");
  const id = decodeRequiredU64(readField(record, "id"), "id");
  const timestamp = decodeRequiredU64(
    readField(record, "timestamp"),
    "timestamp",
  );
  const actor = decodeRequiredAddress(readField(record, "actor"), "actor");
  const event = normalizeLifecycleEventName(readField(record, "event"));
  const agreementId = decodeRequiredU128(
    readField(record, "agreement_id", "agreementId"),
    "agreement_id",
  );
  const subject = decodeOptionalAddress(readField(record, "subject"));
  const amount = decodeOptionalI128(readField(record, "amount"));
  const externalLogId = decodeOptionalU64(
    readField(record, "external_log_id", "externalLogId"),
  );

  return {
    id,
    timestamp,
    actor,
    event,
    agreementId,
    subject,
    amount,
    externalLogId,
  };
}

/**
 * Decodes an `Option<LifecycleAuditEntry>` result from `get_audit_entry`.
 */
export function decodeOptionLifecycleAuditEntry(
  raw: unknown,
): LifecycleAuditEntry | null {
  const decoded = decodeScVal(raw);
  if (decoded === null || decoded === undefined) return null;
  if (isRecord(decoded) && Object.keys(decoded).length === 0) return null;
  return decodeLifecycleAuditEntry(decoded);
}

/**
 * Decodes the `EmployerAuditPage` returned by
 * `get_audit_entries_by_employer`.
 */
export function decodeEmployerAuditPage(raw: unknown): EmployerAuditPage {
  const decoded = decodeScVal(raw);
  const record = asRecord(decoded, "EmployerAuditPage");
  const entriesRaw = readField(record, "entries");
  if (!Array.isArray(entriesRaw)) {
    throw decodeError('Missing or invalid "entries" field in EmployerAuditPage.');
  }
  const entries = entriesRaw.map(decodeLifecycleAuditEntry);
  const nextRaw = readField(record, "next_start_id", "nextStartId");
  const nextStartId =
    nextRaw === null || nextRaw === undefined
      ? null
      : toSafeNumber(decodeScVal(nextRaw), "next_start_id");
  return { entries, nextStartId };
}

/**
 * Decodes a `u64` scalar (e.g. `get_audit_entry_count` or `get_audit_retention`).
 */
export function decodeU64Result(raw: unknown, field = "u64"): number {
  const decoded = decodeScVal(raw);
  if (decoded === null || decoded === undefined) {
    throw decodeError(`Missing ${field} result.`);
  }
  if (isRecord(decoded)) {
    const nested = readField(decoded, "value", field);
    if (nested !== undefined) return toSafeNumber(decodeScVal(nested), field);
  }
  return toSafeNumber(decoded, field);
}

// ---------------------------------------------------------------------------
// Contract bindings
// ---------------------------------------------------------------------------

export interface AuditCallOptions {
  networkId?: string;
  contractId?: string;
  client?: SorobanAuditRpcClient;
  fetcher?: typeof fetch;
}

function unwrapSimulationResult(value: unknown): unknown {
  if (isRecord(value)) {
    if ("retval" in value) return value.retval;
    if (
      "result" in value &&
      !("map" in value) &&
      !("vec" in value) &&
      !("u64" in value) &&
      !("u32" in value) &&
      !("i128" in value) &&
      !("u128" in value)
    ) {
      return value.result;
    }
  }
  return value;
}

async function simulateAuditCall(
  method: string,
  args: readonly unknown[],
  options: AuditCallOptions,
): Promise<unknown> {
  const networkId = options.networkId ?? "testnet";
  const configuredContractId =
    options.contractId ?? getSorobanAuditConfig(networkId)?.contractId;

  if (!configuredContractId && !options.client) {
    throw new SorobanAuditError(
      "config",
      "On-chain audit trail is not configured for this network.",
    );
  }

  const contractId = configuredContractId ?? "stello_pay_contract";
  const client =
    options.client ?? createSorobanAuditRpcClient(options.fetcher ?? fetch);

  try {
    const response = await client.simulate({
      contractId,
      method,
      args,
      networkId,
    });
    return unwrapSimulationResult(response);
  } catch (error) {
    if (error instanceof SorobanAuditError) throw error;
    throw new SorobanAuditError(
      "rpc",
      error instanceof Error ? error.message : "Soroban audit call failed.",
    );
  }
}

export async function getAuditEntryCount(
  options: AuditCallOptions = {},
): Promise<number> {
  const raw = await simulateAuditCall("get_audit_entry_count", [], options);
  return decodeU64Result(raw, "audit_entry_count");
}

export async function getAuditEntry(
  auditId: number,
  options: AuditCallOptions = {},
): Promise<LifecycleAuditEntry | null> {
  if (!Number.isInteger(auditId) || auditId < 0) {
    throw new SorobanAuditError(
      "config",
      "auditId must be a non-negative integer.",
    );
  }
  const raw = await simulateAuditCall("get_audit_entry", [auditId], options);
  return decodeOptionLifecycleAuditEntry(raw);
}

export interface GetAuditEntriesByEmployerParams extends AuditCallOptions {
  employer: string;
  /** First audit id to scan; 0 and 1 both start from the beginning. */
  startId?: number;
  /** Maximum matching entries to return. */
  limit?: number;
}

export async function getAuditEntriesByEmployer(
  params: GetAuditEntriesByEmployerParams,
): Promise<EmployerAuditPage>;
export async function getAuditEntriesByEmployer(
  employer: string,
  startId?: number,
  limit?: number,
  options?: AuditCallOptions,
): Promise<EmployerAuditPage>;
export async function getAuditEntriesByEmployer(
  paramsOrEmployer: GetAuditEntriesByEmployerParams | string,
  startIdArg?: number,
  limitArg?: number,
  optionsArg: AuditCallOptions = {},
): Promise<EmployerAuditPage> {
  const params: GetAuditEntriesByEmployerParams =
    typeof paramsOrEmployer === "string"
      ? {
          ...optionsArg,
          employer: paramsOrEmployer,
          startId: startIdArg,
          limit: limitArg,
        }
      : paramsOrEmployer;
  const employer = params.employer?.trim();
  if (!employer) {
    throw new SorobanAuditError(
      "config",
      "An employer address is required to load on-chain audit entries.",
    );
  }
  const startId = params.startId ?? 1;
  const limit = params.limit ?? 20;
  if (!Number.isInteger(startId) || startId < 0) {
    throw new SorobanAuditError(
      "config",
      "startId must be a non-negative integer.",
    );
  }
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new SorobanAuditError("config", "limit must be a positive integer.");
  }

  const raw = await simulateAuditCall(
    "get_audit_entries_by_employer",
    [employer, startId, limit],
    params,
  );
  return decodeEmployerAuditPage(raw);
}

export async function getAuditRetention(
  options: AuditCallOptions = {},
): Promise<number> {
  const raw = await simulateAuditCall("get_audit_retention", [], options);
  return decodeU64Result(raw, "audit_retention");
}

// ---------------------------------------------------------------------------
// Mapping to the shared AuditEvent shape
// ---------------------------------------------------------------------------

export const LIFECYCLE_EVENT_TO_AUDIT_TYPE: Record<
  LifecycleAuditEventName,
  AuditEventType
> = {
  AgreementCreated: "agreement_created",
  AgreementActivated: "agreement_activated",
  AgreementCancelled: "agreement_cancelled",
  DisputeRaised: "dispute_raised",
  DisputeResolved: "dispute_resolved",
  MultisigConfigChanged: "multisig_config_changed",
  ArbiterSet: "arbiter_set",
};

export const LIFECYCLE_EVENT_LABELS: Record<LifecycleAuditEventName, string> = {
  AgreementCreated: "Agreement Created",
  AgreementActivated: "Agreement Activated",
  AgreementCancelled: "Agreement Cancelled",
  DisputeRaised: "Dispute Raised",
  DisputeResolved: "Dispute Resolved",
  MultisigConfigChanged: "Multisig Config Changed",
  ArbiterSet: "Arbiter Set",
};

const LIFECYCLE_EVENT_SEVERITY: Record<
  LifecycleAuditEventName,
  AuditEventSeverity
> = {
  AgreementCreated: "info",
  AgreementActivated: "info",
  AgreementCancelled: "warning",
  DisputeRaised: "warning",
  DisputeResolved: "info",
  MultisigConfigChanged: "info",
  ArbiterSet: "info",
};

function summarizeLifecycleEntry(entry: LifecycleAuditEntry): string {
  const hasAgreement = entry.agreementId !== "0";
  const agreementRef = `agreement #${entry.agreementId}`;
  switch (entry.event) {
    case "AgreementCreated":
      return hasAgreement
        ? `Agreement #${entry.agreementId} created`
        : LIFECYCLE_EVENT_LABELS.AgreementCreated;
    case "AgreementActivated":
      return hasAgreement
        ? `Agreement #${entry.agreementId} activated`
        : LIFECYCLE_EVENT_LABELS.AgreementActivated;
    case "AgreementCancelled":
      return hasAgreement
        ? `Agreement #${entry.agreementId} cancelled`
        : LIFECYCLE_EVENT_LABELS.AgreementCancelled;
    case "DisputeRaised":
      return hasAgreement
        ? `Dispute raised on ${agreementRef}`
        : LIFECYCLE_EVENT_LABELS.DisputeRaised;
    case "DisputeResolved":
      return hasAgreement
        ? `Dispute resolved on ${agreementRef}`
        : LIFECYCLE_EVENT_LABELS.DisputeResolved;
    case "MultisigConfigChanged":
      return LIFECYCLE_EVENT_LABELS.MultisigConfigChanged;
    case "ArbiterSet":
      return entry.subject
        ? `${LIFECYCLE_EVENT_LABELS.ArbiterSet} to ${entry.subject}`
        : LIFECYCLE_EVENT_LABELS.ArbiterSet;
  }
}

/**
 * Maps a decoded on-chain `LifecycleAuditEntry` into the shared `AuditEvent`
 * shape used by the audit tab, filters and CSV exporter.
 */
export function mapLifecycleEntryToAuditEvent(
  entry: LifecycleAuditEntry,
): AuditEvent {
  const details: Record<string, string | number | boolean | null | undefined> = {
    chainEntryId: entry.id,
    agreementId: entry.agreementId,
    actor: entry.actor,
    event: entry.event,
  };
  if (entry.subject) details.subject = entry.subject;
  if (entry.amount !== null) details.amount = entry.amount.toString();
  if (entry.externalLogId !== null) details.externalLogId = entry.externalLogId;

  return {
    id: `chain-${entry.id}`,
    timestamp: new Date(entry.timestamp * 1000).toISOString(),
    type: LIFECYCLE_EVENT_TO_AUDIT_TYPE[entry.event],
    summary: summarizeLifecycleEntry(entry),
    severity: LIFECYCLE_EVENT_SEVERITY[entry.event],
    details,
    source: "chain",
    agreementId: entry.agreementId,
  };
}

export function mapLifecycleEntriesToAuditEvents(
  entries: readonly LifecycleAuditEntry[],
): AuditEvent[] {
  return entries.map(mapLifecycleEntryToAuditEvent);
}
