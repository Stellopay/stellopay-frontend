import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildPaymentTransaction,
  DEFAULT_BASE_FEE_STROOPS,
  extractBaseFee,
  extractHorizonResultCodes,
  fetchBaseFee,
  getNetworkPassphrase,
  HorizonSubmissionError,
  isBadSequenceError,
  mapHorizonResultCodes,
  PAYMENT_TIMEOUT_SECONDS,
  submitSignedTransaction,
} from "./payments";

const SENDER = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const RECIPIENT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("getNetworkPassphrase", () => {
  it("maps supported network ids to their Stellar passphrases", () => {
    expect(getNetworkPassphrase("stellar")).toBe(
      "Public Global Stellar Network ; September 2015",
    );
    expect(getNetworkPassphrase("testnet")).toBe(TESTNET_PASSPHRASE);
    expect(getNetworkPassphrase("futurenet")).toBe(
      "Test SDF Future Network ; October 2022",
    );
  });

  it("rejects unsupported networks", () => {
    expect(() => getNetworkPassphrase("unknown")).toThrow(
      /unsupported stellar network/i,
    );
  });
});

describe("fee_stats base fee extraction", () => {
  it("prefers last_ledger_base_fee", () => {
    expect(
      extractBaseFee({
        last_ledger_base_fee: "250",
        fee_charged: { mode: "500" },
        max_fee: { mode: "900" },
      }),
    ).toBe("250");
  });

  it("falls back to observed fee modes and then the protocol default", () => {
    expect(extractBaseFee({ fee_charged: { mode: "300" } })).toBe("300");
    expect(extractBaseFee({ max_fee: { mode: "400" } })).toBe("400");
    expect(extractBaseFee({})).toBe(DEFAULT_BASE_FEE_STROOPS);
    expect(extractBaseFee({ last_ledger_base_fee: "0" })).toBe(
      DEFAULT_BASE_FEE_STROOPS,
    );
  });

  it("fetches fee_stats from the network's Horizon endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({ last_ledger_base_fee: "150" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchBaseFee("testnet")).resolves.toBe("150");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://horizon-testnet.stellar.org/fee_stats",
      expect.objectContaining({
        headers: { Accept: "application/json" },
        cache: "no-store",
      }),
    );
  });
});

describe("buildPaymentTransaction", () => {
  it("builds a native XLM payment with memo, base fee, and 5-minute timeout", () => {
    vi.useFakeTimers();
    const nowSeconds = 1_700_000_000;
    vi.setSystemTime(new Date(nowSeconds * 1000));

    const tx = buildPaymentTransaction({
      sourceAddress: SENDER,
      sequence: "42",
      destination: RECIPIENT,
      assetCode: "XLM",
      amount: "10.5",
      memo: "Invoice #1405",
      baseFeeStroops: "150",
      networkPassphrase: TESTNET_PASSPHRASE,
    });

    expect(tx.fee).toBe("150");
    expect(tx.memo.type).toBe("text");
    expect(String(tx.memo.value)).toBe("Invoice #1405");
    expect(tx.timeBounds?.maxTime).toBe(
      String(nowSeconds + PAYMENT_TIMEOUT_SECONDS),
    );
    expect(tx.operations).toHaveLength(1);
    expect(tx.operations[0]).toMatchObject({
      type: "payment",
      destination: RECIPIENT,
      amount: "10.5",
    });
  });

  it("builds a non-native payment using the asset issuer", () => {
    const tx = buildPaymentTransaction({
      sourceAddress: SENDER,
      sequence: "7",
      destination: RECIPIENT,
      assetCode: "usdc",
      assetIssuer: ISSUER,
      amount: "25",
      baseFeeStroops: "100",
      networkPassphrase: TESTNET_PASSPHRASE,
    });

    const operation = tx.operations[0] as {
      type: string;
      asset: { code: string; issuer: string };
    };
    expect(operation.type).toBe("payment");
    expect(operation.asset.code).toBe("USDC");
    expect(operation.asset.issuer).toBe(ISSUER);
  });

  it("builds createAccount for unfunded XLM destinations", () => {
    const tx = buildPaymentTransaction({
      sourceAddress: SENDER,
      sequence: "8",
      destination: RECIPIENT,
      assetCode: "XLM",
      amount: "1",
      baseFeeStroops: "100",
      networkPassphrase: TESTNET_PASSPHRASE,
      createAccount: true,
    });

    expect(tx.operations[0]).toMatchObject({
      type: "createAccount",
      destination: RECIPIENT,
      startingBalance: "1",
    });
  });

  it("rejects non-native payments without an issuer", () => {
    expect(() =>
      buildPaymentTransaction({
        sourceAddress: SENDER,
        sequence: "9",
        destination: RECIPIENT,
        assetCode: "USDC",
        amount: "5",
        baseFeeStroops: "100",
        networkPassphrase: TESTNET_PASSPHRASE,
      }),
    ).toThrow(/issuer/i);
  });
});

