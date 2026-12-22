// @vitest-environment node
import {
  Account,
  BASE_FEE,
  nativeToScVal,
  rpc,
  scValToNative,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSorobanClient,
  SIMULATION_SOURCE_ACCOUNT,
} from "./client";
import type { SorobanConfig } from "./config";
import {
  PayrollError,
  SorobanPollTimeoutError,
  SorobanSimulationError,
  SorobanTransactionError,
  StellopayContractError,
} from "./errors";

const { mockSignFreighterTransaction } = vi.hoisted(() => ({
  mockSignFreighterTransaction: vi.fn(),
}));

vi.mock("@/lib/stellar/freighter", () => ({
  signFreighterTransaction: mockSignFreighterTransaction,
}));

const TEST_CONFIG: SorobanConfig = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
  contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
};

const SOURCE_ADDRESS =
  "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

function makeMockServer() {
  return {
    getAccount: vi.fn(),
    simulateTransaction: vi.fn(),
    prepareTransaction: vi.fn(),
    sendTransaction: vi.fn(),
    getTransaction: vi.fn(),
  };
}

function makeDummyTx(source = SIMULATION_SOURCE_ACCOUNT) {
  return new TransactionBuilder(new Account(source, "1"), {
    fee: BASE_FEE,
    networkPassphrase: TEST_CONFIG.passphrase,
  })
    .setTimeout(30)
    .build();
}

