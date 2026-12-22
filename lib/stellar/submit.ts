/**
 * Horizon transaction submission, result-code mapping and resumable chunked
 * batch submission.
 * @fileoverview Stellar payment builder and submitter for SEP-0007 pay URIs.
 *
 * Builds a Stellar payment transaction, signs it with Freighter, and submits
 * it to the Horizon endpoint for the active network.
 *
 * Security:
 *  - Never accepts secret keys — only the connected wallet public address.
 *  - Amount is validated before construction.
 *  - All network calls time out after SUBMIT_TIMEOUT_MS.
 *
 * Note: Transaction construction uses the Horizon transaction builder endpoint
 * rather than @stellar/stellar-base (not installed) so no additional dependency
 * is required. The XDR is assembled via Horizon's /transactions/builder path
 * and signed by Freighter before submission.
 */

import {
  signFreighterTransaction,
  FreighterUserRejectedError,
} from "@/lib/stellar/freighter";
import { HORIZON_BASE_URLS, type HorizonNetworkId } from "@/lib/stellar/horizon";
import type { Network } from "@/types/wallet";
import {
  buildChunkTransaction,
  chunkBatch,
  computeBatchHash,
  createBatchProgress,
  isChunkSubmitted,
  loadBatchProgress,
  normalizeBatchRows,
  saveBatchProgress,
  type BatchChunk,
  type BatchChunkableRow,
  type BatchProgress,
  type StorageLike,
} from "./batch";

export const NETWORK_PASSPHRASES: Readonly<Record<string, string>> = {
  stellar: "Public Global Stellar Network ; September 2015",
  testnet: "Test SDF Network ; September 2015",
  futurenet: "Test SDF Future Network ; October 2022",
};
export const SUBMIT_TIMEOUT_MS = 30_000;

