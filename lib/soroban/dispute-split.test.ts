// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  formatBigIntAmount,
  getRemainingEscrowBalance,
  parseAmountToBigInt,
  validateDisputeSplit,
} from "./dispute-split";

describe("dispute-split bigint math", () => {
  describe("getRemainingEscrowBalance", () => {
    it("computes total_amount - paid_amount exactly", () => {
      expect(
        getRemainingEscrowBalance(BigInt("1000000000"), BigInt("250000000")),
      ).toBe(BigInt("750000000"));
    });

    it("returns 0 when paid_amount equals or exceeds total_amount", () => {
      expect(getRemainingEscrowBalance(BigInt(500), BigInt(500))).toBe(BigInt(0));
      expect(getRemainingEscrowBalance(BigInt(500), BigInt(600))).toBe(BigInt(0));
    });

    it("handles values larger than Number.MAX_SAFE_INTEGER without precision loss", () => {
      const total = BigInt("90071992547409930000");
      const paid = BigInt(1);
      expect(getRemainingEscrowBalance(total, paid)).toBe(
        BigInt("90071992547409929999"),
      );
    });
  });

  describe("parseAmountToBigInt", () => {
    it("parses whole numbers and decimals to 7-decimal stroops", () => {
      expect(parseAmountToBigInt("100")).toEqual({
        ok: true,
        value: BigInt("1000000000"),
      });
      expect(parseAmountToBigInt("12.3456789")).toEqual({
        ok: true,
        value: BigInt("123456789"),
      });
      expect(parseAmountToBigInt("0")).toEqual({ ok: true, value: BigInt(0) });
      expect(parseAmountToBigInt("0.0000001")).toEqual({ ok: true, value: BigInt(1) });
    });

    it("rejects precision beyond token decimals instead of silently rounding", () => {
      const result = parseAmountToBigInt("1.00000001", 7);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/at most 7 decimal/i);
      }
    });

    it("rejects negative, empty, and non-numeric values", () => {
      expect(parseAmountToBigInt("").ok).toBe(false);
      expect(parseAmountToBigInt("   ").ok).toBe(false);
      expect(parseAmountToBigInt("-5").ok).toBe(false);
      expect(parseAmountToBigInt("12.34.56").ok).toBe(false);
      expect(parseAmountToBigInt("abc").ok).toBe(false);
    });
  });

  describe("formatBigIntAmount", () => {
    it("formats positive, zero, and negative bigint values cleanly", () => {
      expect(formatBigIntAmount(BigInt(0), 7)).toBe("0");
      expect(formatBigIntAmount(BigInt("1000000000"), 7)).toBe("100");
      expect(formatBigIntAmount(BigInt("123450000"), 7)).toBe("12.345");
      expect(formatBigIntAmount(BigInt(-1), 7)).toBe("-0.0000001");
      expect(formatBigIntAmount(BigInt(42), 0)).toBe("42");
    });
  });

  describe("validateDisputeSplit", () => {
    it("accepts exact splits including 0/100 and 100/0 edge cases", () => {
      const remaining = BigInt("1000000001"); // odd stroop count
      expect(
        validateDisputeSplit({
          payEmployee: BigInt("500000001"),
          refundEmployer: BigInt("500000000"),
          remainingBalance: remaining,
        }),
      ).toEqual({
        valid: true,
        remainingBalance: remaining,
        sum: remaining,
        remainder: BigInt(0),
      });

      expect(
        validateDisputeSplit({
          payEmployee: BigInt(0),
          refundEmployer: remaining,
          remainingBalance: remaining,
        }).valid,
      ).toBe(true);

      expect(
        validateDisputeSplit({
          payEmployee: remaining,
          refundEmployer: BigInt(0),
          remainingBalance: remaining,
        }).valid,
      ).toBe(true);
    });

    it("detects 1-stroop under-allocation and reports exact positive remainder", () => {
      const result = validateDisputeSplit({
        payEmployee: BigInt("500000000"),
        refundEmployer: BigInt("500000000"),
        remainingBalance: BigInt("1000000001"),
      });
      expect(result.valid).toBe(false);
      expect(result.code).toBe("UNDER_ALLOCATED");
      expect(result.remainder).toBe(BigInt(1));
    });

    it("detects 1-stroop over-allocation and reports exact negative remainder", () => {
      const result = validateDisputeSplit({
        payEmployee: BigInt("500000001"),
        refundEmployer: BigInt("500000001"),
        remainingBalance: BigInt("1000000001"),
      });
      expect(result.valid).toBe(false);
      expect(result.code).toBe("OVER_ALLOCATED");
      expect(result.remainder).toBe(BigInt(-1));
    });

    it("rejects negative payout amounts", () => {
      const result = validateDisputeSplit({
        payEmployee: BigInt(-10),
        refundEmployer: BigInt(110),
        remainingBalance: BigInt(100),
      });
      expect(result.valid).toBe(false);
      expect(result.code).toBe("NEGATIVE_AMOUNT");
    });
  });
});
