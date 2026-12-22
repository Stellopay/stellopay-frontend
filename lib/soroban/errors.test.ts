import { describe, expect, it } from "vitest";
import {
  ALL_PAYROLL_ERROR_CODES,
  getPayrollErrorMessage,
  getPayrollErrorName,
  parseContractErrorCode,
  PAYROLL_ERROR_MESSAGES,
  PayrollError,
  StellopayContractError,
  toStellopayContractError,
} from "./errors";

describe("lib/soroban/errors", () => {
  it("defines a non-empty user message for every PayrollError code", () => {
    expect(ALL_PAYROLL_ERROR_CODES.length).toBe(50);

    for (let code = 1; code <= 50; code += 1) {
      expect(ALL_PAYROLL_ERROR_CODES).toContain(code);
      const message = PAYROLL_ERROR_MESSAGES[code as PayrollError];
      expect(typeof message).toBe("string");
      expect(message.trim().length).toBeGreaterThan(0);
      expect(getPayrollErrorMessage(code)).toBe(message);
      expect(getPayrollErrorName(code)).toBe(PayrollError[code]);
    }
  });

  it("keeps canonical PayrollError numeric codes aligned with storage.rs", () => {
    expect(PayrollError.DisputeAlreadyRaised).toBe(1);
    expect(PayrollError.AgreementNotFound).toBe(7);
    expect(PayrollError.EmergencyPaused).toBe(24);
    expect(PayrollError.RateLimited).toBe(34);
    expect(PayrollError.EmptyMilestoneList).toBe(50);
  });

  it("returns a fallback message for unknown future error codes", () => {
    const unknown = getPayrollErrorMessage(999);
    expect(unknown).toContain("#999");
    expect(getPayrollErrorName(999)).toBeUndefined();
  });

  it("parses Error(Contract, #n) from strings and Error objects", () => {
    expect(
      parseContractErrorCode("HostError: Error(Contract, #7)"),
    ).toBe(7);
    expect(
      parseContractErrorCode(new Error("Simulation failed: Error(Contract, #24)")),
    ).toBe(24);
    expect(
      parseContractErrorCode({ message: "error(contract, #34)" }),
    ).toBe(34);
    expect(parseContractErrorCode("unrelated network error")).toBeNull();
    expect(parseContractErrorCode(null)).toBeNull();
  });

  it("converts matching raw errors into StellopayContractError", () => {
    const err = toStellopayContractError("HostError: Error(Contract, #15)");
    expect(err).toBeInstanceOf(StellopayContractError);
    expect(err?.code).toBe(PayrollError.InsufficientEscrowBalance);
    expect(err?.errorName).toBe("InsufficientEscrowBalance");
    expect(err?.userMessage).toBe(
      PAYROLL_ERROR_MESSAGES[PayrollError.InsufficientEscrowBalance],
    );
    expect(err?.message).toBe(err?.userMessage);

    // Existing StellopayContractError is returned verbatim.
    expect(toStellopayContractError(err)).toBe(err);
    expect(toStellopayContractError("plain failure")).toBeNull();
  });
});
