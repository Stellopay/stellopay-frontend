/**
 * Minimal Soroban RPC client helpers for stello_pay_contract interactions.
 * @file lib/soroban/client.ts
 *
 * Kept intentionally small and self-contained under lib/soroban/ so it merges
 * cleanly with the full Soroban RPC client + contract bindings PR.
 * Thin wrapper around `@stellar/stellar-sdk`'s `rpc.Server` providing:
 * - `simulateRead`: read-only contract simulation using a throwaway source account
 * - `invokeContract`: prepare → sign (Freighter) → send → poll with backoff
 *
 * Both operations support `AbortSignal` and translate Soroban contract error
 * codes (`Error(Contract, #n)`) into {@link StellopayContractError}.
 */

export type SorobanNetworkId = "stellar" | "testnet" | "futurenet";
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  Networks,
  nativeToScVal,
  rpc,
  scValToNative,
  type xdr,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import type { Network } from "@/types/wallet";
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import { isLoopbackHttpUrl, type SorobanConfig } from "./config";
import {
  SorobanPollTimeoutError,
  SorobanSimulationError,
  SorobanTransactionError,
  toStellopayContractError,
} from "./errors";

export const SOROBAN_RPC_URLS: Record<SorobanNetworkId, string> = {
  stellar:
    process.env.NEXT_PUBLIC_SOROBAN_RPC_MAINNET ??
    "https://soroban-rpc.mainnet.stellar.gateway.fm",
  testnet:
    process.env.NEXT_PUBLIC_SOROBAN_RPC_TESTNET ??
    "https://soroban-testnet.stellar.org",
  futurenet:
    process.env.NEXT_PUBLIC_SOROBAN_RPC_FUTURENET ??
    "https://rpc-futurenet.stellar.org",
};
/**
 * Valid Ed25519 zero public key used as the throwaway source account for
 * read-only `simulateTransaction` calls. Never signs or submits transactions.
 */
export const SIMULATION_SOURCE_ACCOUNT =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export const STELLO_PAY_CONTRACT_IDS: Record<SorobanNetworkId, string> = {
  stellar: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_MAINNET ?? "",
  testnet: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_TESTNET ?? "",
  futurenet: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_FUTURENET ?? "",
};
/** Default transaction timeout window in seconds. */
export const DEFAULT_TX_TIMEOUT_SECONDS = 30;
/** Default initial delay between `getTransaction` poll attempts (ms). */
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
/** Default maximum backoff delay between `getTransaction` poll attempts (ms). */
export const DEFAULT_MAX_POLL_DELAY_MS = 8_000;
/** Default maximum number of `getTransaction` poll attempts. */
export const DEFAULT_MAX_POLL_ATTEMPTS = 10;

export type PayrollErrorCode =
  | "DisputeAlreadyRaised"
  | "NotParty"
  | "NotArbiter"
  | "InvalidPayout"
  | "ActiveDispute"
  | "MultisigRequired"
  | "UnknownContractError";
/** Options for constructing a {@link SorobanClient}. */
export interface SorobanClientOptions {
  /** Optional injected `rpc.Server` instance (primarily for unit tests). */
  server?: rpc.Server;
  /** Default timeout (seconds) attached to built transactions. */
  defaultTimeoutSeconds?: number;
  /** Default initial polling interval (ms) for {@link SorobanClient.invokeContract}. */
  defaultPollIntervalMs?: number;
  /** Default maximum backoff delay (ms) between poll attempts. */
  defaultMaxPollDelayMs?: number;
  /** Default maximum number of poll attempts before throwing {@link SorobanPollTimeoutError}. */
  defaultMaxPollAttempts?: number;
export interface SorobanConfig {
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
  startLedger: number;
}

export class SorobanContractError extends Error {
  readonly code: PayrollErrorCode;
  readonly details?: string;
/** Options passed to {@link SorobanClient.simulateRead}. */
export interface SimulateReadOptions<T> {
  /** Optional decoder converting the returned `ScVal` into `T`. */
  decode?: (val: xdr.ScVal) => T;
  /** Optional `AbortSignal` to cancel waiting for simulation. */
  signal?: AbortSignal;
}

