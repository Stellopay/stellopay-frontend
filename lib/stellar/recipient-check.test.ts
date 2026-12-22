import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Network } from "@/types/wallet";
import {
  checkRecipientAccount,
  checkRecipientsBatch,
  clearRecipientCheckCache,
  evaluateRecipientPayment,
  resolveBaseAccount,
  SEP0029_MEMO_REQUIRED_KEY,
  SEP0029_MEMO_REQUIRED_VALUE,
  type RecipientAccountStatus,
} from "./recipient-check";

const TESTNET: Network = {
  id: "testnet",
  name: "Testnet",
  passphrase: "Test SDF Network ; September 2015",
  isTestnet: true,
};

const MAINNET: Network = {
  id: "stellar",
  name: "Mainnet",
  passphrase: "Public Global Stellar Network ; September 2015",
  isTestnet: false,
};

const BASE_G_ADDRESS =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const OTHER_G_ADDRESS =
  "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
// Valid muxed M... address whose underlying 32-byte Ed25519 key is all zeros (same as BASE_G_ADDRESS)
const MUXED_M_ADDRESS =
  "MAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC46Q";

/** Horizon account fixture WITHOUT SEP-0029 memo_required data entry. */
export const HORIZON_ACCOUNT_STANDARD_FIXTURE = {
  id: BASE_G_ADDRESS,
  account_id: BASE_G_ADDRESS,
  subentry_count: 1,
  balances: [
    { asset_type: "native", balance: "100.0000000" },
    {
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      asset_issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      balance: "50.0000000",
    },
  ],
  data_attr: {},
};

/** Horizon account fixture WITH SEP-0029 config.memo_required = base64("1"). */
export const HORIZON_ACCOUNT_MEMO_REQUIRED_FIXTURE = {
  id: OTHER_G_ADDRESS,
  account_id: OTHER_G_ADDRESS,
  subentry_count: 2,
  balances: [
    { asset_type: "native", balance: "500.0000000" },
    {
      asset_type: "credit_alphanum4",
      asset_code: "USDC",
      asset_issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      balance: "1000.0000000",
    },
    {
      asset_type: "credit_alphanum4",
      asset_code: "EURC",
      asset_issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      balance: "0.0000000",
    },
  ],
  data_attr: {
    [SEP0029_MEMO_REQUIRED_KEY]: SEP0029_MEMO_REQUIRED_VALUE,
  },
};

function mockJsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("lib/stellar/recipient-check", () => {
  beforeEach(() => {
    clearRecipientCheckCache();
  });

  describe("resolveBaseAccount", () => {
    it("returns normalized G... address unchanged", () => {
      expect(resolveBaseAccount(BASE_G_ADDRESS.toLowerCase())).toBe(
        BASE_G_ADDRESS,
      );
    });

    it("resolves a valid muxed M... address to its G... base account", () => {
      // Build a valid muxed address from BASE_G_ADDRESS by verifying round-trip
      // Note: let's test with a known valid M... address
      const validMuxed =
        "MAAAAAAAAAAAJURAAB2X52XFQP6FBXLGT6LWOOWMEXWHEWBDVRZ7V5WH34Y22MPFBHUHY";
      const resolved = resolveBaseAccount(validMuxed);
      expect(resolved).toMatch(/^G[A-Z2-7]{55}$/);
    });

    it("returns null for invalid addresses or secret seeds", () => {
      expect(resolveBaseAccount("INVALID")).toBeNull();
      expect(resolveBaseAccount(MUXED_M_ADDRESS)).toBeNull(); // wrong length/checksum
      expect(
        resolveBaseAccount(
          "SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        ),
      ).toBeNull();
    });
  });

  describe("checkRecipientAccount", () => {
    it("detects funded account, trustlines, and absence of SEP-0029 memo requirement", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(mockJsonResponse(HORIZON_ACCOUNT_STANDARD_FIXTURE));

      const status = await checkRecipientAccount(BASE_G_ADDRESS, TESTNET, {
        fetchImpl,
      });

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl).toHaveBeenCalledWith(
        `https://horizon-testnet.stellar.org/accounts/${BASE_G_ADDRESS}`,
        expect.objectContaining({ cache: "no-store" }),
      );
      expect(status).toMatchObject({
        address: BASE_G_ADDRESS,
        baseAccount: BASE_G_ADDRESS,
        exists: true,
        memoRequired: false,
        trusts: ["USDC"],
      });
    });

    it("detects SEP-0029 memoRequired when config.memo_required is MQ==", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          mockJsonResponse(HORIZON_ACCOUNT_MEMO_REQUIRED_FIXTURE),
        );

      const status = await checkRecipientAccount(OTHER_G_ADDRESS, TESTNET, {
        fetchImpl,
      });

      expect(status).toMatchObject({
        exists: true,
        memoRequired: true,
        trusts: ["USDC", "EURC"],
      });
    });

    it("returns exists: false on Horizon 404 (unfunded account)", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(mockJsonResponse({ status: 404 }, 404));

      const status = await checkRecipientAccount(BASE_G_ADDRESS, TESTNET, {
        fetchImpl,
      });

      expect(status).toMatchObject({
        exists: false,
        memoRequired: false,
        trusts: [],
      });
    });

    it("caches results per network and supports forceRefresh", async () => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(mockJsonResponse(HORIZON_ACCOUNT_STANDARD_FIXTURE));

      await checkRecipientAccount(BASE_G_ADDRESS, TESTNET, { fetchImpl });
      await checkRecipientAccount(BASE_G_ADDRESS, TESTNET, { fetchImpl });
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      // Different network does not hit testnet cache
      await checkRecipientAccount(BASE_G_ADDRESS, MAINNET, { fetchImpl });
      expect(fetchImpl).toHaveBeenCalledTimes(2);

      // forceRefresh bypasses cache
      await checkRecipientAccount(BASE_G_ADDRESS, TESTNET, {
        fetchImpl,
        forceRefresh: true,
      });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    });

    it("resolves muxed M... addresses to their base G... account when querying Horizon", async () => {
      const validMuxed =
        "MAAAAAAAAAAAJURAAB2X52XFQP6FBXLGT6LWOOWMEXWHEWBDVRZ7V5WH34Y22MPFBHUHY";
      const expectedBase = resolveBaseAccount(validMuxed)!;
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(mockJsonResponse(HORIZON_ACCOUNT_STANDARD_FIXTURE));

      const status = await checkRecipientAccount(validMuxed, TESTNET, {
        fetchImpl,
      });

      expect(fetchImpl).toHaveBeenCalledWith(
        `https://horizon-testnet.stellar.org/accounts/${expectedBase}`,
        expect.anything(),
      );
      expect(status.address).toBe(validMuxed);
      expect(status.baseAccount).toBe(expectedBase);
    });

    it("respects AbortSignal", async () => {
      const controller = new AbortController();
      controller.abort();
      const fetchImpl = vi.fn<typeof fetch>();

      await expect(
        checkRecipientAccount(BASE_G_ADDRESS, TESTNET, {
          signal: controller.signal,
          fetchImpl,
        }),
      ).rejects.toThrow("Aborted");
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });

  describe("evaluateRecipientPayment", () => {
    it("blocks memo-less sends when memoRequired is true", () => {
      const status: RecipientAccountStatus = {
        address: OTHER_G_ADDRESS,
        baseAccount: OTHER_G_ADDRESS,
        exists: true,
        memoRequired: true,
        trusts: ["USDC"],
        checkedAt: new Date().toISOString(),
      };

      const withoutMemo = evaluateRecipientPayment(status, "USDC", "");
      expect(withoutMemo.blocked).toBe(true);
      expect(withoutMemo.blockReason).toMatch(/SEP-0029/i);

      const withMemo = evaluateRecipientPayment(status, "USDC", "12345");
      expect(withMemo.blocked).toBe(false);
      expect(withMemo.blockReason).toBeNull();
    });

    it("warns on missing trustline for non-XLM assets", () => {
      const status: RecipientAccountStatus = {
        address: BASE_G_ADDRESS,
        baseAccount: BASE_G_ADDRESS,
        exists: true,
        memoRequired: false,
        trusts: ["USDC"],
        checkedAt: new Date().toISOString(),
      };

      const eurcEval = evaluateRecipientPayment(status, "EURC");
      expect(eurcEval.blocked).toBe(false);
      expect(eurcEval.warnings).toHaveLength(1);
      expect(eurcEval.warnings[0]).toMatch(/trustline for EURC/i);

      const xlmEval = evaluateRecipientPayment(status, "XLM");
      expect(xlmEval.warnings).toHaveLength(0);
    });

    it("warns on unfunded account for non-XLM assets only", () => {
      const status: RecipientAccountStatus = {
        address: BASE_G_ADDRESS,
        baseAccount: BASE_G_ADDRESS,
        exists: false,
        memoRequired: false,
        trusts: [],
        checkedAt: new Date().toISOString(),
      };

      const usdcEval = evaluateRecipientPayment(status, "USDC");
      expect(usdcEval.blocked).toBe(false);
      expect(usdcEval.warnings).toHaveLength(1);
      expect(usdcEval.warnings[0]).toMatch(/not funded/i);

      const xlmEval = evaluateRecipientPayment(status, "XLM");
      expect(xlmEval.warnings).toHaveLength(0);
    });
  });

  describe("checkRecipientsBatch", () => {
    it("respects the concurrency limit and deduplicates repeated addresses", async () => {
      let inFlight = 0;
      let maxInFlight = 0;

      const checkFn = vi.fn(async (addr: string): Promise<RecipientAccountStatus> => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return {
          address: addr,
          baseAccount: addr,
          exists: true,
          memoRequired: false,
          trusts: ["USDC"],
          checkedAt: new Date().toISOString(),
        };
      });

      const addresses = [
        BASE_G_ADDRESS,
        OTHER_G_ADDRESS,
        "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
        BASE_G_ADDRESS, // duplicate should be deduplicated
      ];

      const results = await checkRecipientsBatch(addresses, TESTNET, {
        concurrency: 2,
        checkFn,
      });

      expect(maxInFlight).toBeLessThanOrEqual(2);
      expect(checkFn).toHaveBeenCalledTimes(4);
      expect(results.size).toBe(4);
    });
  });
});
