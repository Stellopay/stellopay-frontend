import { describe, it, expect } from "vitest";
import {
  parseAmountToStroops,
  stroopsToAmountString,
  sumExactAmounts,
  batchRowSchema,
  validateBatchData,
  generateErrorReportCsv,
  getBatchTemplateCsv,
  BATCH_MEMO_NOTE,
} from "./batch-payments";

const VALID_ADDR_1 = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_ADDR_2 = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const INVALID_ADDR = "GBBDNOTAVALIDSTELLARADDRESS1234567890";

describe("lib/batch-payments.ts", () => {
  describe("exact decimal arithmetic", () => {
    it("converts decimal strings to stroops accurately", () => {
      expect(parseAmountToStroops("1")).toBe(10_000_000n);
      expect(parseAmountToStroops("1.5")).toBe(15_000_000n);
      expect(parseAmountToStroops("0.0000001")).toBe(1n);
      expect(parseAmountToStroops("100.1234567")).toBe(1_001_234_567n);
    });

    it("converts stroops back without trailing zeros", () => {
      expect(stroopsToAmountString(10_000_000n)).toBe("1");
      expect(stroopsToAmountString(15_000_000n)).toBe("1.5");
      expect(stroopsToAmountString(1n)).toBe("0.0000001");
      expect(stroopsToAmountString(1_001_234_567n)).toBe("100.1234567");
    });

    it("rejects amounts with more than 7 decimal places", () => {
      expect(() => parseAmountToStroops("1.12345678")).toThrow();
    });

    it("sums exact amounts without floating-point drift", () => {
      expect(sumExactAmounts(["0.1", "0.2"])).toBe("0.3");
      expect(sumExactAmounts(["100.0000001", "200.0000009"])).toBe("300.000001");
    });
  });

  describe("batchRowSchema", () => {
    it("accepts a valid row", () => {
      const result = batchRowSchema.safeParse({
        address: VALID_ADDR_1,
        amount: "150.25",
        asset: "USDC",
        memo: "Jan Salary",
      });
      expect(result.success).toBe(true);
    });

    it("rejects invalid addresses, amounts and memos", () => {
      expect(
        batchRowSchema.safeParse({ address: INVALID_ADDR, amount: "10", asset: "XLM" })
          .success,
      ).toBe(false);
      expect(
        batchRowSchema.safeParse({ address: VALID_ADDR_1, amount: "-50", asset: "XLM" })
          .success,
      ).toBe(false);
      expect(
        batchRowSchema.safeParse({ address: VALID_ADDR_1, amount: "10.12345678", asset: "XLM" })
          .success,
      ).toBe(false);
      expect(
        batchRowSchema.safeParse({
          address: VALID_ADDR_1,
          amount: "10",
          asset: "XLM",
          memo: "A".repeat(29),
        }).success,
      ).toBe(false);
    });
  });

  describe("validateBatchData", () => {
    const headers = ["address", "amount", "asset", "memo"];

    it("validates clean rows and computes per-asset totals", () => {
      const result = validateBatchData(headers, [
        [VALID_ADDR_1, "100.5", "USDC", "Sal 1"],
        [VALID_ADDR_2, "200.25", "USDC", "Sal 2"],
      ]);
      expect(result.validCount).toBe(2);
      expect(result.invalidCount).toBe(0);
      expect(result.totalsByAsset.USDC.totalAmount).toBe("300.75");
      expect(result.totalsByAsset.USDC.itemCount).toBe(2);
    });

    it("flags duplicate addresses", () => {
      const result = validateBatchData(headers, [
        [VALID_ADDR_1, "100", "USDC", "First"],
        [VALID_ADDR_1, "50", "USDC", "Duplicate"],
      ]);
      expect(result.duplicateCount).toBe(1);
      expect(result.rows[1].isValid).toBe(false);
      expect(result.rows[1].isDuplicate).toBe(true);
    });

    it("reports missing required headers", () => {
      const result = validateBatchData(["address", "memo"], [[VALID_ADDR_1, "memo"]]);
      expect(result.headerErrors).toContain("Missing required column: 'amount'");
      expect(result.headerErrors).toContain("Missing required column: 'asset'");
      expect(result.rows[0].isValid).toBe(false);
    });
  });

  describe("CSV exports", () => {
    it("neutralizes formula injection in the error report", () => {
      const csv = generateErrorReportCsv([
        {
          rowNumber: 2,
          data: {
            rowNumber: 2,
            address: "=CMD|' /C calc'!A0",
            amount: "+100",
            asset: "@USDC",
            memo: "-danger",
          },
          isValid: false,
          errors: ["Invalid address"],
        },
      ]);
      expect(csv).toContain("Row Number,Address,Amount,Asset,Memo,Validation Errors");
      expect(csv).toContain("'=CMD");
      expect(csv).toContain("'+100");
    });

    it("downloads a valid template documenting memo isolation", () => {
      const template = getBatchTemplateCsv();
      expect(template).toContain("address,amount,asset,memo");
      expect(template).toContain(BATCH_MEMO_NOTE);
      expect(template.split("\n").length).toBeGreaterThan(2);
    });
  });
});
