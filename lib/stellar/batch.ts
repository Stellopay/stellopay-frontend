/**
 * Batch payroll chunking, Stellar transaction building, progress persistence
 * and result export.
 *
 * Stellar transactions are capped at 100 operations, so a validated payroll
 * batch is split into chunks of at most 100 payment operations. Memos are set
 * per transaction (not per operation), so any row carrying a memo is isolated
 * into its own single-operation transaction.
 */

import {
  Account,
  Asset,
  Keypair,
  Memo,
  Operation,
  TransactionBuilder,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

import {
  parseAmountToStroops,
  stroopsToAmountString,
  type AssetTotal,
  type BatchPaymentRow,
  type BatchPaymentRowValidation,
} from "@/lib/batch-payments";
import { escapeCsvField } from "@/utils/csvUtils";

/** Stellar's protocol limit on operations per transaction. */
export const MAX_OPERATIONS_PER_TRANSACTION = 100;

/** Default timeout applied to built transactions (seconds). */
export const DEFAULT_TRANSACTION_TIMEOUT_SECONDS = 30;

export const BATCH_PROGRESS_VERSION = 1 as const;
export const BATCH_PROGRESS_STORAGE_PREFIX = "stellopay:batch-progress:";
export const BATCH_PROGRESS_LATEST_KEY = "stellopay:batch-progress:latest";

/**
 * Mainnet asset issuers used when the caller does not supply an issuer map.
 * Override through options.assetIssuers or NEXT_PUBLIC_ASSET_<CODE>_ISSUER.
 */
export const DEFAULT_ASSET_ISSUERS: Readonly<Record<string, string>> = {
  USDC: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
};

export interface BatchPayment {
  rowNumber: number;
  address: string;
  amount: string;
  asset: string;
  memo: string;
}

export type BatchChunkableRow =
  | BatchPayment
  | BatchPaymentRow
  | BatchPaymentRowValidation;

export interface BatchChunk {
  index: number;
  rows: BatchPayment[];
  operationCount: number;
  hasMemo: boolean;
  memo?: string;
  rowNumbers: number[];
  totalsByAsset: Record<string, AssetTotal>;
}

export interface BuildChunkTransactionOptions {
  sourceAccount: string;
  /**
   * Account sequence number *before* this transaction. The built transaction
   * uses sequence + 1, matching Stellar's sequence increment rules.
   */
  sequence: string | number | bigint;
  networkPassphrase: string;
  baseFee?: string;
  timeoutSeconds?: number;
  assetIssuers?: Readonly<Record<string, string>>;
}

export interface BuildBatchTransactionsOptions
  extends Omit<BuildChunkTransactionOptions, "sequence"> {
  startingSequence: string | number | bigint;
  maxOperationsPerTransaction?: number;
}

export interface BuiltBatchChunk {
  chunk: BatchChunk;
  transaction: Transaction;
  xdr: string;
  /** Sequence number encoded in the transaction (startingSequence + index + 1). */
  sequence: string;
  hash: string;
}

export type BatchChunkStatus = "pending" | "signing" | "submitted" | "failed";

export interface ChunkProgress {
  index: number;
  status: BatchChunkStatus;
  operationCount: number;
  rowNumbers: number[];
  txHash?: string;
  resultCode?: string;
  error?: string;
}

export interface BatchProgress {
  version: typeof BATCH_PROGRESS_VERSION;
  batchHash: string;
  batchName?: string;
  rows?: BatchPayment[];
  createdAt: string;
  updatedAt: string;
  chunks: ChunkProgress[];
}

export interface BatchResultRow {
  row: number;
  address: string;
  amount: string;
  asset: string;
  txHash: string;
  status: string;
}

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function normalizeRow(row: BatchChunkableRow): BatchPayment {
  const source =
    "data" in row && row.data
      ? row.data
      : (row as BatchPaymentRow | BatchPayment);
  const rowNumber =
    "rowNumber" in row && typeof row.rowNumber === "number"
      ? row.rowNumber
      : "rowNumber" in source && typeof source.rowNumber === "number"
        ? source.rowNumber
        : 0;

  return {
    rowNumber,
    address: source.address.trim(),
    amount: source.amount.trim(),
    asset: source.asset.trim().toUpperCase(),
    memo: (source.memo ?? "").trim(),
  };
}

export function normalizeBatchRows(rows: BatchChunkableRow[]): BatchPayment[] {
  return rows.map(normalizeRow);
}

export function calculateBatchTotals(
  rows: BatchChunkableRow[],
): Record<string, AssetTotal> {
  const normalized = normalizeBatchRows(rows);
  const assetStroops = new Map<string, { stroops: bigint; count: number }>();

  for (const row of normalized) {
    try {
      const stroops = parseAmountToStroops(row.amount);
      const existing = assetStroops.get(row.asset) ?? { stroops: 0n, count: 0 };
      assetStroops.set(row.asset, {
        stroops: existing.stroops + stroops,
        count: existing.count + 1,
      });
    } catch {
      // Invalid rows are excluded from totals; validation reports them.
    }
  }

  const totals: Record<string, AssetTotal> = {};
  assetStroops.forEach((value, asset) => {
    totals[asset] = {
      asset,
      totalAmount: stroopsToAmountString(value.stroops),
      itemCount: value.count,
    };
  });
  return totals;
}

export const computeAssetTotals = calculateBatchTotals;

/**
 * Splits rows into chunks of at most `maxOperationsPerTransaction` payment
 * operations. Rows with a memo are emitted as isolated single-operation
 * chunks so the memo can be attached to that transaction only.
 */
export function chunkBatch(
  rows: BatchChunkableRow[],
  maxOperationsPerTransaction: number = MAX_OPERATIONS_PER_TRANSACTION,
): BatchChunk[] {
  if (
    !Number.isFinite(maxOperationsPerTransaction) ||
    !Number.isInteger(maxOperationsPerTransaction) ||
    maxOperationsPerTransaction <= 0
  ) {
    throw new RangeError("maxOperationsPerTransaction must be a positive integer");
  }

  const limit = Math.min(
    maxOperationsPerTransaction,
    MAX_OPERATIONS_PER_TRANSACTION,
  );
  const normalized = normalizeBatchRows(rows);
  const chunks: BatchChunk[] = [];
  let buffer: BatchPayment[] = [];

  const pushChunk = (chunkRows: BatchPayment[], memo?: string) => {
    const rowNumbers = chunkRows.map((row) => row.rowNumber);
    const index = chunks.length;
    chunks.push({
      index,
      rows: chunkRows,
      operationCount: chunkRows.length,
      hasMemo: Boolean(memo),
      ...(memo ? { memo } : {}),
      rowNumbers,
      totalsByAsset: calculateBatchTotals(chunkRows),
    });
  };

  const flush = () => {
    if (buffer.length > 0) {
      pushChunk(buffer);
      buffer = [];
    }
  };

  for (const row of normalized) {
    if (row.memo) {
      flush();
      pushChunk([row], row.memo);
      continue;
    }

    buffer.push(row);
    if (buffer.length === limit) {
      flush();
    }
  }
  flush();

  return chunks;
}

function resolveIssuer(
  assetCode: string,
  assetIssuers?: Readonly<Record<string, string>>,
): string | undefined {
  const fromOption = assetIssuers?.[assetCode];
  if (fromOption) return fromOption;

  const fromEnv = process.env[`NEXT_PUBLIC_ASSET_${assetCode}_ISSUER`]?.trim();
  if (fromEnv) return fromEnv;

  return DEFAULT_ASSET_ISSUERS[assetCode];
}

export function resolveAsset(
  assetCode: string,
  assetIssuers?: Readonly<Record<string, string>>,
): Asset {
  const code = assetCode.trim().toUpperCase();
  if (code === "XLM") {
    return Asset.native();
  }

  const issuer = resolveIssuer(code, assetIssuers);
  if (!issuer) {
    throw new Error(
      `No issuer configured for asset ${code}. Provide it via assetIssuers or NEXT_PUBLIC_ASSET_${code}_ISSUER.`,
    );
  }
  return new Asset(code, issuer);
}

function assetToXdr(asset: Asset) {
  if (asset.isNative()) {
    return asset.toXdrObject();
  }

  const code = asset.getCode();
  const issuer = asset.getIssuer();
  if (!issuer) {
    throw new Error(`Asset ${code} is missing an issuer.`);
  }

  const paddedLength = code.length <= 4 ? 4 : 12;
  // Allocate through this realm's Uint8Array so SDK XDR validation accepts the
  // bytes even under jsdom, where TextEncoder may return a foreign-realm view.
  const assetCode = new Uint8Array(paddedLength);
  assetCode.set(new TextEncoder().encode(code).subarray(0, paddedLength));
  const issuerAccount = Keypair.fromPublicKey(issuer).xdrAccountId();

  if (paddedLength === 4) {
    return xdr.Asset.assetTypeCreditAlphanum4(
      new xdr.AlphaNum4({ assetCode, issuer: issuerAccount }),
    );
  }
  return xdr.Asset.assetTypeCreditAlphanum12(
    new xdr.AlphaNum12({ assetCode, issuer: issuerAccount }),
  );
}

export function buildChunkTransaction(
  chunk: BatchChunk,
  options: BuildChunkTransactionOptions,
): Transaction {
  if (chunk.rows.length === 0) {
    throw new Error("Cannot build a transaction for an empty chunk.");
  }
  if (chunk.rows.length > MAX_OPERATIONS_PER_TRANSACTION) {
    throw new Error(
      `Chunk ${chunk.index} has ${chunk.rows.length} operations; Stellar allows at most ${MAX_OPERATIONS_PER_TRANSACTION}.`,
    );
  }

  const memos = chunk.rows.filter((row) => row.memo);
  if (memos.length > 0 && chunk.rows.length > 1) {
    throw new Error(
      "Memo rows must be isolated in single-operation transactions.",
    );
  }

  let sequenceBefore: bigint;
  try {
    sequenceBefore = BigInt(options.sequence);
  } catch {
    throw new Error(`Invalid sequence number: ${options.sequence}`);
  }
  if (sequenceBefore < 0n) {
    throw new Error("Sequence number cannot be negative.");
  }

  const account = new Account(options.sourceAccount, sequenceBefore.toString());
  const builder = new TransactionBuilder(account, {
    fee: options.baseFee ?? "100",
    networkPassphrase: options.networkPassphrase,
  });

  for (const row of chunk.rows) {
    const asset = resolveAsset(row.asset, options.assetIssuers);
    builder.addOperation(
      Operation.payment({
        destination: row.address,
        asset: {
          toXdrObject: () => assetToXdr(asset),
        } as unknown as Asset,
        amount: row.amount,
      }),
    );
  }

  if (memos.length === 1) {
    const memo = memos[0].memo;
    // Copy into this realm's Uint8Array: under jsdom, TextEncoder can return a
    // cross-realm Uint8Array that fails the SDK's instanceof check when the
    // transaction is copied during build().
    const memoBytes = Uint8Array.from(new TextEncoder().encode(memo));
    if (memoBytes.length > 28) {
      throw new Error("Memo cannot exceed 28 bytes.");
    }
    builder.addMemo(Memo.text(memoBytes));
  }

  builder.setTimeout(options.timeoutSeconds ?? DEFAULT_TRANSACTION_TIMEOUT_SECONDS);
  return builder.build();
}

export function buildChunkTransactions(
  chunks: BatchChunk[],
  options: BuildBatchTransactionsOptions,
): BuiltBatchChunk[] {
  let startingSequence: bigint;
  try {
    startingSequence = BigInt(options.startingSequence);
  } catch {
    throw new Error(`Invalid starting sequence number: ${options.startingSequence}`);
  }

  return chunks.map((chunk, position) => {
    const sequenceBefore = startingSequence + BigInt(position);
    const transaction = buildChunkTransaction(chunk, {
      sourceAccount: options.sourceAccount,
      sequence: sequenceBefore,
      networkPassphrase: options.networkPassphrase,
      baseFee: options.baseFee,
      timeoutSeconds: options.timeoutSeconds,
      assetIssuers: options.assetIssuers,
    });
    return {
      chunk,
      transaction,
      xdr: transaction.toXDR(),
      sequence: (sequenceBefore + 1n).toString(),
      hash: transaction.hash().toString("hex"),
    };
  });
}

export function buildBatchTransactions(
  rows: BatchChunkableRow[],
  options: BuildBatchTransactionsOptions,
): BuiltBatchChunk[] {
  const chunks = chunkBatch(
    rows,
    options.maxOperationsPerTransaction ?? MAX_OPERATIONS_PER_TRANSACTION,
  );
  return buildChunkTransactions(chunks, options);
}

function canonicalRow(row: BatchPayment): string {
  return [
    row.rowNumber,
    row.address.toUpperCase(),
    row.amount,
    row.asset.toUpperCase(),
    row.memo,
  ].join("|");
}

/**
 * Deterministic content hash of a batch. Used as the sessionStorage key so a
 * reload of the same CSV/chunk set finds the right persisted progress.
 */
export function computeBatchHash(rows: BatchChunkableRow[]): string {
  const normalized = normalizeBatchRows(rows);
  const input = normalized.map(canonicalRow).join("\n");

  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return `batch_${hash.toString(16).padStart(16, "0")}`;
}

export const getBatchContentHash = computeBatchHash;

export function getBatchProgressKey(batchHash: string): string {
  return `${BATCH_PROGRESS_STORAGE_PREFIX}${batchHash}`;
}

export function createBatchProgress(
  rows: BatchChunkableRow[],
  chunks: BatchChunk[],
  options: { batchHash?: string; batchName?: string; now?: string } = {},
): BatchProgress {
  const normalized = normalizeBatchRows(rows);
  const batchHash = options.batchHash ?? computeBatchHash(normalized);
  const now = options.now ?? new Date().toISOString();
  return {
    version: BATCH_PROGRESS_VERSION,
    batchHash,
    ...(options.batchName ? { batchName: options.batchName } : {}),
    rows: normalized,
    createdAt: now,
    updatedAt: now,
    chunks: chunks.map((chunk) => ({
      index: chunk.index,
      status: "pending",
      operationCount: chunk.operationCount,
      rowNumbers: chunk.rowNumbers,
    })),
  };
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function isChunkSubmitted(chunk: ChunkProgress | undefined): boolean {
  return Boolean(
    chunk &&
      chunk.txHash &&
      (chunk.status === "submitted" ||
        chunk.resultCode === "SUCCESS" ||
        chunk.resultCode === "tx_success"),
  );
}

export function getNextPendingChunkIndex(progress: BatchProgress): number {
  return progress.chunks.findIndex((chunk) => !isChunkSubmitted(chunk));
}

export function countSubmittedChunks(progress: BatchProgress): number {
  return progress.chunks.filter((chunk) => isChunkSubmitted(chunk)).length;
}

function normalizeProgress(raw: unknown): BatchProgress | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<BatchProgress>;
  if (
    candidate.version !== BATCH_PROGRESS_VERSION ||
    typeof candidate.batchHash !== "string" ||
    !Array.isArray(candidate.chunks) ||
    typeof candidate.createdAt !== "string" ||
    typeof candidate.updatedAt !== "string"
  ) {
    return null;
  }

  const chunks: ChunkProgress[] = candidate.chunks
    .filter((chunk): chunk is ChunkProgress => Boolean(chunk && typeof chunk === "object"))
    .map((chunk) => ({
      index: Number(chunk.index),
      status:
        chunk.status === "signing" ||
        chunk.status === "submitted" ||
        chunk.status === "failed"
          ? chunk.status
          : "pending",
      operationCount: Number(chunk.operationCount) || 0,
      rowNumbers: Array.isArray(chunk.rowNumbers)
        ? chunk.rowNumbers.map(Number)
        : [],
      ...(typeof chunk.txHash === "string" ? { txHash: chunk.txHash } : {}),
      ...(typeof chunk.resultCode === "string"
        ? { resultCode: chunk.resultCode }
        : {}),
      ...(typeof chunk.error === "string" ? { error: chunk.error } : {}),
    }));

  return {
    version: BATCH_PROGRESS_VERSION,
    batchHash: candidate.batchHash,
    ...(typeof candidate.batchName === "string"
      ? { batchName: candidate.batchName }
      : {}),
    ...(Array.isArray(candidate.rows)
      ? { rows: normalizeBatchRows(candidate.rows as BatchChunkableRow[]) }
      : {}),
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
    chunks,
  };
}

export function saveBatchProgress(
  progress: BatchProgress,
  storage?: StorageLike | null,
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    const updated: BatchProgress = {
      ...progress,
      version: BATCH_PROGRESS_VERSION,
      updatedAt: new Date().toISOString(),
    };
    target.setItem(getBatchProgressKey(progress.batchHash), JSON.stringify(updated));
    saveLatestBatchPointer(updated, target);
    return true;
  } catch {
    return false;
  }
}

