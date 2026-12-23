import { describe, expect, it } from "vitest";
import {
  SAC_DECIMALS,
  baseUnitsToDecimal,
  decimalToBaseUnits,
  isValidPositiveAmount,
} from "./amounts";

describe("lib/soroban/amounts", () => {
  it("converts decimal token amounts to i128 base units with 7 decimals", () => {
    expect(SAC_DECIMALS).toBe(7);
    expect(decimalToBaseUnits("1")).toBe(BigInt(10_000_000));
    expect(decimalToBaseUnits("1500.50")).toBe(BigInt(15_005_000_000));
    expect(decimalToBaseUnits("0.0000001")).toBe(BigInt(1));
    expect(decimalToBaseUnits("42", 2)).toBe(BigInt(4200));
  });

  it("converts base units back without trailing zeros", () => {
    expect(baseUnitsToDecimal(BigInt(15_005_000_000))).toBe("1500.5");
    expect(baseUnitsToDecimal(BigInt(10_000_000))).toBe("1");
    expect(baseUnitsToDecimal(BigInt(1))).toBe("0.0000001");
    expect(baseUnitsToDecimal(BigInt(4200), 2)).toBe("42");
  });

  it("rejects invalid amounts and excessive precision", () => {
    expect(() => decimalToBaseUnits("")).toThrow();
    expect(() => decimalToBaseUnits("-1")).toThrow();
    expect(() => decimalToBaseUnits("1.12345678")).toThrow();
    expect(() => decimalToBaseUnits("abc")).toThrow();
    expect(() => decimalToBaseUnits("1", -1)).toThrow();
  });

  it("validates strictly positive amounts", () => {
    expect(isValidPositiveAmount("0")).toBe(false);
    expect(isValidPositiveAmount("0.0")).toBe(false);
    expect(isValidPositiveAmount("12.5")).toBe(true);
  });
});
