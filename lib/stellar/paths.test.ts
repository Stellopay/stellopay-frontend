import { afterEach, describe, expect, it, vi } from "vitest";
import type { Network } from "@/types/wallet";
import {
  buildPathPaymentOperation,
  buildPathQuoteUrl,
  createPathQuoteScheduler,
  fetchPathQuote,
  getQuoteBounds,
  getQuoteRate,
  isPathPaymentReQuoteError,
  isPathQuoteStale,
  parsePathsResponse,
  PathQuoteError,
  PATH_QUOTE_DEBOUNCE_MS,
  PATH_QUOTE_TTL_MS,
  type PathQuote,
} from "./paths";

const SENDER = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const RECIPIENT = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const ISSUER = "GD5J6HLF5666X4AZLTFTXLY46J5SW7EXRKBLEYPJP33S33MXZGV6CWFN";
const TESTNET: Network = { id: "testnet", name: "Testnet" };

const strictSendRecord = {
  source_asset_type: "credit_alphanum4",
  source_asset_code: "USDC",
  source_asset_issuer: ISSUER,
  source_amount: "100.0000000",
  destination_asset_type: "native",
  destination_amount: "250.0000000",
  path: [
    {
      asset_type: "credit_alphanum4",
      asset_code: "EURC",
      asset_issuer: ISSUER,
    },
  ],
};

const strictReceiveRecord = {
  source_asset_type: "credit_alphanum4",
  source_asset_code: "USDC",
  source_asset_issuer: ISSUER,
  source_amount: "40.0000000",
  destination_asset_type: "native",
  destination_amount: "100.0000000",
  path: [],
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: vi.fn().mockResolvedValue(body),
  } as unknown as Response;
}

describe("path quote parsing", () => {
  it("parses a strict-send response and normalizes assets/path", () => {
    const quote = parsePathsResponse(
      { _embedded: { records: [strictSendRecord] } },
      "strict-send",
      1_000,
    );
    expect(quote).toEqual({
      mode: "strict-send",
      sourceAsset: { code: "USDC", issuer: ISSUER },
      sourceAmount: "100.0000000",
      destinationAsset: { code: "XLM", issuer: null },
      destinationAmount: "250.0000000",
      path: [{ code: "EURC", issuer: ISSUER }],
      fetchedAt: 1_000,
    });
  });

  it("returns null when Horizon finds no path", () => {
    expect(
      parsePathsResponse({ _embedded: { records: [] } }, "strict-receive"),
    ).toBeNull();
  });

  it("rejects malformed responses with a typed error", () => {
    expect(() =>
      parsePathsResponse({ _embedded: { records: [{ source_amount: "1" }] } }, "strict-send"),
    ).toThrow(PathQuoteError);
    try {
      parsePathsResponse({ nope: true }, "strict-send");
    } catch (error) {
      expect(error).toMatchObject({ code: "invalid_response" });
    }
  });

  it("computes the conversion rate from bigint stroops", () => {
    const quote = parsePathsResponse(
      { _embedded: { records: [strictSendRecord] } },
      "strict-send",
    )!;
    expect(getQuoteRate(quote)).toBe("2.5");
  });

  it("applies slippage bounds per mode", () => {
    const sendQuote = parsePathsResponse(
      { _embedded: { records: [strictSendRecord] } },
      "strict-send",
    )!;
    expect(getQuoteBounds(sendQuote, 100)).toEqual({
      sourceAmount: "100.0000000",
      sendAmount: "100.0000000",
      sendMax: "100.0000000",
      destinationAmount: "250.0000000",
      destMin: "247.5",
    });

    const receiveQuote = parsePathsResponse(
      { _embedded: { records: [strictReceiveRecord] } },
      "strict-receive",
    )!;
    expect(getQuoteBounds(receiveQuote, 100)).toEqual({
      sourceAmount: "40.0000000",
      sendAmount: "40.0000000",
      sendMax: "40.4",
      destinationAmount: "100.0000000",
      destMin: "100.0000000",
    });
  });

  it("treats quotes at or past the TTL as stale", () => {
    const quote = { fetchedAt: 10_000 };
    expect(isPathQuoteStale(quote, 10_000 + PATH_QUOTE_TTL_MS - 1)).toBe(false);
    expect(isPathQuoteStale(quote, 10_000 + PATH_QUOTE_TTL_MS)).toBe(true);
  });
});

