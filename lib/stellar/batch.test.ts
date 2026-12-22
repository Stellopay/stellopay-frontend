import { describe, it, expect, vi } from "vitest";
import { Networks } from "@stellar/stellar-sdk";
import {
  MAX_OPERATIONS_PER_TRANSACTION,
  buildBatchTransactions,
  buildChunkTransaction,
  chunkBatch,
  calculateBatchTotals,
  computeBatchHash,
  createBatchProgress,
  generateBatchResultCsv,
  getNextPendingChunkIndex,
  loadBatchProgress,
  saveBatchProgress,
  saveLatestBatchPointer,
  loadLatestBatchPointer,
  type BatchPayment,
  type StorageLike,
} from "./batch";
import {
  mapHorizonResultCode,
  submitBatchChunks,
  type SubmitBatchChunksOptions,
} from "./submit";

const VALID_ADDR_1 = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_ADDR_2 = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

function makeRows(count: number, options: { memoEvery?: number; asset?: string } = {}): BatchPayment[] {
  return Array.from({ length: count }, (_, index) => ({
    rowNumber: index + 2,
    address: index % 2 === 0 ? VALID_ADDR_1 : VALID_ADDR_2,
    amount: "1.25",
    asset: options.asset ?? "XLM",
    memo:
      options.memoEvery && (index + 1) % options.memoEvery === 0
        ? `Memo ${index}`
        : "",
  }));
}

function createMemoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe("chunkBatch", () => {
  it("splits rows into chunks of at most 100 operations", () => {
    const rows = makeRows(250);
    const chunks = chunkBatch(rows, 100);

    expect(chunks).toHaveLength(3);
    expect(chunks.map((chunk) => chunk.operationCount)).toEqual([100, 100, 50]);
    expect(chunks.every((chunk) => chunk.operationCount <= 100)).toBe(true);
    expect(chunks.flatMap((chunk) => chunk.rows.map((row) => row.rowNumber))).toEqual(
      rows.map((row) => row.rowNumber),
    );
  });

  it("never exceeds Stellar's 100-operation protocol cap", () => {
    const chunks = chunkBatch(makeRows(205), 500);
    expect(chunks.every((chunk) => chunk.operationCount <= MAX_OPERATIONS_PER_TRANSACTION)).toBe(
      true,
    );
    expect(chunks.map((chunk) => chunk.operationCount)).toEqual([100, 100, 5]);
  });

  it("isolates memo rows into single-operation transactions", () => {
    const rows: BatchPayment[] = [
      { rowNumber: 2, address: VALID_ADDR_1, amount: "1", asset: "XLM", memo: "" },
      { rowNumber: 3, address: VALID_ADDR_2, amount: "2", asset: "XLM", memo: "Payroll" },
      { rowNumber: 4, address: VALID_ADDR_1, amount: "3", asset: "XLM", memo: "" },
    ];

    const chunks = chunkBatch(rows, 100);
    expect(chunks).toHaveLength(3);
    expect(chunks[0].rowNumbers).toEqual([2]);
    expect(chunks[0].hasMemo).toBe(false);
    expect(chunks[1].rowNumbers).toEqual([3]);
    expect(chunks[1].hasMemo).toBe(true);
    expect(chunks[1].memo).toBe("Payroll");
    expect(chunks[1].operationCount).toBe(1);
    expect(chunks[2].rowNumbers).toEqual([4]);
  });

  it("isolates each memo row even when adjacent", () => {
    const chunks = chunkBatch([
      { rowNumber: 2, address: VALID_ADDR_1, amount: "1", asset: "XLM", memo: "A" },
      { rowNumber: 3, address: VALID_ADDR_2, amount: "2", asset: "XLM", memo: "B" },
    ]);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].memo).toBe("A");
    expect(chunks[1].memo).toBe("B");
  });

  it("preserves exact per-asset totals across chunks", () => {
    const rows = makeRows(120);
    rows.push({
      rowNumber: 122,
      address: VALID_ADDR_1,
      amount: "0.0000001",
      asset: "USDC",
      memo: "",
    });

    const chunks = chunkBatch(rows, 100);
    const whole = calculateBatchTotals(rows);
    const chunkTotals = calculateBatchTotals(chunks.flatMap((chunk) => chunk.rows));

    expect(chunkTotals).toEqual(whole);
    expect(whole.XLM.totalAmount).toBe("150");
    expect(whole.XLM.itemCount).toBe(120);
    expect(whole.USDC.totalAmount).toBe("0.0000001");
  });

  it("rejects a non-positive chunk size", () => {
    expect(() => chunkBatch(makeRows(1), 0)).toThrow(RangeError);
    expect(() => chunkBatch(makeRows(1), -5)).toThrow(RangeError);
  });
});

