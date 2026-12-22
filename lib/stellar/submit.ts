/**
 * Horizon transaction submission, result-code mapping and resumable chunked
 * batch submission.
 */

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

export const HORIZON_BASE_URLS: Readonly<Record<string, string>> = {
  stellar: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
  futurenet: "https://horizon-futurenet.stellar.org",
};

export type NetworkInput = Network | string;

export function getNetworkPassphrase(network: NetworkInput): string {
  if (typeof network !== "string") {
    if (network.passphrase) return network.passphrase;
    return NETWORK_PASSPHRASES[network.id] ?? NETWORK_PASSPHRASES.stellar;
  }
  return NETWORK_PASSPHRASES[network] ?? NETWORK_PASSPHRASES.stellar;
}

export function getHorizonUrl(network: NetworkInput): string {
  const override = process.env.NEXT_PUBLIC_HORIZON_URL?.trim();
  if (override) return override.replace(/\/+$/, "");
  const id = typeof network === "string" ? network : network.id;
  return HORIZON_BASE_URLS[id] ?? HORIZON_BASE_URLS.stellar;
}

export interface ResultCodeMapping {
  code: string;
  message: string;
  retryable: boolean;
  needsSequenceReload: boolean;
  needsSignature: boolean;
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

interface HorizonResultCodes {
  transaction?: string;
  operations?: string[];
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
}

export interface SubmitBatchChunksResult {
  progress: BatchProgress;
  completed: boolean;
  nextChunkIndex: number;
  failedChunkIndex?: number;
  resultCode?: string;
  error?: string;
}

function cloneProgress(progress: BatchProgress): BatchProgress {
  return {
    ...progress,
    rows: progress.rows ? progress.rows.map((row) => ({ ...row })) : undefined,
    chunks: progress.chunks.map((chunk) => ({ ...chunk })),
  };
}

function alignProgress(
  base: BatchProgress,
  chunks: BatchChunk[],
): BatchProgress {
  const existingByIndex = new Map(
    base.chunks.map((chunk, index) => [Number.isFinite(chunk.index) ? chunk.index : index, chunk]),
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
  }

  const emit = () => {
    if (persist) saveBatchProgress(progress, storage);
    onProgress?.(cloneProgress(progress));
  };

  const firstPending = progress.chunks.findIndex(
    (chunk) => !isChunkSubmitted(chunk),
  );

  if (firstPending === -1) {
    emit();
    return { progress, completed: true, nextChunkIndex: -1 };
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
}

export const submitBatchTransactions = submitBatchChunks;
