import { describe, expect, it } from "vitest";
import { parsePayrollCsvText, validatePayrollCsv } from "./payroll-csv";

const VALID_ADDR_1 = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_ADDR_2 = "GANPBUQ2AGRNJWMYIGOHYKIOZA2IQKZ4HHXCSMKPAILAI6FX2HTOHMEZ";

describe("lib/payroll-csv", () => {
  it("validates roster rows and reports per-row errors", () => {
    const result = parsePayrollCsvText(
      [
        "address,salary_per_period",
        `${VALID_ADDR_1},1500.50`,
        "not-an-address,100",
        `${VALID_ADDR_2},-5`,
        `${VALID_ADDR_2},0`,
      ].join("\n"),
    );

    expect(result.headerErrors).toEqual([]);
    expect(result.validCount).toBe(1);
    expect(result.invalidCount).toBe(3);
    expect(result.duplicateCount).toBe(1);
    expect(result.rows[0]).toMatchObject({
      rowNumber: 2,
      address: VALID_ADDR_1,
      salary: "1500.50",
      isValid: true,
    });
    expect(result.rows[1].errors.join(" ")).toMatch(/Invalid Stellar address/i);
    expect(result.rows[2].errors.join(" ")).toMatch(/positive number/i);
  });

  it("reports missing required columns", () => {
    const result = validatePayrollCsv(["name", "note"], [["Alice", "10"]]);
    expect(result.headerErrors).toHaveLength(2);
    expect(result.validCount).toBe(0);
    expect(result.invalidCount).toBe(1);
  });

  it("flags addresses already present in the agreement as duplicates", () => {
    const result = parsePayrollCsvText(
      `address,salary\n${VALID_ADDR_1},10`,
      [VALID_ADDR_1],
    );
    expect(result.rows[0].isDuplicate).toBe(true);
    expect(result.rows[0].errors.join(" ")).toMatch(/already in this agreement/i);
  });
});