describe("Horizon path request URLs", () => {
  it("builds strict-send with source_amount and destination_assets", () => {
    const url = new URL(
      buildPathQuoteUrl({
        network: TESTNET,
        mode: "strict-send",
        sourceAccount: SENDER,
        destinationAccount: RECIPIENT,
        sourceAsset: { code: "USDC", issuer: ISSUER },
        destinationAsset: { code: "XLM", issuer: null },
        amount: "100.0000000",
      }),
    );
    expect(url.origin).toBe("https://horizon-testnet.stellar.org");
    expect(url.pathname).toBe("/paths/strict-send");
    expect(url.searchParams.get("source_asset_type")).toBe("credit_alphanum4");
    expect(url.searchParams.get("source_asset_code")).toBe("USDC");
    expect(url.searchParams.get("source_asset_issuer")).toBe(ISSUER);
    expect(url.searchParams.get("source_amount")).toBe("100");
    expect(url.searchParams.get("destination_assets")).toBe("native");
    expect(url.searchParams.has("destination_account")).toBe(false);
  });

  it("builds strict-receive with source_account and destination_amount", () => {
    const url = new URL(
      buildPathQuoteUrl({
        network: TESTNET,
        mode: "strict-receive",
        sourceAccount: SENDER,
        destinationAccount: RECIPIENT,
        sourceAsset: { code: "USDC", issuer: ISSUER },
        destinationAsset: { code: "USDC", issuer: ISSUER },
        amount: "5.5",
      }),
    );
    expect(url.pathname).toBe("/paths/strict-receive");
    expect(url.searchParams.get("source_account")).toBe(SENDER);
    expect(url.searchParams.get("destination_asset_type")).toBe(
      "credit_alphanum4",
    );
    expect(url.searchParams.get("destination_asset_code")).toBe("USDC");
    expect(url.searchParams.get("destination_asset_issuer")).toBe(ISSUER);
    expect(url.searchParams.get("destination_amount")).toBe("5.5");
  });
});

