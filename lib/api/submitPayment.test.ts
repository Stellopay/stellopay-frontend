import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TransactionBuilder } from "@stellar/stellar-sdk";

import type { HorizonAccount } from "@/lib/stellar/horizon";
import { HorizonAccountNotFoundError } from "@/lib/stellar/horizon";

vi.mock("@/lib/stellar/horizon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stellar/horizon")>()),
  getAccount: vi.fn(),
}));

vi.mock("@/lib/stellar/freighter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stellar/freighter")>()),
  signFreighterTransaction: vi.fn(),
}));

import { getAccount } from "@/lib/stellar/horizon";
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import { submitPayment } from "./payments";

const SENDER = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const RECIPIENT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

function balance(
  assetCode: string,
  assetType: "native" | "credit_alphanum4",
  assetIssuer: string | null,
  amount: string,
) {
  return {
    assetCode,
    assetType,
    assetIssuer,
    balance: amount,
    limit: assetType === "native" ? null : "922337203685.4775807",
    isAuthorized: assetType === "native" ? null : true,
    buyingLiabilities: "0",
    sellingLiabilities: "0",
  };
}

const usdcBalance = balance("USDC", "credit_alphanum4", ISSUER, "50.0000000");

const senderAccount: HorizonAccount = {
  id: SENDER,
  accountId: SENDER,
  sequence: "100",
  subentryCount: 1,
  balances: [
    balance("XLM", "native", null, "100.0000000"),
    usdcBalance,
  ],
  trustlines: [usdcBalance],
  nativeBalance: "100.0000000",
  nativeSellingLiabilities: "0",
  spendableBalance: "99.0000000",
};