describe("transaction builder", () => {
  const networkPassphrase = Networks.TESTNET;

  it("builds one transaction per chunk honoring the operation limit", () => {
    const chunks = chunkBatch(makeRows(205), 100);
    const built = buildBatchTransactions(makeRows(205), {
      sourceAccount: VALID_ADDR_1,
      startingSequence: "100",
      networkPassphrase,
      maxOperationsPerTransaction: 100,
    });

    expect(built).toHaveLength(chunks.length);
    expect(built.map((entry) => entry.transaction.operations.length)).toEqual([
      100, 100, 5,
    ]);
    expect(built.map((entry) => entry.sequence)).toEqual(["101", "102", "103"]);
    expect(new Set(built.map((entry) => entry.hash)).size).toBe(built.length);
    expect(built.every((entry) => entry.xdr.length > 0)).toBe(true);
  });

  it("attaches a memo to an isolated single-operation transaction", () => {
    const chunk = chunkBatch([
      {
        rowNumber: 2,
        address: VALID_ADDR_1,
        amount: "10",
        asset: "XLM",
        memo: "Jan Payroll",
      },
    ])[0];
    const tx = buildChunkTransaction(chunk, {
      sourceAccount: VALID_ADDR_1,
      sequence: "50",
      networkPassphrase,
    });

    expect(tx.operations).toHaveLength(1);
    expect(tx.memo.type).toBe("text");
    expect(new TextDecoder().decode(tx.memo.value as Uint8Array)).toBe("Jan Payroll");
    expect(tx.sequence).toBe("51");
  });

  it("refuses to build a transaction with a memo mixed into multiple ops", () => {
    const chunk = {
      index: 0,
      rows: [
        { rowNumber: 2, address: VALID_ADDR_1, amount: "1", asset: "XLM", memo: "x" },
        { rowNumber: 3, address: VALID_ADDR_2, amount: "1", asset: "XLM", memo: "" },
      ],
      operationCount: 2,
      hasMemo: true,
      memo: "x",
      rowNumbers: [2, 3],
      totalsByAsset: {},
    };

    expect(() =>
      buildChunkTransaction(chunk, {
        sourceAccount: VALID_ADDR_1,
        sequence: "1",
        networkPassphrase,
      }),
    ).toThrow(/isolated/i);
  });

  it("supports explicit asset issuers for non-native assets", () => {
    const chunk = chunkBatch(makeRows(1, { asset: "USDC" }))[0];
    const tx = buildChunkTransaction(chunk, {
      sourceAccount: VALID_ADDR_1,
      sequence: "1",
      networkPassphrase,
      assetIssuers: { USDC: VALID_ADDR_2 },
    });
    const op = tx.operations[0] as unknown as {
      asset: { isNative: () => boolean; getCode: () => string };
    };
    expect(op.asset.isNative()).toBe(false);
    expect(op.asset.getCode()).toBe("USDC");
  });
});

describe("progress persistence hash and result CSV", () => {
  it("hashes batch content deterministically", () => {
    const rows = makeRows(5);
    expect(computeBatchHash(rows)).toBe(computeBatchHash(rows.map((row) => ({ ...row }))));
    expect(computeBatchHash(rows)).not.toBe(
      computeBatchHash([{ ...rows[0], amount: "2" }, ...rows.slice(1)]),
    );
  });

  it("saves and loads progress keyed by content hash", () => {
    const storage = createMemoryStorage();
    const rows = makeRows(3);
    const chunks = chunkBatch(rows);
    const progress = createBatchProgress(rows, chunks, { batchName: "payroll.csv" });

    expect(saveBatchProgress(progress, storage)).toBe(true);
    const loaded = loadBatchProgress(progress.batchHash, storage);
    expect(loaded).not.toBeNull();
    expect(loaded?.chunks).toHaveLength(1);
    expect(loaded?.batchName).toBe("payroll.csv");

    saveLatestBatchPointer(progress, storage);
    expect(loadLatestBatchPointer(storage)?.batchHash).toBe(progress.batchHash);
  });

  it("marks only submitted chunks with a hash as complete", () => {
    const rows = makeRows(3);
    const chunks = chunkBatch(rows);
    const progress = createBatchProgress(rows, chunks);
    progress.chunks[0] = {
      ...progress.chunks[0],
      status: "failed",
      txHash: "should-not-count-without-submitted",
      resultCode: "tx_failed",
    };
    expect(getNextPendingChunkIndex(progress)).toBe(0);

    progress.chunks[0] = {
      ...progress.chunks[0],
      status: "submitted",
      txHash: "abc",
      resultCode: "SUCCESS",
    };
    expect(getNextPendingChunkIndex(progress)).toBe(-1);
  });

  it("exports row, address, amount, asset, tx hash and status to CSV", () => {
    const rows: BatchPayment[] = [
      { rowNumber: 2, address: VALID_ADDR_1, amount: "10", asset: "XLM", memo: "" },
      { rowNumber: 3, address: VALID_ADDR_2, amount: "5", asset: "USDC", memo: "x" },
    ];
    const chunks = chunkBatch(rows);
    const progress = createBatchProgress(rows, chunks);
    progress.chunks[0] = {
      ...progress.chunks[0],
      status: "submitted",
      txHash: "hash_row_2",
      resultCode: "SUCCESS",
    };
    progress.chunks[1] = {
      ...progress.chunks[1],
      status: "failed",
      resultCode: "tx_failed",
      error: "boom",
    };

    const csv = generateBatchResultCsv(rows, chunks, progress);
    const lines = csv.split("\n");
    expect(lines[0]).toBe("row,address,amount,asset,tx_hash,status");
    expect(lines[1]).toBe(`2,${VALID_ADDR_1},10,XLM,hash_row_2,success`);
    expect(lines[2]).toBe(`3,${VALID_ADDR_2},5,USDC,,failed`);
  });
});