describe("Horizon result code mapping", () => {
  it.each([
    ["op_underfunded", /insufficient balance/i],
    ["op_no_trust", /trustline/i],
    ["op_no_destination", /does not exist/i],
    ["tx_insufficient_fee", /fee was too low/i],
    ["tx_bad_seq", /sequence number/i],
  ] as const)("maps %s to a specific message", (code, pattern) => {
    const mapped = mapHorizonResultCodes({ transaction: code });
    expect(mapped.code).toBe(code);
    expect(mapped.message).toMatch(pattern);
  });

  it("prefers operation result codes over the generic tx_failed code", () => {
    const mapped = mapHorizonResultCodes({
      transaction: "tx_failed",
      operations: ["op_no_trust"],
    });
    expect(mapped.code).toBe("op_no_trust");
    expect(mapped.message).toMatch(/trustline/i);
  });

  it("maps unknown codes to a network error", () => {
    const mapped = mapHorizonResultCodes({ transaction: "tx_something_new" });
    expect(mapped.code).toBe("network");
  });

  it("extracts result codes from Horizon error extras", () => {
    expect(
      extractHorizonResultCodes({
        extras: {
          result_codes: {
            transaction: "tx_failed",
            operations: ["op_underfunded"],
          },
        },
      }),
    ).toEqual({
      transaction: "tx_failed",
      operations: ["op_underfunded"],
    });
    expect(extractHorizonResultCodes({})).toBeNull();
  });
});

describe("submitSignedTransaction", () => {
  it("POSTs the signed envelope and returns the real hash and ledger", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({ hash: "abc123", ledger: 5123456 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      submitSignedTransaction({
        signedXdr: "SIGNED_XDR",
        networkId: "testnet",
      }),
    ).resolves.toEqual({ hash: "abc123", ledger: 5123456 });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://horizon-testnet.stellar.org/transactions");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("tx=SIGNED_XDR");
  });

  it("throws HorizonSubmissionError carrying result_codes on rejection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        jsonResponse(
          {
            extras: {
              result_codes: {
                transaction: "tx_failed",
                operations: ["op_no_trust"],
              },
            },
          },
          400,
        ),
      ),
    );

    await expect(
      submitSignedTransaction({
        signedXdr: "SIGNED_XDR",
        networkId: "testnet",
      }),
    ).rejects.toMatchObject({
      name: "HorizonSubmissionError",
      status: 400,
      resultCodes: {
        transaction: "tx_failed",
        operations: ["op_no_trust"],
      },
    });
  });

  it("detects tx_bad_seq so callers can retry once", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        jsonResponse(
          { extras: { result_codes: { transaction: "tx_bad_seq" } } },
          400,
        ),
      ),
    );

    let caught: unknown;
    try {
      await submitSignedTransaction({
        signedXdr: "SIGNED_XDR",
        networkId: "testnet",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(HorizonSubmissionError);
    expect(isBadSequenceError(caught as HorizonSubmissionError)).toBe(true);
  });

  it("does not call fetch when the signal is already aborted", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    controller.abort();

    await expect(
      submitSignedTransaction({
        signedXdr: "SIGNED_XDR",
        networkId: "testnet",
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