const fundedRecipient: HorizonAccount = {
  id: RECIPIENT,
  accountId: RECIPIENT,
  sequence: "1",
  subentryCount: 1,
  balances: [
    balance("XLM", "native", null, "5.0000000"),
    usdcBalance,
  ],
  trustlines: [usdcBalance],
  nativeBalance: "5.0000000",
  nativeSellingLiabilities: "0",
  spendableBalance: "4.0000000",
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

function installFetch(transactionResponses: Array<{ status: number; body: unknown }>) {
  const queue = [...transactionResponses];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/fee_stats")) {
      return jsonResponse({ last_ledger_base_fee: "100" });
    }
    if (url.endsWith("/transactions")) {
      const next = queue.shift();
      if (!next) throw new Error("Unexpected transaction submission");
      return jsonResponse(next.body, next.status);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.mocked(getAccount).mockReset();
  vi.mocked(signFreighterTransaction).mockReset();
  vi.mocked(signFreighterTransaction).mockResolvedValue("SIGNED_XDR");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("submitPayment (real Stellar adapter)", () => {
  it("builds, signs with Freighter, submits to Horizon, and returns hash + ledger", async () => {
    vi.mocked(getAccount).mockImplementation(async (address) => {
      if (address === SENDER) return senderAccount;
      if (address === RECIPIENT) return fundedRecipient;
      throw new Error("unexpected account");
    });
    const fetchMock = installFetch([
      { status: 200, body: { hash: "REAL_HASH", ledger: 12345 } },
    ]);

    const result = await submitPayment({
      senderAddress: SENDER,
      recipient: RECIPIENT,
      assetCode: "XLM",
      amount: "5",
      memo: "Invoice",
      networkId: "testnet",
    });

    expect(result).toMatchObject({
      txHash: "REAL_HASH",
      ledger: 12345,
      recipient: RECIPIENT,
      senderAddress: SENDER,
      assetCode: "XLM",
      amount: "5",
      feeXlm: "0.00001",
      memo: "Invoice",
      networkId: "testnet",
      status: "Completed",
    });
    expect(signFreighterTransaction).toHaveBeenCalledWith(
      expect.any(String),
      TESTNET_PASSPHRASE,
      SENDER,
    );
    const postCall = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith("/transactions"),
    );
    expect(postCall?.[1]).toMatchObject({
      method: "POST",
      body: "tx=SIGNED_XDR",
    });
  });

  it("uses createAccount for an unfunded XLM destination", async () => {
    vi.mocked(getAccount).mockImplementation(async (address) => {
      if (address === SENDER) return senderAccount;
      throw new HorizonAccountNotFoundError(RECIPIENT);
    });
    installFetch([{ status: 200, body: { hash: "CREATE_HASH", ledger: 7 } }]);

    const result = await submitPayment({
      senderAddress: SENDER,
      recipient: RECIPIENT,
      assetCode: "XLM",
      amount: "2",
      networkId: "testnet",
    });

    expect(result.txHash).toBe("CREATE_HASH");
    const unsignedXdr = vi.mocked(signFreighterTransaction).mock.calls[0][0];
    const tx = TransactionBuilder.fromXDR(unsignedXdr, TESTNET_PASSPHRASE);
    expect(tx.operations[0]).toMatchObject({
      type: "createAccount",
      destination: RECIPIENT,
      startingBalance: "2",
    });
  });

  it("rejects non-XLM sends to an unfunded destination before signing", async () => {
    vi.mocked(getAccount).mockImplementation(async (address) => {
      if (address === SENDER) return senderAccount;
      throw new HorizonAccountNotFoundError(RECIPIENT);
    });
    installFetch([]);

    await expect(
      submitPayment({
        senderAddress: SENDER,
        recipient: RECIPIENT,
        assetCode: "USDC",
        amount: "5",
        networkId: "testnet",
      }),
    ).rejects.toMatchObject({
      code: "validation",
      message: expect.stringMatching(/unfunded/i),
    });
    expect(signFreighterTransaction).not.toHaveBeenCalled();
  });

  it("rejects a non-native asset when the recipient lacks a trustline", async () => {
    vi.mocked(getAccount).mockImplementation(async (address) => {
      if (address === SENDER) return senderAccount;
      return { ...fundedRecipient, trustlines: [] };
    });
    installFetch([]);

    await expect(
      submitPayment({
        senderAddress: SENDER,
        recipient: RECIPIENT,
        assetCode: "USDC",
        amount: "5",
        networkId: "testnet",
      }),
    ).rejects.toMatchObject({
      code: "op_no_trust",
      message: expect.stringMatching(/trustline/i),
    });
    expect(signFreighterTransaction).not.toHaveBeenCalled();
  });

  it("retries exactly once on tx_bad_seq with a refreshed sequence", async () => {
    let senderCalls = 0;
    vi.mocked(getAccount).mockImplementation(async (address) => {
      if (address === SENDER) {
        senderCalls += 1;
        return { ...senderAccount, sequence: String(100 + senderCalls) };
      }
      return fundedRecipient;
    });
    installFetch([
      {
        status: 400,
        body: { extras: { result_codes: { transaction: "tx_bad_seq" } } },
      },
      { status: 200, body: { hash: "RETRIED_HASH", ledger: 44 } },
    ]);

    const result = await submitPayment({
      senderAddress: SENDER,
      recipient: RECIPIENT,
      assetCode: "XLM",
      amount: "1",
      networkId: "testnet",
    });

    expect(result.txHash).toBe("RETRIED_HASH");
    expect(signFreighterTransaction).toHaveBeenCalledTimes(2);
    expect(senderCalls).toBe(2);
  });

  it("maps Horizon op_underfunded to a specific PaymentApiError code", async () => {
    vi.mocked(getAccount).mockImplementation(async (address) => {
      if (address === SENDER) return senderAccount;
      return fundedRecipient;
    });
    installFetch([
      {
        status: 400,
        body: {
          extras: {
            result_codes: {
              transaction: "tx_failed",
              operations: ["op_underfunded"],
            },
          },
        },
      },
    ]);

    await expect(
      submitPayment({
        senderAddress: SENDER,
        recipient: RECIPIENT,
        assetCode: "XLM",
        amount: "100",
        networkId: "testnet",
      }),
    ).rejects.toMatchObject({
      code: "op_underfunded",
      message: expect.stringMatching(/insufficient balance/i),
    });
  });
});
