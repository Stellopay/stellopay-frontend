/**
 * @file lib/soroban/client.ts
 *
 * Thin wrapper around `@stellar/stellar-sdk`'s `rpc.Server` providing:
 * - `simulateRead`: read-only contract simulation using a throwaway source account
 * - `invokeContract`: prepare → sign (Freighter) → send → poll with backoff
 *
 * Both operations support `AbortSignal` and translate Soroban contract error
 * codes (`Error(Contract, #n)`) into {@link StellopayContractError}.
 */

import {
  Account,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  rpc,
  scValToNative,
  type xdr,
} from "@stellar/stellar-sdk";
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import { isLoopbackHttpUrl, type SorobanConfig } from "./config";
import {
  SorobanPollTimeoutError,
  SorobanSimulationError,
  SorobanTransactionError,
  toStellopayContractError,
} from "./errors";

/**
 * Valid Ed25519 zero public key used as the throwaway source account for
 * read-only `simulateTransaction` calls. Never signs or submits transactions.
 */
export const SIMULATION_SOURCE_ACCOUNT =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/** Default transaction timeout window in seconds. */
export const DEFAULT_TX_TIMEOUT_SECONDS = 30;
/** Default initial delay between `getTransaction` poll attempts (ms). */
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
/** Default maximum backoff delay between `getTransaction` poll attempts (ms). */
export const DEFAULT_MAX_POLL_DELAY_MS = 8_000;
/** Default maximum number of `getTransaction` poll attempts. */
export const DEFAULT_MAX_POLL_ATTEMPTS = 10;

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
}

/** Options passed to {@link SorobanClient.simulateRead}. */
export interface SimulateReadOptions<T> {
  /** Optional decoder converting the returned `ScVal` into `T`. */
  decode?: (val: xdr.ScVal) => T;
  /** Optional `AbortSignal` to cancel waiting for simulation. */
  signal?: AbortSignal;
}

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
  }
}

/** Resolves after `ms`, rejecting immediately when `signal` aborts. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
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
  config: SorobanConfig,
  options: SorobanClientOptions = {},
): SorobanClient {
  const server =
    options.server ??
    new rpc.Server(config.rpcUrl, {
      allowHttp: isLoopbackHttpUrl(config.rpcUrl),
    });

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

    throwIfAborted(signal);

    if (rpc.Api.isSimulationError(simulation)) {
      const contractError = toStellopayContractError(simulation.error);
      if (contractError) throw contractError;
      throw new SorobanSimulationError(
        `Soroban simulation error for "${method}": ${simulation.error}`,
        simulation.error,
      );
    }

    if (rpc.Api.isSimulationRestore(simulation)) {
      throw new SorobanSimulationError(
        `Soroban simulation for "${method}" requires state restoration before reading.`,
        simulation,
      );
    }

    const retval = simulation.result?.retval;
    if (retval === undefined) {
      throw new SorobanSimulationError(
        `Soroban simulation for "${method}" returned no value.`,
        simulation,
      );
    }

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
    config,
    server,
    simulateRead,
    invokeContract,
  };
}
