/**
 * Minimal Soroban JSON-RPC client.
 *
 * Only the RPC methods required by the RBAC integration are exposed:
 * `simulateTransaction`, `sendTransaction`, `getTransaction`, `getEvents`,
 * and `getLatestLedger`. Requests and responses are validated at the boundary
 * so malformed node output never leaks into contract callers.
 */

import { signFreighterTransaction } from "@/lib/stellar/freighter";
import {
  getNetworkPassphrase,
  getSorobanHorizonUrl,
  getSorobanRpcUrl,
} from "@/lib/soroban/config";
import {
  XdrWriter,
  accountAddressToBytes,
  base64ToBytes,
  bytesToBase64,
  contractAddressToBytes,
  decodeScValFromReader,
  encodeScValAddress,
  type ScVal,
  XdrReader,
} from "@/lib/soroban/scval";

export const SOROBAN_REQUEST_TIMEOUT_MS = 15_000;
export const SOROBAN_BASE_FEE = 100;

// A well-known valid StrKey account (32 zero bytes) used as the simulation
// source when a read-only query is made before a wallet is connected.
export const DUMMY_SOURCE_ADDRESS =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export class SorobanRpcError extends Error {
  readonly code: "network" | "http" | "rpc" | "invalid_response" | "config";

  constructor(
    message: string,
    code: SorobanRpcError["code"],
  ) {
    super(message);
    this.name = "SorobanRpcError";
    this.code = code;
  }
}

export interface ContractCallParams {
  contractId: string;
  functionName: string;
  /** Base64-encoded ScVal arguments, in contract parameter order. */
  args: string[];
  sourceAddress?: string;
  networkId?: string;
  rpcUrl?: string;
}

export interface InvokeContractParams extends ContractCallParams {
  caller: string;
  signTransaction?: (
    transactionXdr: string,
    networkPassphrase: string,
    address?: string,
  ) => Promise<string>;
}

export interface InvokeContractResult {
  hash: string;
  status: "SUCCESS" | "FAILED" | "PENDING" | "DUPLICATE";
}

interface JsonRpcResponse<T> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

export interface SimulateTransactionResult {
  auth?: string[];
  retval?: string;
  xdr?: string;
}

export interface SimulateTransactionResponse {
  error?: string;
  results?: SimulateTransactionResult[];
  transactionData?: string;
  minResourceFee?: string;
  latestLedger?: number;
  events?: unknown[];
}

export interface RawSorobanEvent {
  type?: string;
  ledger?: number;
  ledgerClosedAt?: string;
  contractId?: string;
  id?: string;
  pagingToken?: string;
  inSuccessfulContractCall?: boolean;
  topic?: string[];
  value?: string;
}

export interface GetEventsResponse {
  events: RawSorobanEvent[];
  cursor?: string;
  latestLedger?: number;
}

export async function rpcCall<T>(
  method: string,
  params: Record<string, unknown>,
  rpcUrl?: string,
  networkId?: string,
): Promise<T> {
  const url = rpcUrl ?? getSorobanRpcUrl(networkId ?? "stellar");
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    SOROBAN_REQUEST_TIMEOUT_MS,
  );

  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method,
          params,
        }),
        cache: "no-store",
        signal: controller.signal,
      });
    } catch (error) {
      throw new SorobanRpcError(
        error instanceof Error && error.name === "AbortError"
          ? "Soroban RPC request timed out."
          : "Unable to reach Soroban RPC.",
        "network",
      );
    }

    if (!response.ok) {
      throw new SorobanRpcError(
        `Soroban RPC returned HTTP ${response.status}.`,
        "http",
      );
    }

    let payload: JsonRpcResponse<T>;
    try {
      payload = (await response.json()) as JsonRpcResponse<T>;
    } catch {
      throw new SorobanRpcError(
        "Soroban RPC returned invalid JSON.",
        "invalid_response",
      );
    }

    if (payload.error) {
      throw new SorobanRpcError(
        payload.error.message || `Soroban RPC method ${method} failed.`,
        "rpc",
      );
    }

    if (payload.result === undefined) {
      throw new SorobanRpcError(
        `Soroban RPC method ${method} returned no result.`,
        "invalid_response",
      );
    }

    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

function appendContractAddress(writer: XdrWriter, contractId: string): void {
  const bytes = contractAddressToBytes(contractId);
  writer.writeU32(1); // SC_ADDRESS_TYPE_CONTRACT
  writer.writeFixed(bytes);
}

export interface BuildInvokeTransactionParams {
  contractId: string;
  functionName: string;
  args: string[];
  sourceAddress: string;
  sequence: bigint;
  fee?: number;
  sorobanData?: Uint8Array;
}

/**
 * Builds a base64 `TransactionEnvelope` (V1) containing a single
 * `invokeHostFunction` operation. Exported for unit tests and for the
 * simulate/assemble/sign pipeline below.
 */