describe("fetchPathQuote", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const params = {
    network: TESTNET,
    mode: "strict-send" as const,
    sourceAccount: SENDER,
    destinationAccount: RECIPIENT,
    sourceAsset: { code: "USDC", issuer: ISSUER },
    destinationAsset: { code: "XLM", issuer: null },
    amount: "100",
  };

  it("fetches and parses a quote", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ _embedded: { records: [strictSendRecord] } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const quote = await fetchPathQuote(params);
    expect(quote.mode).toBe("strict-send");
    expect(quote.destinationAmount).toBe("250.0000000");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("throws no_path when Horizon returns no records", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ _embedded: { records: [] } })),
    );
    await expect(fetchPathQuote(params)).rejects.toMatchObject({
      code: "no_path",
    });
  });

  it("maps HTTP failures to PathQuoteError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({}, 503)),
    );
    await expect(fetchPathQuote(params)).rejects.toMatchObject({
      code: "http",
      status: 503,
    });
  });

  it("propagates abort", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      fetchPathQuote({ ...params, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("buildPathPaymentOperation", () => {
  const destination = RECIPIENT;

  it("builds pathPaymentStrictSend with destMin from slippage", () => {
    const quote = parsePathsResponse(
      { _embedded: { records: [strictSendRecord] } },
      "strict-send",
    )!;
    const operation = buildPathPaymentOperation({
      quote,
      destination,
      slippageBps: 100,
    });
    expect(operation.body.type).toBe("pathPaymentStrictSend");
    const op = (operation.body as any).pathPaymentStrictSendOp;
    expect(op.sendAmount).toBe(BigInt(1_000_000_000));
    expect(op.destMin).toBe(BigInt(2_475_000_000));
    expect(op.sendAsset.type).toBe("assetTypeCreditAlphanum4");
    expect(op.sendAsset.alphaNum4.assetCode.toString()).toBe("USDC");
    expect(op.destAsset.type).toBe("assetTypeNative");
    expect(op.path).toHaveLength(1);
    expect(op.path[0].alphaNum4.assetCode.toString()).toBe("EURC");
  });

  it("builds pathPaymentStrictReceive with sendMax from slippage", () => {
    const quote = parsePathsResponse(
      { _embedded: { records: [strictReceiveRecord] } },
      "strict-receive",
    )!;
    const operation = buildPathPaymentOperation({
      quote,
      destination,
      slippageBps: 100,
    });
    expect(operation.body.type).toBe("pathPaymentStrictReceive");
    const op = (operation.body as any).pathPaymentStrictReceiveOp;
    expect(op.sendMax).toBe(BigInt(404_000_000));
    expect(op.destAmount).toBe(BigInt(1_000_000_000));
    expect(op.path).toHaveLength(0);
  });
});

describe("isPathPaymentReQuoteError", () => {
  it.each([
    "op_under_dest_min",
    "op_over_source_max",
    "op_too_few_offers",
  ])("detects %s in errors", (code) => {
    expect(isPathPaymentReQuoteError(new Error(`tx failed: ${code}`))).toBe(
      true,
    );
    expect(
      isPathPaymentReQuoteError({ result_codes: { operations: [code] } }),
    ).toBe(true);
  });

  it("ignores unrelated errors", () => {
    expect(isPathPaymentReQuoteError(new Error("network timeout"))).toBe(false);
  });
});

describe("createPathQuoteScheduler", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const baseQuote: PathQuote = {
    mode: "strict-send",
    sourceAsset: { code: "USDC", issuer: ISSUER },
    sourceAmount: "1",
    destinationAsset: { code: "XLM", issuer: null },
    destinationAmount: "2",
    path: [],
    fetchedAt: 0,
  };

  const baseParams = {
    network: TESTNET,
    mode: "strict-send" as const,
    sourceAccount: SENDER,
    destinationAccount: RECIPIENT,
    sourceAsset: { code: "USDC", issuer: ISSUER },
    destinationAsset: { code: "XLM", issuer: null },
    amount: "1",
  };

  it("debounces and replaces pending requests with the latest query", async () => {
    vi.useFakeTimers();
    const fetchQuote = vi.fn(async (params) => ({
      ...baseQuote,
      sourceAmount: params.amount,
      fetchedAt: Date.now(),
    }));
    const scheduler = createPathQuoteScheduler({
      fetchQuote,
      debounceMs: PATH_QUOTE_DEBOUNCE_MS,
    });
    const onQuote = vi.fn();
    const onError = vi.fn();

    scheduler.schedule({ ...baseParams, amount: "1" }, { onQuote, onError });
    await vi.advanceTimersByTimeAsync(PATH_QUOTE_DEBOUNCE_MS - 1);
    expect(fetchQuote).not.toHaveBeenCalled();

    scheduler.schedule({ ...baseParams, amount: "2" }, { onQuote, onError });
    await vi.advanceTimersByTimeAsync(PATH_QUOTE_DEBOUNCE_MS - 1);
    expect(fetchQuote).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchQuote).toHaveBeenCalledTimes(1);
    expect(fetchQuote.mock.calls[0]?.[0].amount).toBe("2");
    expect(onQuote).toHaveBeenCalledTimes(1);
    expect(onQuote.mock.calls[0]?.[0].sourceAmount).toBe("2");
    expect(onError).not.toHaveBeenCalled();
  });

  it("cancels pending timers and aborts in-flight requests", async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    let resolveFetch!: (quote: PathQuote) => void;
    const fetchQuote = vi.fn((params) => {
      capturedSignal = params.signal;
      return new Promise<PathQuote>((resolve) => {
        resolveFetch = resolve;
      });
    });
    const scheduler = createPathQuoteScheduler({ fetchQuote, debounceMs: 300 });
    const onQuote = vi.fn();
    const onError = vi.fn();

    scheduler.schedule(baseParams, { onQuote, onError });
    scheduler.cancel();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchQuote).not.toHaveBeenCalled();

    scheduler.refresh(baseParams, { onQuote, onError });
    expect(fetchQuote).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);
    scheduler.cancel();
    expect(capturedSignal?.aborted).toBe(true);
    resolveFetch(baseQuote);
    await Promise.resolve();
    await Promise.resolve();
    expect(onQuote).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("refresh aborts the previous in-flight request and ignores its result", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const resolvers: Array<(quote: PathQuote) => void> = [];
    const fetchQuote = vi.fn((params) => {
      signals.push(params.signal!);
      return new Promise<PathQuote>((resolve) => {
        resolvers.push(resolve);
      });
    });
    const scheduler = createPathQuoteScheduler({ fetchQuote, debounceMs: 300 });
    const onQuote = vi.fn();

    scheduler.refresh({ ...baseParams, amount: "1" }, { onQuote, onError: vi.fn() });
    scheduler.refresh({ ...baseParams, amount: "2" }, { onQuote, onError: vi.fn() });
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    resolvers[0]?.({ ...baseQuote, sourceAmount: "1" });
    resolvers[1]?.({ ...baseQuote, sourceAmount: "2" });
    await vi.advanceTimersByTimeAsync(0);
    expect(onQuote).toHaveBeenCalledTimes(1);
    expect(onQuote.mock.calls[0]?.[0].sourceAmount).toBe("2");
  });

  it("reports quote errors", async () => {
    vi.useFakeTimers();
    const fetchQuote = vi
      .fn()
      .mockRejectedValue(new PathQuoteError("No path", "no_path"));
    const scheduler = createPathQuoteScheduler({ fetchQuote, debounceMs: 300 });
    const onError = vi.fn();
    scheduler.schedule(baseParams, { onQuote: vi.fn(), onError });
    await vi.advanceTimersByTimeAsync(300);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