describe("submitBatchChunks", () => {
  const network = "testnet";
  const sourceAccount = VALID_ADDR_1;

  function jsonResponse(status: number, body: unknown): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as unknown as Response;
  }

  function createOptions(
    overrides: Partial<SubmitBatchChunksOptions> & {
      rows: BatchPayment[];
    },
  ): SubmitBatchChunksOptions {
    return {
      sourceAccount,
      network,
      signTransaction: vi.fn(async (xdr: string) => xdr),
      persist: false,
      ...overrides,
    };
  }

  it("keeps earlier chunks submitted and resumes only the remaining chunks", async () => {
    const rows = makeRows(101);
    let phase = 1;
    let postCount = 0;
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/accounts/")) {
        return jsonResponse(200, { sequence: "100" });
      }
      postCount++;
      if (phase === 1 && postCount === 2) {
        return jsonResponse(400, {
          extras: { result_codes: { transaction: "tx_failed" } },
        });
      }
      return jsonResponse(200, { hash: `hash_${postCount}`, ledger: 1 });
    }) as unknown as typeof fetch;

    const signTransaction = vi.fn(async (xdr: string) => `signed:${xdr}`);
    const first = await submitBatchChunks(
      createOptions({
        rows,
        signTransaction,
        fetchImpl,
      }),
    );

    expect(first.completed).toBe(false);
    expect(first.failedChunkIndex).toBe(1);
    expect(first.resultCode).toBe("tx_failed");
    expect(first.progress.chunks[0]).toMatchObject({
      status: "submitted",
      txHash: "hash_1",
      resultCode: "SUCCESS",
    });
    expect(first.progress.chunks[1]).toMatchObject({
      status: "failed",
      resultCode: "tx_failed",
    });

    phase = 2;
    postCount = 0;
    const signCallsBeforeResume = signTransaction.mock.calls.length;
    const resumed = await submitBatchChunks(
      createOptions({
        rows,
        signTransaction,
        fetchImpl,
        initialProgress: first.progress,
      }),
    );

    expect(resumed.completed).toBe(true);
    expect(resumed.progress.chunks[0].txHash).toBe("hash_1");
    expect(resumed.progress.chunks[1].status).toBe("submitted");
    // Only the failed chunk was signed and submitted again.
    expect(signTransaction.mock.calls.length - signCallsBeforeResume).toBe(1);
    expect(postCount).toBe(1);
  });

  it("reloads the account and rebuilds unsent chunks on tx_bad_seq", async () => {
    const rows = makeRows(1);
    let accountFetches = 0;
    let postAttempts = 0;
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url.includes("/accounts/")) {
        accountFetches++;
        return jsonResponse(200, {
          sequence: accountFetches === 1 ? "100" : "145",
        });
      }
      postAttempts++;
      if (postAttempts === 1) {
        return jsonResponse(400, {
          extras: { result_codes: { transaction: "tx_bad_seq" } },
        });
      }
      return jsonResponse(200, { hash: "hash_after_reload", ledger: 1 });
    }) as unknown as typeof fetch;

    const result = await submitBatchChunks(
      createOptions({
        rows,
        fetchImpl,
        signTransaction: vi.fn(async (xdr: string) => xdr),
      }),
    );

    expect(result.completed).toBe(true);
    expect(accountFetches).toBe(2);
    expect(postAttempts).toBe(2);
    expect(result.progress.chunks[0]).toMatchObject({
      status: "submitted",
      txHash: "hash_after_reload",
      resultCode: "SUCCESS",
    });
  });

  it("maps common Horizon result codes", () => {
    expect(mapHorizonResultCode("tx_bad_seq")).toMatchObject({
      needsSequenceReload: true,
      retryable: true,
    });
    expect(mapHorizonResultCode("tx_bad_auth")).toMatchObject({
      needsSignature: true,
    });
    expect(mapHorizonResultCode("SUCCESS").message).toMatch(/successfully/i);
  });
});