  constructor(code: PayrollErrorCode, message: string, details?: string) {
export class SorobanConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SorobanContractError";
    this.code = code;
    this.details = details;
/** Options passed to {@link SorobanClient.invokeContract}. */
export interface InvokeContractOptions<T = unknown> {
  /** Public Stellar G-address of the signing account. */
  source: string;
  /** Contract function name to invoke. */
  method: string;
  /** Encoded contract call arguments. */
  args?: xdr.ScVal[];
  /** Optional `AbortSignal` to cancel prepare/sign/send/poll. */
  signal?: AbortSignal;
  /** Optional decoder applied to the transaction's `returnValue` `ScVal`. */
  decode?: (val: xdr.ScVal) => T;
  /** Initial delay between `getTransaction` polls (ms). */
  pollIntervalMs?: number;
  /** Maximum backoff delay between `getTransaction` polls (ms). */
  maxPollDelayMs?: number;
  /** Maximum number of `getTransaction` poll attempts. */
  maxPollAttempts?: number;
  /** Transaction validity timeout in seconds. */
  timeoutSeconds?: number;
}

/** Result returned when {@link SorobanClient.invokeContract} confirms on-chain. */
export interface InvokeContractResult<T> {
  /** Confirmed transaction hash. */
  hash: string;
  /** Ledger sequence in which the transaction succeeded. */
  ledger: number;
  /** Always `"SUCCESS"` on resolved promises. */
  status: "SUCCESS";
  /** Decoded return value, or `undefined` if the contract returned void/none. */
  result: T | undefined;
  /** Raw successful RPC response for advanced callers. */
  rawResponse: rpc.Api.GetSuccessfulTransactionResponse;
}

/**
 * Typed client interface returned by {@link createSorobanClient}.
 */
export interface SorobanClient {
  /** Network and contract configuration backing this client. */
  readonly config: SorobanConfig;
  /** Underlying `@stellar/stellar-sdk` RPC server instance. */
  readonly server: rpc.Server;
  /**
   * Simulates a read-only contract invocation and decodes its return value.
   *
   * @throws {StellopayContractError} when the contract rejects with `Error(Contract, #n)`.
   * @throws {SorobanSimulationError} when simulation fails or returns no value.
   * @throws {DOMException} with `name === "AbortError"` when `signal` aborts.
   */
  simulateRead<T = unknown>(
    method: string,
    args?: xdr.ScVal[],
    options?: SimulateReadOptions<T>,
  ): Promise<T>;
  /**
   * Prepares, signs via Freighter, submits, and polls a state-changing
   * contract invocation until it reaches `SUCCESS` or `FAILED`.
   *
   * @throws {StellopayContractError} when simulation/execution hits a `PayrollError`.
   * @throws {SorobanSimulationError} when `prepareTransaction` fails.
   * @throws {SorobanTransactionError} when `sendTransaction` errors or ledger status is `FAILED`.
   * @throws {SorobanPollTimeoutError} when polling exhausts `maxPollAttempts`.
   * @throws {DOMException} with `name === "AbortError"` when `signal` aborts.
   */
  invokeContract<T = unknown>(
    options: InvokeContractOptions<T>,
  ): Promise<InvokeContractResult<T>>;
}

function createAbortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
    this.name = "SorobanConfigurationError";
  }
}

export interface ContractCallRequest {
  contractId: string;
  method: string;
  args: readonly unknown[];
  caller?: string;
  networkId: SorobanNetworkId;
function networkSettings(network: Network): {
  contractId: string | undefined;
  rpcUrl: string;
  networkPassphrase: string;
} {
  switch (network.id) {
    case "stellar":
      return {
        contractId: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_STELLAR,
        rpcUrl:
          process.env.NEXT_PUBLIC_STELLAR_RPC_URL_STELLAR ??
          "https://soroban-rpc.stellar.org",
        networkPassphrase: network.passphrase ?? Networks.PUBLIC,
      };
    case "testnet":
      return {
        contractId: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_TESTNET,
        rpcUrl:
          process.env.NEXT_PUBLIC_STELLAR_RPC_URL_TESTNET ??
          "https://soroban-testnet.stellar.org",
        networkPassphrase: network.passphrase ?? Networks.TESTNET,
      };
    case "futurenet":
      return {
        contractId: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_FUTURENET,
        rpcUrl:
          process.env.NEXT_PUBLIC_STELLAR_RPC_URL_FUTURENET ??
          "https://rpc-futurenet.stellar.org",
        networkPassphrase:
          network.passphrase ?? "Test SDF Future Network ; October 2022",
      };
    default:
      throw new SorobanConfigurationError(
        `Soroban claims are not configured for the ${network.name} network.`,
      );
  }
}

export interface ContractCallResult<T = unknown> {
  result: T;
  txHash?: string;
}

export interface SorobanEvent {
  ledger: number;
  pagingToken?: string;
  topic: string[];
  value: unknown;
}

export interface GetEventsRequest {
  networkId: SorobanNetworkId;
  contractId: string;
  /** Topic filters: each entry matches one topic position (alternatives within the entry). */
  topics?: string[][];
  startLedger?: number;
  cursor?: string;
  limit?: number;
}

export interface GetEventsResponse {
  events: SorobanEvent[];
  latestLedger: number;
  oldestLedger?: number;
  cursor?: string;
}

export interface SorobanClient {
  simulate<T = unknown>(
    request: ContractCallRequest,
  ): Promise<ContractCallResult<T>>;
  invoke<T = unknown>(
    request: ContractCallRequest,
  ): Promise<ContractCallResult<T>>;
  getEvents(request: GetEventsRequest): Promise<GetEventsResponse>;
  getLatestLedger(networkId: SorobanNetworkId): Promise<number>;
}

export function getSorobanRpcUrl(networkId: string): string {
  if (networkId in SOROBAN_RPC_URLS) {
    return SOROBAN_RPC_URLS[networkId as SorobanNetworkId];
  }
  return SOROBAN_RPC_URLS.testnet;
}

export function getStelloPayContractId(networkId: string): string {
  if (networkId in STELLO_PAY_CONTRACT_IDS) {
    return STELLO_PAY_CONTRACT_IDS[networkId as SorobanNetworkId];
  }
  return STELLO_PAY_CONTRACT_IDS.testnet;
}

const KNOWN_PAYROLL_ERRORS: Record<PayrollErrorCode, string> = {
  DisputeAlreadyRaised: "A dispute has already been raised for this agreement.",
  NotParty: "Only the employer or contributor on this agreement can perform this action.",
  NotArbiter: "Only the configured arbiter can resolve this dispute.",
  InvalidPayout:
    "InvalidPayout: pay_employee + refund_employer must equal the remaining escrow balance.",
  ActiveDispute: "This agreement currently has an active dispute.",
  MultisigRequired:
    "Multisig approval is required to resolve this dispute. Submit and track it in the Approvals queue.",
  UnknownContractError: "Soroban contract call failed.",
};

/**
 * Maps a raw Soroban RPC or contract simulation error into a typed SorobanContractError.
 */
export function parseSorobanContractError(error: unknown): SorobanContractError {
  if (error instanceof SorobanContractError) {
    return error;
  }

  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Soroban contract call failed.";

  const codes: PayrollErrorCode[] = [
    "DisputeAlreadyRaised",
    "NotParty",
    "NotArbiter",
    "InvalidPayout",
    "ActiveDispute",
    "MultisigRequired",
  ];

  for (const code of codes) {
    if (rawMessage.includes(code)) {
      return new SorobanContractError(
        code,
        rawMessage.includes(":") ? rawMessage : KNOWN_PAYROLL_ERRORS[code],
        rawMessage,
      );
/** Resolves after `ms`, rejecting immediately when `signal` aborts. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
  }

  if (
    /multisig|resolve_dispute_multisig|multi-?sig/i.test(rawMessage)
  ) {
    return new SorobanContractError(
      "MultisigRequired",
      KNOWN_PAYROLL_ERRORS.MultisigRequired,
      rawMessage,
export function getSorobanConfig(network: Network): SorobanConfig {
  const settings = networkSettings(network);
  if (!settings.contractId?.trim()) {
    throw new SorobanConfigurationError(
      `Set NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_${network.id.toUpperCase()} to enable claims on ${network.name}.`,
    );
  }

  return new SorobanContractError(
    "UnknownContractError",
    rawMessage || KNOWN_PAYROLL_ERRORS.UnknownContractError,
    rawMessage,
  );
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Default JSON-RPC Soroban client.
 * Wraps an arbitrary promise so it rejects with `AbortError` as soon as
 * `signal` fires (the underlying SDK promise cannot always be cancelled
 * natively).
 */
function raceWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
  const configuredStartLedger = process.env.NEXT_PUBLIC_STELLO_START_LEDGER;
  const startLedger = configuredStartLedger
    ? Number(configuredStartLedger)
    : 1;
  if (!Number.isSafeInteger(startLedger) || startLedger < 1) {
    throw new SorobanConfigurationError(
      "NEXT_PUBLIC_STELLO_START_LEDGER must be a positive ledger number.",
    );
  });
}

function extractErrorDetail(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === "object") {
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

/**
 * Creates a {@link SorobanClient} bound to a single network and deployed
 * `stello_pay_contract` instance.
 */
export function createSorobanClient(
  fetcher: typeof fetch = fetch,
  config: SorobanConfig,
  options: SorobanClientOptions = {},
): SorobanClient {
  const sendRpc = async <T>(
    rpcMethod: "simulateTransaction" | "sendTransaction",
    request: ContractCallRequest,
  ): Promise<ContractCallResult<T>> => {
    const rpcUrl = getSorobanRpcUrl(request.networkId);
    const response = await fetcher(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: rpcMethod,
        params: {
          contractId: request.contractId,
          method: request.method,
          args: request.args.map((arg) =>
            typeof arg === "bigint" ? arg.toString() : arg,
          ),
          caller: request.caller,
        },
      }),
  const server =
    options.server ??
    new rpc.Server(config.rpcUrl, {
      allowHttp: isLoopbackHttpUrl(config.rpcUrl),
    });

    if (!response.ok) {
      throw new SorobanContractError(
        "UnknownContractError",
        `Soroban RPC request failed with status ${response.status}.`,
  const defaultTimeoutSeconds =
    options.defaultTimeoutSeconds ?? DEFAULT_TX_TIMEOUT_SECONDS;
  const defaultPollIntervalMs =
    options.defaultPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const defaultMaxPollDelayMs =
    options.defaultMaxPollDelayMs ?? DEFAULT_MAX_POLL_DELAY_MS;
  const defaultMaxPollAttempts =
    options.defaultMaxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;

  const contract = new Contract(config.contractId);

  function buildContractTx(
    sourceAccount: Account,
    method: string,
    args: xdr.ScVal[],
    timeoutSeconds: number,
  ) {
    return new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: config.passphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(timeoutSeconds)
      .build();
  }

  async function simulateRead<T = unknown>(
    method: string,
    args: xdr.ScVal[] = [],
    readOptions: SimulateReadOptions<T> = {},
  ): Promise<T> {
    const { decode, signal } = readOptions;
    throwIfAborted(signal);

    const sourceAccount = new Account(SIMULATION_SOURCE_ACCOUNT, "0");
    const tx = buildContractTx(
      sourceAccount,
      method,
      args,
      defaultTimeoutSeconds,
    );

    let simulation: rpc.Api.SimulateTransactionResponse;
    try {
      simulation = await raceWithAbort(server.simulateTransaction(tx), signal);
    } catch (error) {
      if (signal?.aborted) throw createAbortError();
      const contractError = toStellopayContractError(error);
      if (contractError) throw contractError;
      throw new SorobanSimulationError(
        `Soroban simulation failed for "${method}": ${extractErrorDetail(error)}`,
        error,
      );
    }

    const payload = (await response.json()) as {
      result?: T;
      txHash?: string;
      error?: { message?: string };
    };
    throwIfAborted(signal);

    if (payload.error) {
      throw parseSorobanContractError(
        payload.error.message ?? "Soroban RPC returned an error.",
    if (rpc.Api.isSimulationError(simulation)) {
      const contractError = toStellopayContractError(simulation.error);
      if (contractError) throw contractError;
      throw new SorobanSimulationError(
        `Soroban simulation error for "${method}": ${simulation.error}`,
        simulation.error,
      );
    }

    return {
      result: payload.result as T,
      txHash: payload.txHash,
    };
  };

  const postRpc = async (
    networkId: SorobanNetworkId,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> => {
    const response = await fetcher(getSorobanRpcUrl(networkId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });

    if (!response.ok) {
      throw new SorobanContractError(
        "UnknownContractError",
        `Soroban RPC request failed with status ${response.status}.`,
    if (rpc.Api.isSimulationRestore(simulation)) {
      throw new SorobanSimulationError(
        `Soroban simulation for "${method}" requires state restoration before reading.`,
        simulation,
      );
    }

    const payload = (await response.json()) as {
      result?: unknown;
      error?: { message?: string };
    };

    if (payload.error) {
      throw parseSorobanContractError(
        payload.error.message ?? "Soroban RPC returned an error.",
    const retval = simulation.result?.retval;
    if (retval === undefined) {
      throw new SorobanSimulationError(
        `Soroban simulation for "${method}" returned no value.`,
        simulation,
      );
    }

    return payload.result;
  };
    return decode ? decode(retval) : (scValToNative(retval) as T);
  }

  async function invokeContract<T = unknown>(
    invokeOptions: InvokeContractOptions<T>,
  ): Promise<InvokeContractResult<T>> {
    const {
      source,
      method,
      args = [],
      signal,
      decode,
      pollIntervalMs = defaultPollIntervalMs,
      maxPollDelayMs = defaultMaxPollDelayMs,
      maxPollAttempts = defaultMaxPollAttempts,
      timeoutSeconds = defaultTimeoutSeconds,
    } = invokeOptions;

    throwIfAborted(signal);

    const account = await raceWithAbort(server.getAccount(source), signal);
    throwIfAborted(signal);

    const tx = buildContractTx(account, method, args, timeoutSeconds);

    let preparedTx;
    try {
      preparedTx = await raceWithAbort(server.prepareTransaction(tx), signal);
    } catch (error) {
      if (signal?.aborted) throw createAbortError();
      const contractError = toStellopayContractError(error);
      if (contractError) throw contractError;
      throw new SorobanSimulationError(
        `Failed to prepare transaction for "${method}": ${extractErrorDetail(error)}`,
        error,
      );
    }

    throwIfAborted(signal);

    const signedXdr = await raceWithAbort(
      signFreighterTransaction(preparedTx.toXDR(), config.passphrase, source),
      signal,
    );

    throwIfAborted(signal);

    const signedTx = TransactionBuilder.fromXDR(signedXdr, config.passphrase);
    const sendResponse = await raceWithAbort(
      server.sendTransaction(signedTx),
      signal,
    );

    throwIfAborted(signal);

    if (sendResponse.status === "ERROR") {
      const errorDetail = sendResponse.errorResult
        ? extractErrorDetail(sendResponse.errorResult)
        : "Transaction rejected by Soroban RPC.";
      const contractError = toStellopayContractError(errorDetail);
      if (contractError) throw contractError;
      throw new SorobanTransactionError(
        `Transaction "${method}" failed to submit: ${errorDetail}`,
        sendResponse.status,
        sendResponse.hash,
        sendResponse.errorResult,
      );
    }

    const txHash = sendResponse.hash;

    for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
      throwIfAborted(signal);

      const pollResponse = await raceWithAbort(
        server.getTransaction(txHash),
        signal,
      );

      throwIfAborted(signal);

      if (pollResponse.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        const retval = pollResponse.returnValue;
        const decoded =
          retval === undefined
            ? undefined
            : decode
              ? decode(retval)
              : (scValToNative(retval) as T);
        return {
          hash: txHash,
          ledger: pollResponse.ledger,
          status: "SUCCESS",
          result: decoded,
          rawResponse: pollResponse,
        };
      }

      if (pollResponse.status === rpc.Api.GetTransactionStatus.FAILED) {
        const rawDetail = extractErrorDetail(pollResponse.resultXdr ?? pollResponse);
        const contractError = toStellopayContractError(rawDetail);
        if (contractError) throw contractError;
        throw new SorobanTransactionError(
          `Transaction ${txHash} failed on-chain.`,
          pollResponse.status,
          txHash,
          pollResponse,
        );
      }

      if (attempt < maxPollAttempts - 1) {
        const backoffMs = Math.min(
          pollIntervalMs * 2 ** attempt,
          maxPollDelayMs,
        );
        await delay(backoffMs, signal);
      }
    }

    throw new SorobanPollTimeoutError(txHash, maxPollAttempts);
  }

  return {
    simulate: <T>(request: ContractCallRequest) =>
      sendRpc<T>("simulateTransaction", request),
    invoke: <T>(request: ContractCallRequest) =>
      sendRpc<T>("sendTransaction", request),
    getEvents: async (request: GetEventsRequest) => {
      const result = (await postRpc(request.networkId, "getEvents", {
        ...(request.startLedger !== undefined
          ? { startLedger: request.startLedger }
          : {}),
        filters: [
          {
            type: "contract",
            contractIds: [request.contractId],
            ...(request.topics ? { topics: request.topics } : {}),
          },
        ],
        pagination: {
          limit: request.limit ?? 100,
          ...(request.cursor ? { cursor: request.cursor } : {}),
        },
      })) as Partial<GetEventsResponse> | undefined;

      return {
        events: Array.isArray(result?.events) ? result.events : [],
        latestLedger:
          typeof result?.latestLedger === "number" ? result.latestLedger : 0,
        oldestLedger:
          typeof result?.oldestLedger === "number"
            ? result.oldestLedger
            : undefined,
        cursor: typeof result?.cursor === "string" ? result.cursor : undefined,
      };
    },
    getLatestLedger: async (networkId: SorobanNetworkId) => {
      const result = (await postRpc(networkId, "getLatestLedger", {})) as
        | { sequence?: unknown }
        | undefined;
      if (typeof result?.sequence !== "number") {
        throw new SorobanContractError(
          "UnknownContractError",
          "Soroban RPC returned an invalid ledger response.",
        );
      }
      return result.sequence;
    },
    config,
    server,
    simulateRead,
    invokeContract,
    contractId: settings.contractId.trim(),
    rpcUrl: settings.rpcUrl,
    networkPassphrase: settings.networkPassphrase,
    startLedger,
  };
}

export function createSorobanServer(config: SorobanConfig): rpc.Server {
  return new rpc.Server(config.rpcUrl);
}

export function contractCall(
  contractId: string,
  method: string,
  ...args: ReturnType<typeof nativeToScVal>[]
) {
  return new Contract(contractId).call(method, ...args);
}

export function scAddress(address: string) {
  return new Address(address).toScVal();
}

export function scU32(value: number) {
  return nativeToScVal(value, { type: "u32" });
}

export function scU128(value: string) {
  return nativeToScVal(BigInt(value), { type: "u128" });
}

export function scU32Vector(values: number[]) {
  return nativeToScVal(values, { type: "u32" });
}

export function decodeScVal(value: Parameters<typeof scValToNative>[0]): unknown {
  return scValToNative(value);
}

export function readSimulationResult(
  simulation: Awaited<
    ReturnType<rpc.Server["simulateTransaction"]>
  >,
): unknown {
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(simulation.error);
  }
  if (!simulation.result) {
    throw new Error("Soroban RPC returned no contract result.");
  }
  return decodeScVal(simulation.result.retval);
}

export async function simulateContractCall(
  server: rpc.Server,
  sourceAddress: string,
  networkPassphrase: string,
  contractId: string,
  method: string,
  args: ReturnType<typeof nativeToScVal>[],
): Promise<unknown> {
  const sourceAccount = await server.getAccount(sourceAddress);
  const transaction = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(contractCall(contractId, method, ...args))
    .setTimeout(30)
    .build();

  const simulation = await server.simulateTransaction(transaction);
  return readSimulationResult(simulation);
}

export async function simulateSignAndSend(
  server: rpc.Server,
  sourceAddress: string,
  networkPassphrase: string,
  contractId: string,
  method: string,
  args: ReturnType<typeof nativeToScVal>[],
): Promise<string> {
  const sourceAccount = await server.getAccount(sourceAddress);
  const transaction = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(contractCall(contractId, method, ...args))
    .setTimeout(30)
    .build();

  const simulation = await server.simulateTransaction(transaction);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(simulation.error);
  }
  const prepared = rpc.assembleTransaction(transaction, simulation).build();
  const signedXdr = await signFreighterTransaction(
    prepared.toXDR(),
    networkPassphrase,
    sourceAddress,
  );
  const signedTransaction = TransactionBuilder.fromXDR(
    signedXdr,
    networkPassphrase,
  );
  const submitted = await server.sendTransaction(signedTransaction);

  if (
    submitted.status === "ERROR" ||
    submitted.status === "TRY_AGAIN_LATER"
  ) {
    throw new Error(
      `Soroban RPC could not queue the signed claim transaction (${submitted.status}).`,
    );
  }

  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = await server.getTransaction(submitted.hash);
    if (result.status === "SUCCESS") return submitted.hash;
    if (result.status === "FAILED") {
      throw new Error("The claim transaction failed on the Stellar network.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  throw new Error(
    `Claim transaction ${submitted.hash} was submitted but not confirmed before the wait timed out.`,
  );
}