describe("lib/soroban/client", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockSignFreighterTransaction.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe("simulateRead", () => {
    it("simulates a read call and decodes the retval", async () => {
      const server = makeMockServer();
      server.simulateTransaction.mockResolvedValue({
        id: "sim-1",
        latestLedger: 123,
        events: [],
        result: {
          retval: nativeToScVal(42, { type: "u32" }),
          auth: [],
        },
        transactionData: "",
        minResourceFee: "100",
        cost: { cpuInsns: "1000", memBytes: "100" },
        _parsed: true,
      });

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
      });

      const count = await client.simulateRead("get_milestone_count", [], {
        decode: (val) => Number(scValToNative(val)),
      });

      expect(count).toBe(42);
      expect(server.simulateTransaction).toHaveBeenCalledTimes(1);
    });

    it("maps contract error codes in simulation errors to StellopayContractError", async () => {
      const server = makeMockServer();
      server.simulateTransaction.mockResolvedValue({
        id: "sim-err",
        latestLedger: 123,
        events: [],
        error: "HostError: Error(Contract, #7)",
        _parsed: true,
      });

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
      });

      await expect(client.simulateRead("get_agreement")).rejects.toMatchObject({
        name: "StellopayContractError",
        code: PayrollError.AgreementNotFound,
        errorName: "AgreementNotFound",
      });
    });

    it("throws SorobanSimulationError for non-contract simulation failures", async () => {
      const server = makeMockServer();
      server.simulateTransaction.mockResolvedValue({
        id: "sim-err-2",
        latestLedger: 123,
        events: [],
        error: "Unexpected host trap",
        _parsed: true,
      });

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
      });

      await expect(client.simulateRead("is_emergency_paused")).rejects.toThrow(
        SorobanSimulationError,
      );
    });

    it("throws AbortError when signal is already aborted", async () => {
      const server = makeMockServer();
      const controller = new AbortController();
      controller.abort();

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
      });

      await expect(
        client.simulateRead("is_emergency_paused", [], {
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(server.simulateTransaction).not.toHaveBeenCalled();
    });
  });

  describe("invokeContract", () => {
    it("runs prepare -> sign -> send -> poll with backoff until SUCCESS", async () => {
      const server = makeMockServer();
      const preparedTx = makeDummyTx(SOURCE_ADDRESS);
      const signedXdr = preparedTx.toXDR();

      server.getAccount.mockResolvedValue(new Account(SOURCE_ADDRESS, "1"));
      server.prepareTransaction.mockResolvedValue(preparedTx);
      mockSignFreighterTransaction.mockResolvedValue(signedXdr);
      server.sendTransaction.mockResolvedValue({
        status: "PENDING",
        hash: "abc123",
        latestLedger: 10,
        latestLedgerCloseTime: 1000,
      });
      server.getTransaction
        .mockResolvedValueOnce({
          status: rpc.Api.GetTransactionStatus.NOT_FOUND,
          latestLedger: 10,
          latestLedgerCloseTime: 1000,
          oldestLedger: 1,
          oldestLedgerCloseTime: 100,
        })
        .mockResolvedValueOnce({
          status: rpc.Api.GetTransactionStatus.SUCCESS,
          latestLedger: 11,
          latestLedgerCloseTime: 1005,
          oldestLedger: 1,
          oldestLedgerCloseTime: 100,
          ledger: 11,
          createdAt: 1005,
          applicationOrder: 1,
          feeBump: false,
          envelopeXdr: "",
          resultXdr: "",
          resultMetaXdr: "",
          txHash: "abc123",
          returnValue: nativeToScVal(true, { type: "bool" }),
        });

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
        defaultPollIntervalMs: 100,
        defaultMaxPollAttempts: 3,
      });

      const promise = client.invokeContract<boolean>({
        source: SOURCE_ADDRESS,
        method: "activate_agreement",
        args: [nativeToScVal(1n, { type: "u128" })],
      });

      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.status).toBe("SUCCESS");
      expect(result.hash).toBe("abc123");
      expect(result.ledger).toBe(11);
      expect(result.result).toBe(true);
      expect(server.prepareTransaction).toHaveBeenCalledTimes(1);
      expect(mockSignFreighterTransaction).toHaveBeenCalledWith(
        preparedTx.toXDR(),
        TEST_CONFIG.passphrase,
        SOURCE_ADDRESS,
      );
      expect(server.sendTransaction).toHaveBeenCalledTimes(1);
      expect(server.getTransaction).toHaveBeenCalledTimes(2);
    });

    it("throws SorobanTransactionError when sendTransaction returns ERROR", async () => {
      const server = makeMockServer();
      const preparedTx = makeDummyTx(SOURCE_ADDRESS);

      server.getAccount.mockResolvedValue(new Account(SOURCE_ADDRESS, "1"));
      server.prepareTransaction.mockResolvedValue(preparedTx);
      mockSignFreighterTransaction.mockResolvedValue(preparedTx.toXDR());
      server.sendTransaction.mockResolvedValue({
        status: "ERROR",
        hash: "err-hash",
        latestLedger: 10,
        latestLedgerCloseTime: 1000,
        errorResult: "tx_bad_seq",
      });

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
      });

      await expect(
        client.invokeContract({
          source: SOURCE_ADDRESS,
          method: "claim_payroll",
        }),
      ).rejects.toThrow(SorobanTransactionError);
      expect(server.getTransaction).not.toHaveBeenCalled();
    });

    it("throws SorobanTransactionError when polled transaction status is FAILED", async () => {
      const server = makeMockServer();
      const preparedTx = makeDummyTx(SOURCE_ADDRESS);

      server.getAccount.mockResolvedValue(new Account(SOURCE_ADDRESS, "1"));
      server.prepareTransaction.mockResolvedValue(preparedTx);
      mockSignFreighterTransaction.mockResolvedValue(preparedTx.toXDR());
      server.sendTransaction.mockResolvedValue({
        status: "PENDING",
        hash: "fail-hash",
        latestLedger: 10,
        latestLedgerCloseTime: 1000,
      });
      server.getTransaction.mockResolvedValue({
        status: rpc.Api.GetTransactionStatus.FAILED,
        latestLedger: 11,
        latestLedgerCloseTime: 1005,
        oldestLedger: 1,
        oldestLedgerCloseTime: 100,
        ledger: 11,
        createdAt: 1005,
        applicationOrder: 1,
        feeBump: false,
        envelopeXdr: "",
        resultXdr: "FAILED_XDR",
        resultMetaXdr: "",
        txHash: "fail-hash",
      });

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
      });

      await expect(
        client.invokeContract({
          source: SOURCE_ADDRESS,
          method: "raise_dispute",
        }),
      ).rejects.toMatchObject({
        name: "SorobanTransactionError",
        status: "FAILED",
        hash: "fail-hash",
      });
    });

    it("throws StellopayContractError when prepareTransaction fails with Error(Contract, #n)", async () => {
      const server = makeMockServer();
      server.getAccount.mockResolvedValue(new Account(SOURCE_ADDRESS, "1"));
      server.prepareTransaction.mockRejectedValue(
        new Error("HostError: Error(Contract, #24)"),
      );

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
      });

      await expect(
        client.invokeContract({
          source: SOURCE_ADDRESS,
          method: "claim_payroll",
        }),
      ).rejects.toBeInstanceOf(StellopayContractError);
    });

    it("throws SorobanPollTimeoutError when maxPollAttempts is exhausted", async () => {
      const server = makeMockServer();
      const preparedTx = makeDummyTx(SOURCE_ADDRESS);

      server.getAccount.mockResolvedValue(new Account(SOURCE_ADDRESS, "1"));
      server.prepareTransaction.mockResolvedValue(preparedTx);
      mockSignFreighterTransaction.mockResolvedValue(preparedTx.toXDR());
      server.sendTransaction.mockResolvedValue({
        status: "PENDING",
        hash: "timeout-hash",
        latestLedger: 10,
        latestLedgerCloseTime: 1000,
      });
      server.getTransaction.mockResolvedValue({
        status: rpc.Api.GetTransactionStatus.NOT_FOUND,
        latestLedger: 10,
        latestLedgerCloseTime: 1000,
        oldestLedger: 1,
        oldestLedgerCloseTime: 100,
      });

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
        defaultPollIntervalMs: 50,
        defaultMaxPollAttempts: 3,
      });

      const promise = client.invokeContract({
        source: SOURCE_ADDRESS,
        method: "activate_agreement",
      });
      const assertion = expect(promise).rejects.toBeInstanceOf(
        SorobanPollTimeoutError,
      );

      await vi.runAllTimersAsync();
      await assertion;
      expect(server.getTransaction).toHaveBeenCalledTimes(3);
    });

    it("aborts cleanly during polling backoff when AbortSignal fires", async () => {
      const server = makeMockServer();
      const preparedTx = makeDummyTx(SOURCE_ADDRESS);
      const controller = new AbortController();

      server.getAccount.mockResolvedValue(new Account(SOURCE_ADDRESS, "1"));
      server.prepareTransaction.mockResolvedValue(preparedTx);
      mockSignFreighterTransaction.mockResolvedValue(preparedTx.toXDR());
      server.sendTransaction.mockResolvedValue({
        status: "PENDING",
        hash: "abort-hash",
        latestLedger: 10,
        latestLedgerCloseTime: 1000,
      });
      server.getTransaction.mockResolvedValue({
        status: rpc.Api.GetTransactionStatus.NOT_FOUND,
        latestLedger: 10,
        latestLedgerCloseTime: 1000,
        oldestLedger: 1,
        oldestLedgerCloseTime: 100,
      });

      const client = createSorobanClient(TEST_CONFIG, {
        server: server as unknown as rpc.Server,
        defaultPollIntervalMs: 1_000,
        defaultMaxPollAttempts: 5,
      });

      const promise = client.invokeContract({
        source: SOURCE_ADDRESS,
        method: "activate_agreement",
        signal: controller.signal,
      });
      const assertion = expect(promise).rejects.toMatchObject({
        name: "AbortError",
      });

      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await assertion;
    });
  });
});
