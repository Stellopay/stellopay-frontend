/**
 * CSV roster import validation for payroll agreements.
 *
 * Reuses the shared RFC 4180 parser and Stellar address validation. Rows are
 * validated locally before any on-chain `add_employee_to_agreement` call.
 */
import { parseCsv } from "@/utils/csvParse";
import { isValidStellarAddress } from "@/utils/stellarAddress";
import { SAC_DECIMALS, isValidPositiveAmount } from "@/lib/soroban/amounts";

export const MAX_PAYROLL_CSV_ROWS = 500;

export interface PayrollCsvRow {
  rowNumber: number;
  address: string;
  salary: string;
  isValid: boolean;
  errors: string[];
  isDuplicate: boolean;
}

export interface PayrollCsvValidationResult {
  rows: PayrollCsvRow[];
  headerErrors: string[];
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
}

const ADDRESS_HEADERS = ["address", "employee", "employee_address", "stellar_address"];
const SALARY_HEADERS = [
  "salary",
  "salary_per_period",
  "amount",
  "salary_period",
];

export function validatePayrollCsv(
  headers: string[],
  dataRows: string[][],
  existingAddresses: readonly string[] = [],
): PayrollCsvValidationResult {
  const normalized = headers.map((h) => h.trim().toLowerCase());
  const headerErrors: string[] = [];
  const addressIdx = normalized.findIndex((h) => ADDRESS_HEADERS.includes(h));
  const salaryIdx = normalized.findIndex((h) => SALARY_HEADERS.includes(h));

  if (addressIdx === -1) {
    headerErrors.push(
      "Missing required column: 'address' (or 'employee')",
    );
  }
  if (salaryIdx === -1) {
    headerErrors.push("Missing required column: 'salary_per_period' (or 'salary')");
  }

  const seen = new Map<string, number>();
  for (const address of existingAddresses) {
    const key = address.trim().toUpperCase();
    if (key) seen.set(key, 0);
  }

  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;

  const rows: PayrollCsvRow[] = dataRows.map((row, index) => {
    const rowNumber = index + 2;
    const address =
      addressIdx >= 0 && row[addressIdx] != null
        ? row[addressIdx].trim().toUpperCase()
        : "";
    const salary =
      salaryIdx >= 0 && row[salaryIdx] != null ? row[salaryIdx].trim() : "";
    const errors: string[] = [];

    if (headerErrors.length > 0) {
      errors.push(...headerErrors);
    } else {
      if (!address) {
        errors.push("Stellar address is required.");
      } else if (!isValidStellarAddress(address)) {
        errors.push(
          "Invalid Stellar address (expected G... or M... strkey).",
        );
      }
      if (!salary) {
        errors.push("Salary per period is required.");
      } else if (!isValidPositiveAmount(salary, SAC_DECIMALS)) {
        errors.push(
          `Salary must be a positive number with at most ${SAC_DECIMALS} decimal places.`,
        );
      }
    }

    let isDuplicate = false;
    if (address && isValidStellarAddress(address)) {
      const previous = seen.get(address);
      if (previous !== undefined) {
        isDuplicate = true;
        duplicateCount += 1;
        errors.push(
          previous === 0
            ? "Employee is already in this agreement."
            : `Duplicate address: already appears on row ${previous}.`,
        );
      } else {
        seen.set(address, rowNumber);
      }
    }

    const isValid = errors.length === 0;
    if (isValid) validCount += 1;
    else invalidCount += 1;

    return { rowNumber, address, salary, isValid, errors, isDuplicate };
  });

  return {
    rows,
    headerErrors,
    validCount,
    invalidCount,
    duplicateCount,
  };
}

/** Parses raw CSV text and validates the resulting roster rows. */
export function parsePayrollCsvText(
  csvText: string,
  existingAddresses: readonly string[] = [],
): PayrollCsvValidationResult {
  const parsed = parseCsv(csvText, { maxRows: MAX_PAYROLL_CSV_ROWS + 1 });
  return validatePayrollCsv(parsed.headers, parsed.rows, existingAddresses);
}

export function getPayrollCsvTemplate(): string {
  return [
    "address,salary_per_period",
    "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF,1500.50",
    "GAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHV4,2350.00",
  ].join("\n");
}
