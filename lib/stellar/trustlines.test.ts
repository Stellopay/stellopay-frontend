import { describe, expect, it } from "vitest";
import {
  calculateReserveImpact,
  canRemoveTrustline,
  validateTrustlineAsset,
} from "./trustlines";

describe("trustline reserve and eligibility", () => {
  it("previews a 0.5 XLM reserve increase", () => {
    expect(calculateReserveImpact("12", 2, "0")).toEqual({
      reserveIncrease: "0.5",
      spendableAfter: "9.5",
    });
  });

  it("allows removal only when balance and liabilities are zero", () => {
    expect(canRemoveTrustline({
      balance: "0",
      buyingLiabilities: "0",
      sellingLiabilities: "0",
    }).eligible).toBe(true);

    expect(canRemoveTrustline({
      balance: "0.0000001",
      buyingLiabilities: "0",
      sellingLiabilities: "0",
    }).eligible).toBe(false);

    expect(canRemoveTrustline({
      balance: "0",
      buyingLiabilities: "0",
      sellingLiabilities: "1",
    }).eligible).toBe(false);
  });

  it("rejects invalid asset codes and non-G issuer addresses", () => {
    expect(() => validateTrustlineAsset("BAD-CODE", "GABC")).toThrow();
    expect(() => validateTrustlineAsset("USDC", "SABC")).toThrow();
  });
});