export function loadBatchProgress(
  batchHash: string,
  storage?: StorageLike | null,
): BatchProgress | null {
  const target = resolveStorage(storage);
  if (!target) return null;
  try {
    const raw = target.getItem(getBatchProgressKey(batchHash));
    if (!raw) return null;
    return normalizeProgress(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function clearBatchProgress(
  batchHash: string,
  storage?: StorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.removeItem(getBatchProgressKey(batchHash));
    const latest = target.getItem(BATCH_PROGRESS_LATEST_KEY);
    if (latest) {
      const parsed = JSON.parse(latest) as { batchHash?: string };
      if (parsed.batchHash === batchHash) {
        target.removeItem(BATCH_PROGRESS_LATEST_KEY);
      }
    }
  } catch {
    // Ignore storage errors.
  }
}

export interface LatestBatchPointer {
  batchHash: string;
  batchName?: string;
  updatedAt: string;
}

export function saveLatestBatchPointer(
  progress: BatchProgress,
  storage?: StorageLike | null,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    const pointer: LatestBatchPointer = {
      batchHash: progress.batchHash,
      ...(progress.batchName ? { batchName: progress.batchName } : {}),
      updatedAt: new Date().toISOString(),
    };
    target.setItem(BATCH_PROGRESS_LATEST_KEY, JSON.stringify(pointer));
  } catch {
    // Ignore storage errors.
  }
}

export function loadLatestBatchPointer(
  storage?: StorageLike | null,
): LatestBatchPointer | null {
  const target = resolveStorage(storage);
  if (!target) return null;
  try {
    const raw = target.getItem(BATCH_PROGRESS_LATEST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LatestBatchPointer>;
    if (typeof parsed.batchHash !== "string") return null;
    return {
      batchHash: parsed.batchHash,
      ...(typeof parsed.batchName === "string"
        ? { batchName: parsed.batchName }
        : {}),
      updatedAt:
        typeof parsed.updatedAt === "string"
          ? parsed.updatedAt
          : new Date(0).toISOString(),
    };
  } catch {
    return null;
  }
}

export function buildBatchResultRows(
  rows: BatchChunkableRow[],
  chunks: BatchChunk[],
  progress?: BatchProgress | null,
): BatchResultRow[] {
  const normalized = normalizeBatchRows(rows);
  const rowToChunk = new Map<number, BatchChunk>();
  for (const chunk of chunks) {
    chunk.rows.forEach((row, position) => {
      const rowNumber = row.rowNumber || chunk.rowNumbers[position] || 0;
      rowToChunk.set(rowNumber, chunk);
    });
  }

  const progressByIndex = new Map<number, ChunkProgress>();
  progress?.chunks.forEach((chunk) => progressByIndex.set(chunk.index, chunk));

  return normalized.map((row) => {
    const chunk = rowToChunk.get(row.rowNumber);
    const chunkProgress =
      chunk !== undefined ? progressByIndex.get(chunk.index) : undefined;
    const status = chunkProgress?.status ?? "pending";
    return {
      row: row.rowNumber,
      address: row.address,
      amount: row.amount,
      asset: row.asset,
      txHash: chunkProgress?.txHash ?? "",
      status:
        chunkProgress && isChunkSubmitted(chunkProgress) ? "success" : status,
    };
  });
}

export const BATCH_RESULT_CSV_HEADERS = [
  "row",
  "address",
  "amount",
  "asset",
  "tx_hash",
  "status",
] as const;

export function generateBatchResultCsv(
  rows: BatchChunkableRow[],
  chunks: BatchChunk[],
  progress?: BatchProgress | null,
): string {
  const headers = [...BATCH_RESULT_CSV_HEADERS];
  const lines = [headers.map(escapeCsvField).join(",")];

  for (const result of buildBatchResultRows(rows, chunks, progress)) {
    lines.push(
      [
        String(result.row),
        result.address,
        result.amount,
        result.asset,
        result.txHash,
        result.status,
      ]
        .map(escapeCsvField)
        .join(","),
    );
  }

  return lines.join("\n");
}