export const HORIZON_BASE_URLS: Readonly<Record<string, string>> = {
  stellar: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
  futurenet: "https://horizon-futurenet.stellar.org",
};
export class StellarSubmitError extends Error {
  readonly code:
    | "account_not_found"
    | "insufficient_balance"
    | "tx_failed"
    | "user_rejected"
    | "network"
    | "timeout"
    | "build_error";

export type NetworkInput = Network | string;

export function getNetworkPassphrase(network: NetworkInput): string {
  if (typeof network !== "string") {
    if (network.passphrase) return network.passphrase;
    return NETWORK_PASSPHRASES[network.id] ?? NETWORK_PASSPHRASES.stellar;
  constructor(message: string, code: StellarSubmitError["code"]) {
    super(message);
    this.name = "StellarSubmitError";
    this.code = code;
  }
  return NETWORK_PASSPHRASES[network] ?? NETWORK_PASSPHRASES.stellar;
}

export function getHorizonUrl(network: NetworkInput): string {
  const override = process.env.NEXT_PUBLIC_HORIZON_URL?.trim();
  if (override) return override.replace(/\/+$/, "");
  const id = typeof network === "string" ? network : network.id;
  return HORIZON_BASE_URLS[id] ?? HORIZON_BASE_URLS.stellar;
export interface PaySep7Params {
  /** Connected wallet public key (G...). */
  senderAddress: string;
  /** Payment destination (G...). */
  destination: string;
  /** Amount as a decimal string (e.g. "10.5"). */
  amount: string;
  /** Asset code, "XLM" for native or the custom asset code. */
  assetCode: string;
  /** Asset issuer G-address (required for non-XLM assets). */
  assetIssuer?: string;
  /** Optional memo text. */
  memo?: string;
  /** Optional memo type (defaults to "text" when memo is set). */
  memoType?: string;
  /** Active network. */
  network: Network;
  /** Optional abort signal. */
  signal?: AbortSignal;
}

export interface ResultCodeMapping {
  code: string;
  message: string;
  retryable: boolean;
  needsSequenceReload: boolean;
  needsSignature: boolean;
export interface PaySep7Result {
  /** The transaction hash on the ledger. */
  txHash: string;
}

const RESULT_CODE_MESSAGES: Record<
  string,
  { message: string; retryable?: boolean; needsSequenceReload?: boolean; needsSignature?: boolean }
> = {
  SUCCESS: { message: "Transaction submitted successfully." },
  tx_success: { message: "Transaction submitted successfully." },
  tx_bad_seq: {
    message:
      "The account sequence number changed. Reload the account and retry the remaining chunks.",
    retryable: true,
    needsSequenceReload: true,
  },
  tx_bad_auth: {
    message: "Transaction signature was rejected by the network.",
    needsSignature: true,
  },
  tx_bad_auth_extra: {
    message: "Transaction contains unused signatures.",
    needsSignature: true,
  },
  tx_insufficient_balance: {
    message: "The source account has insufficient balance for this transaction.",
  },
  tx_no_source_account: {
    message: "The source account does not exist on this network.",
  },
  tx_too_early: { message: "Transaction is not valid yet.", retryable: true },
  tx_too_late: { message: "Transaction expired before submission.", retryable: true },
  tx_missing_operation: { message: "Transaction has no operations." },
  tx_failed: {
    message: "One or more operations in this transaction failed.",
  },
  tx_internal_error: {
    message: "Stellar network encountered an internal error.",
    retryable: true,
  },
  tx_fee_bump_inner_failed: {
    message: "The inner transaction of this fee bump failed.",
  },
  tx_malformed: { message: "Transaction envelope was malformed." },
  tx_malformed_auth: { message: "Transaction authentication was malformed." },
  network_error: {
    message: "Network error while submitting the transaction.",
    retryable: true,
  },
  user_rejected: { message: "The wallet request was rejected." },
};

export function mapHorizonResultCode(code: string | undefined): ResultCodeMapping {
  const normalized = code?.trim() || "unknown_error";
  if (normalized === "SUCCESS" || normalized === "tx_success") {
    return {
      code: normalized,
      message: RESULT_CODE_MESSAGES.SUCCESS.message,
      retryable: false,
      needsSequenceReload: false,
      needsSignature: false,
    };
/** Returns the network passphrase for a given network id. */
function getNetworkPassphrase(networkId: string): string {
  const passphrases: Record<string, string> = {
    stellar: "Public Global Stellar Network ; September 2015",
    testnet: "Test SDF Network ; September 2015",
    futurenet: "Test SDF Future Network ; October 2022",
  };
  const passphrase = passphrases[networkId];
  if (!passphrase) {
    throw new StellarSubmitError(`Unsupported network: ${networkId}`, "build_error");
  }
  const known = RESULT_CODE_MESSAGES[normalized];
  if (known) {
    return {
      code: normalized,
      message: known.message,
      retryable: Boolean(known.retryable),
      needsSequenceReload: Boolean(known.needsSequenceReload),
      needsSignature: Boolean(known.needsSignature),
    };
  }
  return {
    code: normalized,
    message: `Transaction failed with result code ${normalized}.`,
    retryable: false,
    needsSequenceReload: false,
    needsSignature: false,
  };
  return passphrase;
}

export type SubmitTransactionResult =
  | {
      successful: true;
      hash: string;
      resultCode: "SUCCESS";
      ledger?: number;
    }
  | {
      successful: false;
      hash?: string;
      resultCode: string;
      error: string;
      operationCodes?: string[];
    };
/** Fetch with a timeout; throws StellarSubmitError on failure. */
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, SUBMIT_TIMEOUT_MS);
  signal?.addEventListener("abort", () => controller.abort(), { once: true });

interface HorizonResultCodes {
  transaction?: string;
  operations?: string[];
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    return res;
  } catch (err) {
    if (timedOut) throw new StellarSubmitError("Request timed out.", "timeout");
    if (err instanceof StellarSubmitError) throw err;
    throw new StellarSubmitError("Network request failed.", "network");
  } finally {
    clearTimeout(timer);
  }
}

export function extractHorizonResultCodes(body: unknown): HorizonResultCodes {
  if (!body || typeof body !== "object") return {};
  const extras = (body as { extras?: unknown }).extras;
  if (!extras || typeof extras !== "object") return {};
  const resultCodes = (extras as { result_codes?: unknown }).result_codes;
  if (!resultCodes || typeof resultCodes !== "object") return {};
  const codes = resultCodes as { transaction?: unknown; operations?: unknown };
  return {
    ...(typeof codes.transaction === "string"
      ? { transaction: codes.transaction }
      : {}),
    ...(Array.isArray(codes.operations)
      ? { operations: codes.operations.filter((o): o is string => typeof o === "string") }
      : {}),
  };
}
/**
 * Fetch the current account sequence number from Horizon.
 */
async function fetchSequence(
  address: string,
  horizonUrl: string,
  signal?: AbortSignal,
): Promise<string> {
  const res = await fetchWithTimeout(
    `${horizonUrl}/accounts/${encodeURIComponent(address)}`,
    { headers: { Accept: "application/json" }, cache: "no-store" },
    signal,
  );

export interface SubmitSignedTransactionOptions {
  horizonUrl: string;
  signedXdr: string;
  fetchImpl?: typeof fetch;
}

export async function submitSignedTransaction({
  horizonUrl,
  signedXdr,
  fetchImpl = fetch,
}: SubmitSignedTransactionOptions): Promise<SubmitTransactionResult> {
  const url = `${horizonUrl.replace(/\/+$/, "")}/transactions`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
        Accept: "application/json",
      },
      body: `tx=${encodeURIComponent(signedXdr)}`,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Network error submitting transaction.";
    return {
      successful: false,
      resultCode: "network_error",
      error: mapHorizonResultCode("network_error").message + ` ${message}`,
    };
  if (res.status === 404) {
    throw new StellarSubmitError("Sender account does not exist on the network.", "account_not_found");
  }
  if (!res.ok) {
    throw new StellarSubmitError(`Horizon returned HTTP ${res.status}.`, "network");
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (response.ok) {
    const hash =
      body && typeof body === "object" && typeof (body as { hash?: unknown }).hash === "string"
        ? (body as { hash: string }).hash
        : "";
    const ledgerValue =
      body && typeof body === "object"
        ? (body as { ledger?: unknown }).ledger
        : undefined;
    if (!hash) {
      return {
        successful: false,
        resultCode: "invalid_response",
        error: "Horizon returned a transaction response without a hash.",
      };
    }
    return {
      successful: true,
      hash,
      resultCode: "SUCCESS",
      ...(typeof ledgerValue === "number" ? { ledger: ledgerValue } : {}),
    };
  }

  const codes = extractHorizonResultCodes(body);
  const resultCode = codes.transaction ?? `http_${response.status}`;
  const mapping = mapHorizonResultCode(resultCode);
  const operationCodes = codes.operations;
  const detail =
    operationCodes && operationCodes.length > 0
      ? ` Operations: ${operationCodes.join(", ")}.`
      : "";

  return {
    successful: false,
    resultCode,
    error: `${mapping.message}${detail}`,
    ...(operationCodes ? { operationCodes } : {}),
  };
}

export async function fetchAccountSequence(
  address: string,
  horizonUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchImpl(
    `${horizonUrl.replace(/\/+$/, "")}/accounts/${encodeURIComponent(address)}`,
    {
      headers: { Accept: "application/json" },
      cache: "no-store",
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to load account sequence (HTTP ${response.status}).`);
  }
  const body = (await response.json()) as { sequence?: unknown };
  if (typeof body.sequence !== "string" || !/^\d+$/.test(body.sequence)) {
    throw new Error("Horizon returned an invalid account sequence.");
  }
  const body = await res.json() as { sequence: string };
  return body.sequence;
}

export interface SubmitBatchChunksOptions {
  rows: BatchChunkableRow[];
  sourceAccount: string;
  network: NetworkInput;
  networkPassphrase?: string;
  horizonUrl?: string;
  signTransaction: (
    xdr: string,
    options: { networkPassphrase: string; address: string },
  ) => Promise<string>;
  initialProgress?: BatchProgress | null;
  startingSequence?: string | number | bigint;
  storage?: StorageLike | null;
  persist?: boolean;
  onProgress?: (progress: BatchProgress) => void;
  maxOperationsPerTransaction?: number;
  assetIssuers?: Readonly<Record<string, string>>;
  baseFee?: string;
  fetchImpl?: typeof fetch;
  maxSequenceRetries?: number;
  batchName?: string;
/**
 * Build a minimal Stellar payment transaction XDR without @stellar/stellar-base.
 *
 * This constructs the XDR envelope bytes manually for a simple payment operation.
 * The structure follows XDR encoding of a TransactionEnvelope v1 with one Payment op.
 *
 * We use Horizon's fee_stats to get the base_fee and the account sequence to
 * increment. The resulting XDR is handed to Freighter for signing.
 */
async function buildPaymentXdr(
  senderAddress: string,
  destination: string,
  amount: string,
  assetCode: string,
  assetIssuer: string | undefined,
  memo: string | undefined,
  memoType: string | undefined,
  sequence: string,
  passphrase: string,
): Promise<string> {
  // We use the Horizon transaction builder API if available, otherwise fall
  // back to constructing a minimal XDR. Since @stellar/stellar-base is not
  // installed, we delegate to Freighter's signTransaction which accepts
  // a pre-built XDR — but we still need to build it.
  //
  // For this implementation we use a lightweight inline XDR writer.
  // The XDR layout for TransactionEnvelope (v1):
  //   EnvelopeType.ENVELOPE_TYPE_TX = 2
  //   TransactionV1 { sourceAccount (MuxedAccount), fee, seqNum, timeBounds,
  //                   memo, operations[1], ext }
  //   Operation { Payment { destination, asset, amount } }

  // Convert amount decimal string to stroops (int64 string)
  function toStroops(a: string): bigint {
    const [whole, frac = ""] = a.split(".");
    return BigInt(whole) * BigInt(10_000_000) + BigInt(frac.padEnd(7, "0").slice(0, 7));
  }

  // Decode Stellar G-address to raw 32-byte key using the same algorithm as sep7.ts
  function stellarAddressToBytes(addr: string): Uint8Array | null {
    const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    const lk: Record<string, number> = {};
    for (let i = 0; i < ALPHA.length; i++) lk[ALPHA[i]] = i;
    const s = addr.toUpperCase().replace(/=+$/, "");
    if (s.length !== 56) return null;
    let bits = 0, value = 0;
    const bytes: number[] = [];
    for (const ch of s) {
      if (!(ch in lk)) return null;
      value = (value << 5) | lk[ch];
      bits += 5;
      if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
    }
    if (bytes.length !== 35 || bytes[0] !== 48) return null;
    return new Uint8Array(bytes.slice(1, 33));
  }

  // XDR writer helpers
  const buf: number[] = [];
  const writeUint32 = (n: number) => { buf.push((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff); };
  const writeInt64 = (n: bigint) => {
    const h = Number(n >> BigInt(32)) & 0xffffffff;
    const l = Number(n & BigInt(0xffffffff));
    writeUint32(h); writeUint32(l);
  };
  const writeBytes = (b: Uint8Array) => { for (const byte of b) buf.push(byte); };
  const writePad = (n: number) => { const pad = (4 - (n % 4)) % 4; for (let i = 0; i < pad; i++) buf.push(0); };
  const writeString = (s: string) => {
    const enc = new TextEncoder().encode(s);
    writeUint32(enc.length);
    writeBytes(enc);
    writePad(enc.length);
  };
  const writePublicKey = (addr: string) => {
    const raw = stellarAddressToBytes(addr);
    if (!raw) throw new StellarSubmitError(`Invalid address: ${addr}`, "build_error");
    writeUint32(0); // KEY_TYPE_ED25519
    writeBytes(raw);
  };
  const writeMuxedAccount = (addr: string) => {
    writeUint32(0); // KEY_TYPE_ED25519
    const raw = stellarAddressToBytes(addr);
    if (!raw) throw new StellarSubmitError(`Invalid muxed account: ${addr}`, "build_error");
    writeBytes(raw);
  };

  // Write EnvelopeType::ENVELOPE_TYPE_TX = 2
  writeUint32(2);

  // Begin TransactionV1
  // source account (MuxedAccount = KEY_TYPE_ED25519)
  writeMuxedAccount(senderAddress);

  // fee (uint32) — 100 stroops
  writeUint32(100);

  // seq_num (int64): sequence + 1
  writeInt64(BigInt(sequence) + BigInt(1));

  // time_bounds: optional — write 0 for none, then set timeboundsPresent=0
  // preconditions (TransactionPreconditions v1 uses TimeBounds as v0)
  // For simplicity write PRECOND_NONE = 0
  writeUint32(0);

  // memo: MEMO_NONE = 0, MEMO_TEXT = 1, MEMO_ID = 2
  if (memo) {
    const mt = (memoType ?? "text").toLowerCase();
    if (mt === "id") {
      writeUint32(2); // MEMO_ID
      writeInt64(BigInt(memo));
    } else {
      writeUint32(1); // MEMO_TEXT
      writeString(memo);
    }
  } else {
    writeUint32(0); // MEMO_NONE
  }

  // operations array (length 1)
  writeUint32(1);

  // Operation: source account present = 0 (use tx source)
  writeUint32(0);

  // Operation type: PAYMENT = 1
  writeUint32(1);

  // Payment operation body
  writeMuxedAccount(destination); // destination (MuxedAccount)

  // Asset
  if (assetCode.toUpperCase() === "XLM" || !assetIssuer) {
    writeUint32(0); // ASSET_TYPE_NATIVE
  } else {
    const code = assetCode.toUpperCase();
    if (code.length <= 4) {
      writeUint32(1); // ASSET_TYPE_CREDIT_ALPHANUM4
      const codeBytes = new Uint8Array(4);
      new TextEncoder().encode(code).forEach((b, i) => { codeBytes[i] = b; });
      writeBytes(codeBytes);
    } else {
      writeUint32(2); // ASSET_TYPE_CREDIT_ALPHANUM12
      const codeBytes = new Uint8Array(12);
      new TextEncoder().encode(code).forEach((b, i) => { codeBytes[i] = b; });
      writeBytes(codeBytes);
    }
    writePublicKey(assetIssuer); // issuer
  }

  // amount (int64 stroops)
  writeInt64(toStroops(amount));

  // ext: 0 (no extension)
  writeUint32(0);

  // Convert to base64
  const xdrBytes = new Uint8Array(buf);
  return btoa(String.fromCharCode(...xdrBytes));
}

export interface SubmitBatchChunksResult {
  progress: BatchProgress;
  completed: boolean;
  nextChunkIndex: number;
  failedChunkIndex?: number;
  resultCode?: string;
  error?: string;
}
/**
 * Build, sign with Freighter, and submit a SEP-0007 payment.
 *
 * Returns the transaction hash on success.
 * Throws StellarSubmitError on any failure.
 */
export async function paySep7(params: PaySep7Params): Promise<PaySep7Result> {
  const {
    senderAddress,
    destination,
    amount,
    assetCode,
    assetIssuer,
    memo,
    memoType,
    network,
    signal,
  } = params;

function cloneProgress(progress: BatchProgress): BatchProgress {
  return {
    ...progress,
    rows: progress.rows ? progress.rows.map((row) => ({ ...row })) : undefined,
    chunks: progress.chunks.map((chunk) => ({ ...chunk })),
  };
}
  const networkId = network.id as HorizonNetworkId;
  const horizonUrl = HORIZON_BASE_URLS[networkId] ?? HORIZON_BASE_URLS["testnet"];
  const passphrase = getNetworkPassphrase(network.id);

function alignProgress(
  base: BatchProgress,
  chunks: BatchChunk[],
): BatchProgress {
  const existingByIndex = new Map(
    base.chunks.map((chunk, index) => [Number.isFinite(chunk.index) ? chunk.index : index, chunk]),
  // Fetch current account sequence.
  const sequence = await fetchSequence(senderAddress, horizonUrl, signal);

  // Build the transaction XDR.
  const txXdr = await buildPaymentXdr(
    senderAddress,
    destination,
    amount,
    assetCode,
    assetIssuer,
    memo,
    memoType,
    sequence,
    passphrase,
  );
  return {
    ...base,
    chunks: chunks.map((chunk) => {
      const existing = existingByIndex.get(chunk.index);
      if (!existing) {
        return {
          index: chunk.index,
          status: "pending" as const,
          operationCount: chunk.operationCount,
          rowNumbers: chunk.rowNumbers,
        };
      }
      return {
        ...existing,
        index: chunk.index,
        operationCount: chunk.operationCount,
        rowNumbers: chunk.rowNumbers,
      };
    }),
  };
}

export async function submitBatchChunks(
  options: SubmitBatchChunksOptions,
): Promise<SubmitBatchChunksResult> {
  const {
    rows,
    sourceAccount,
    network,
    signTransaction,
    storage,
    persist = true,
    onProgress,
    fetchImpl = fetch,
    maxSequenceRetries = 1,
  } = options;

  const normalizedRows = normalizeBatchRows(rows);
  const chunks = chunkBatch(
    normalizedRows,
    options.maxOperationsPerTransaction ?? 100,
  );
  const batchHash = computeBatchHash(normalizedRows);
  const networkPassphrase =
    options.networkPassphrase ?? getNetworkPassphrase(network);
  const horizonUrl = options.horizonUrl ?? getHorizonUrl(network);

  const stored =
    options.initialProgress ??
    (persist ? loadBatchProgress(batchHash, storage) : null);

  let progress: BatchProgress;
  if (
    stored &&
    stored.batchHash === batchHash &&
    stored.chunks.length === chunks.length
  ) {
    progress = alignProgress(cloneProgress(stored), chunks);
  } else {
    progress = createBatchProgress(normalizedRows, chunks, {
      batchHash,
      ...(options.batchName ? { batchName: options.batchName } : {}),
    });
  // Sign with Freighter.
  let signedXdr: string;
  try {
    signedXdr = await signFreighterTransaction(txXdr, passphrase, senderAddress);
  } catch (err) {
    if (err instanceof FreighterUserRejectedError) {
      throw new StellarSubmitError("Transaction signing was cancelled.", "user_rejected");
    }
    throw new StellarSubmitError(
      err instanceof Error ? err.message : "Failed to sign transaction.",
      "user_rejected",
    );
  }

  const emit = () => {
    if (persist) saveBatchProgress(progress, storage);
    onProgress?.(cloneProgress(progress));
  };

  const firstPending = progress.chunks.findIndex(
    (chunk) => !isChunkSubmitted(chunk),
  // Submit to Horizon.
  const res = await fetchWithTimeout(
    `${horizonUrl}/transactions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ tx: signedXdr }).toString(),
    },
    signal,
  );

  if (firstPending === -1) {
    emit();
    return { progress, completed: true, nextChunkIndex: -1 };
  const json = await res.json() as { hash?: string; extras?: { result_codes?: { transaction?: string } } };

  if (!res.ok) {
    const txCode = json?.extras?.result_codes?.transaction ?? "";
    if (txCode === "tx_insufficient_balance") {
      throw new StellarSubmitError("Insufficient balance to cover this payment and fees.", "insufficient_balance");
    }
    throw new StellarSubmitError(
      `Transaction failed: ${txCode || `HTTP ${res.status}`}`,
      "tx_failed",
    );
  }

  // `baseSequence` is the account sequence number immediately before chunk 0
  // of this batch. A transaction for chunk i therefore uses sequence
  // baseSequence + i + 1.
  let baseSequence: bigint;
  if (options.startingSequence !== undefined) {
    try {
      baseSequence = BigInt(options.startingSequence);
    } catch {
      throw new Error(`Invalid starting sequence number: ${options.startingSequence}`);
    }
  } else {
    const currentSequence = BigInt(
      await fetchAccountSequence(sourceAccount, horizonUrl, fetchImpl),
    );
    baseSequence = currentSequence - BigInt(firstPending);
  if (!json.hash) {
    throw new StellarSubmitError("Horizon did not return a transaction hash.", "tx_failed");
  }

  emit();

  for (let index = firstPending; index < chunks.length; index++) {
    const chunk = chunks[index];
    let chunkProgress = progress.chunks[index];

    if (!chunkProgress) {
      chunkProgress = {
        index,
        status: "pending",
        operationCount: chunk.operationCount,
        rowNumbers: chunk.rowNumbers,
      };
      progress.chunks[index] = chunkProgress;
    }

    // Never resubmit a chunk whose transaction already succeeded.
    if (isChunkSubmitted(chunkProgress)) {
      continue;
    }

    let sequenceRetries = 0;
    let chunkDone = false;

    while (!chunkDone) {
      const sequenceBefore = baseSequence + BigInt(index);

      chunkProgress.status = "signing";
      delete chunkProgress.txHash;
      delete chunkProgress.resultCode;
      delete chunkProgress.error;
      progress.updatedAt = new Date().toISOString();
      emit();

      let builtXdr: string;
      try {
        const transaction = buildChunkTransaction(chunk, {
          sourceAccount,
          sequence: sequenceBefore,
          networkPassphrase,
          baseFee: options.baseFee,
          assetIssuers: options.assetIssuers,
        });
        builtXdr = transaction.toXDR();
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to build transaction.";
        chunkProgress.status = "failed";
        chunkProgress.resultCode = "build_failed";
        chunkProgress.error = message;
        progress.updatedAt = new Date().toISOString();
        emit();
        return {
          progress,
          completed: false,
          nextChunkIndex: index,
          failedChunkIndex: index,
          resultCode: "build_failed",
          error: message,
        };
      }

      let signedXdr: string;
      try {
        signedXdr = await signTransaction(builtXdr, {
          networkPassphrase,
          address: sourceAccount,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Transaction signing failed.";
        const code =
          error && typeof error === "object" && "code" in error
            ? String((error as { code?: unknown }).code ?? "sign_failed")
            : "sign_failed";
        chunkProgress.status = "failed";
        chunkProgress.resultCode =
          code === "USER_REJECTED" ? "user_rejected" : "sign_failed";
        chunkProgress.error = message;
        progress.updatedAt = new Date().toISOString();
        emit();
        return {
          progress,
          completed: false,
          nextChunkIndex: index,
          failedChunkIndex: index,
          resultCode: chunkProgress.resultCode,
          error: message,
        };
      }

      const submission = await submitSignedTransaction({
        horizonUrl,
        signedXdr,
        fetchImpl,
      });

      if (submission.successful) {
        chunkProgress.status = "submitted";
        chunkProgress.txHash = submission.hash;
        chunkProgress.resultCode = "SUCCESS";
        delete chunkProgress.error;
        progress.updatedAt = new Date().toISOString();
        emit();
        chunkDone = true;
        break;
      }

      const mapping = mapHorizonResultCode(submission.resultCode);
      if (
        mapping.needsSequenceReload &&
        sequenceRetries < maxSequenceRetries
      ) {
        sequenceRetries++;
        try {
          // Reload the account sequence and rebuild only this and later
          // unsent chunks; earlier submitted chunks are never touched.
          const currentSequence = BigInt(
            await fetchAccountSequence(sourceAccount, horizonUrl, fetchImpl),
          );
          baseSequence = currentSequence - BigInt(index);
          continue;
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : "Failed to reload account sequence.";
          chunkProgress.status = "failed";
          chunkProgress.resultCode = submission.resultCode;
          chunkProgress.error = message;
          progress.updatedAt = new Date().toISOString();
          emit();
          return {
            progress,
            completed: false,
            nextChunkIndex: index,
            failedChunkIndex: index,
            resultCode: submission.resultCode,
            error: message,
          };
        }
      }

      chunkProgress.status = "failed";
      chunkProgress.resultCode = submission.resultCode;
      chunkProgress.error = submission.error;
      progress.updatedAt = new Date().toISOString();
      emit();
      return {
        progress,
        completed: false,
        nextChunkIndex: index,
        failedChunkIndex: index,
        resultCode: submission.resultCode,
        error: submission.error,
      };
    }
  }

  const nextChunkIndex = progress.chunks.findIndex(
    (chunk) => !isChunkSubmitted(chunk),
  );
  return {
    progress,
    completed: nextChunkIndex === -1,
    nextChunkIndex,
  };
  return { txHash: json.hash };
}

export const submitBatchTransactions = submitBatchChunks;