export function buildInvokeTransactionXdr(
  params: BuildInvokeTransactionParams,
): string {
  const sourceBytes = accountAddressToBytes(params.sourceAddress);
  const writer = new XdrWriter();

  // TransactionEnvelope union discriminant: ENVELOPE_TYPE_TX = 2.
  writer.writeU32(2);

  // TransactionV1Envelope -> Transaction.
  // MuxedAccount union: KEY_TYPE_ED25519 = 0.
  writer.writeU32(0);
  writer.writeFixed(sourceBytes);
  writer.writeU32(params.fee ?? SOROBAN_BASE_FEE);
  writer.writeI64(params.sequence);
  // Preconditions: PRECOND_NONE = 0.
  writer.writeU32(0);
  // Memo: MEMO_NONE = 0.
  writer.writeU32(0);

  // Operations vector (1 operation).
  writer.writeU32(1);
  // Operation.sourceAccount: optional pointer absent.
  writer.writeU32(0);
  // OperationBody union: INVOKE_HOST_FUNCTION = 24.
  writer.writeU32(24);

  // InvokeHostFunctionOp -> HostFunction.
  // HostFunctionType: INVOKE_CONTRACT = 0.
  writer.writeU32(0);
  // InvokeContractArgs: contract address, function symbol, args vector.
  appendContractAddress(writer, params.contractId);
  writer.writeString(params.functionName);
  writer.writeU32(params.args.length);
  for (const arg of params.args) {
    writer.writeBytes(base64ToBytes(arg));
  }
  // InvokeHostFunctionOp.auth vector (empty before simulation).
  writer.writeU32(0);

  // TransactionExt.
  if (params.sorobanData) {
    writer.writeU32(1); // TransactionExt v1: SorobanTransactionData
    writer.writeBytes(params.sorobanData);
  } else {
    writer.writeU32(0);
  }

  // TransactionV1Envelope.signatures (empty).
  writer.writeU32(0);

  return bytesToBase64(writer.toUint8Array());
}

/**
 * Merges simulation-provided Soroban transaction data + auth entries into the
 * transaction ext. The RPC returns `SorobanTransactionData` with ext v0; when
 * auth entries are present we swap the leading discriminant/void for ext v1
 * containing the auth vector while preserving resources + resourceFee bytes.
 */
export function applySorobanDataAndAuth(
  transactionDataBase64: string | undefined,
  authBase64: string[] | undefined,
): Uint8Array | undefined {
  if (!transactionDataBase64) return undefined;
  const raw = base64ToBytes(transactionDataBase64);
  const auth = authBase64 ?? [];
  if (auth.length === 0) return raw;

  const reader = new XdrReader(raw);
  const extVersion = reader.readU32();
  if (extVersion !== 0) {
    // Already assembled with auth data (or an unknown newer ext); keep as-is.
    return raw;
  }

  const writer = new XdrWriter();
  writer.writeU32(1);
  writer.writeU32(auth.length);
  for (const entry of auth) {
    writer.writeBytes(base64ToBytes(entry));
  }
  writer.writeBytes(raw.slice(4));
  return writer.toUint8Array();
}

export async function simulateTransaction(
  transactionXdr: string,
  rpcUrl?: string,
  networkId?: string,
): Promise<SimulateTransactionResponse> {
  return rpcCall<SimulateTransactionResponse>(
    "simulateTransaction",
    { transaction: transactionXdr },
    rpcUrl,
    networkId,
  );
}

async function getAccountSequence(
  address: string,
  networkId: string,
): Promise<bigint> {
  const baseUrl = getSorobanHorizonUrl(networkId);
  const response = await fetch(
    `${baseUrl}/accounts/${encodeURIComponent(address)}`,
    {
      headers: { Accept: "application/json" },
      cache: "no-store",
    },
  );
  if (!response.ok) {
    throw new SorobanRpcError(
      `Unable to load account ${address} from Horizon (${response.status}).`,
      response.status === 404 ? "invalid_response" : "http",
    );
  }
  const body = (await response.json()) as { sequence?: string };
  if (!body.sequence || !/^\d+$/.test(body.sequence)) {
    throw new SorobanRpcError(
      "Horizon returned an invalid account sequence.",
      "invalid_response",
    );
  }
  return BigInt(body.sequence);
}

export async function readContract(
  params: ContractCallParams,
): Promise<ScVal> {
  const sourceAddress = params.sourceAddress ?? DUMMY_SOURCE_ADDRESS;
  const networkId = params.networkId ?? "stellar";
  const envelopeXdr = buildInvokeTransactionXdr({
    contractId: params.contractId,
    functionName: params.functionName,
    args: params.args,
    sourceAddress,
    sequence: 0n,
  });

  const simulation = await simulateTransaction(
    envelopeXdr,
    params.rpcUrl,
    networkId,
  );

  if (simulation.error) {
    throw new SorobanRpcError(simulation.error, "rpc");
  }

  const retval = simulation.results?.[0]?.retval;
  if (!retval) {
    throw new SorobanRpcError(
      "simulateTransaction returned no return value.",
      "invalid_response",
    );
  }

  return decodeScValFromReader(new XdrReader(base64ToBytes(retval)));
}

export async function waitForTransaction(
  hash: string,
  rpcUrl?: string,
  networkId?: string,
  attempts = 12,
  delayMs = 1_000,
): Promise<"SUCCESS" | "FAILED" | "NOT_FOUND"> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const result = await rpcCall<{ status?: string }>(
      "getTransaction",
      { hash },
      rpcUrl,
      networkId,
    );
    if (result.status === "SUCCESS") return "SUCCESS";
    if (result.status === "FAILED") return "FAILED";
    if (attempt < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return "NOT_FOUND";
}

export async function invokeContract(
  params: InvokeContractParams,
): Promise<InvokeContractResult> {
  const networkId = params.networkId ?? "stellar";
  const rpcUrl = params.rpcUrl ?? getSorobanRpcUrl(networkId);
  const sequence = await getAccountSequence(params.caller, networkId);
  const signer = params.signTransaction ?? signFreighterTransaction;

  const unsignedEnvelope = buildInvokeTransactionXdr({
    contractId: params.contractId,
    functionName: params.functionName,
    args: params.args,
    sourceAddress: params.caller,
    sequence: sequence + 1n,
  });

  const simulation = await simulateTransaction(
    unsignedEnvelope,
    rpcUrl,
    networkId,
  );
  if (simulation.error) {
    throw new SorobanRpcError(simulation.error, "rpc");
  }

  const sorobanData = applySorobanDataAndAuth(
    simulation.transactionData,
    simulation.results?.[0]?.auth,
  );
  const resourceFee = BigInt(simulation.minResourceFee ?? "0");
  const totalFee = BigInt(SOROBAN_BASE_FEE) + resourceFee;

  const assembledEnvelope = buildInvokeTransactionXdr({
    contractId: params.contractId,
    functionName: params.functionName,
    args: params.args,
    sourceAddress: params.caller,
    sequence: sequence + 1n,
    fee: Number(totalFee > 0xffffffffn ? 0xffffffffn : totalFee),
    sorobanData,
  });

  const passphrase = getNetworkPassphrase(networkId);
  const signedEnvelope = await signer(
    assembledEnvelope,
    passphrase,
    params.caller,
  );

  const sent = await rpcCall<{
    hash?: string;
    status?: string;
    errorResultXdr?: string;
  }>("sendTransaction", { transaction: signedEnvelope }, rpcUrl, networkId);

  if (!sent.hash) {
    throw new SorobanRpcError(
      "sendTransaction returned no transaction hash.",
      "invalid_response",
    );
  }

  const sendStatus = sent.status;
  if (sendStatus === "ERROR") {
    throw new SorobanRpcError(
      `Transaction submission failed${sent.errorResultXdr ? `: ${sent.errorResultXdr}` : "."}`,
      "rpc",
    );
  }
  if (sendStatus === "DUPLICATE") {
    return { hash: sent.hash, status: "DUPLICATE" };
  }

  const finalStatus = await waitForTransaction(
    sent.hash,
    rpcUrl,
    networkId,
  );
  if (finalStatus === "FAILED") {
    throw new SorobanRpcError("Transaction failed on-chain.", "rpc");
  }
  if (finalStatus === "NOT_FOUND") {
    return { hash: sent.hash, status: "PENDING" };
  }
  return { hash: sent.hash, status: "SUCCESS" };
}

export interface GetEventsParams {
  contractId: string;
  topics?: string[];
  startLedger?: number;
  cursor?: string;
  limit?: number;
  networkId?: string;
  rpcUrl?: string;
}

export async function getLatestLedger(
  rpcUrl?: string,
  networkId?: string,
): Promise<number> {
  const result = await rpcCall<{ sequence?: number; id?: string }>(
    "getLatestLedger",
    {},
    rpcUrl,
    networkId,
  );
  if (typeof result.sequence !== "number") {
    throw new SorobanRpcError(
      "getLatestLedger returned no sequence.",
      "invalid_response",
    );
  }
  return result.sequence;
}

export async function getEvents(
  params: GetEventsParams,
): Promise<GetEventsResponse> {
  const payload: Record<string, unknown> = {
    filters: [
      {
        type: "contract",
        contractIds: [params.contractId],
        ...(params.topics ? { topics: params.topics } : {}),
      },
    ],
    pagination: {
      ...(params.cursor ? { cursor: params.cursor } : {}),
      limit: params.limit ?? 1000,
    },
  };
  if (!params.cursor && params.startLedger !== undefined) {
    payload.startLedger = params.startLedger;
  }

  const result = await rpcCall<GetEventsResponse>(
    "getEvents",
    payload,
    params.rpcUrl,
    params.networkId,
  );
  return {
    events: Array.isArray(result.events) ? result.events : [],
    cursor: result.cursor,
    latestLedger: result.latestLedger,
  };
}

// Re-exported convenience for callers that build ScVal base64 directly.
export { encodeScValAddress };
