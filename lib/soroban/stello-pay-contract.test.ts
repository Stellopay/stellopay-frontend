// @vitest-environment node
import { describe, expect, it } from "vitest";
import { nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import {
  SorobanContractError,
  decodeAgreementEmployees,
  decodeAgreementId,
  decodeEmployeeInfo,
  encodeAgreementId,
  getStelloPayContractId,
  parseEmployeeInfoNative,
} from "./stello-pay-contract";

const EMPLOYEE_1 = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const EMPLOYEE_2 = "GANPBUQ2AGRNJWMYIGOHYKIOZA2IQKZ4HHXCSMKPAILAI6FX2HTOHMEZ";

describe("lib/soroban/stello-pay-contract decoding", () => {
  it("decodes an EmployeeInfo struct with snake_case fields", () => {
    const scv = nativeToScVal(
      {
        address: EMPLOYEE_1,
        salary_per_period: BigInt(15_005_000_000),
        added_at: BigInt(1_700_000_000),
      },
      {
        type: {
          address: ["symbol", "address"],
          salary_per_period: ["symbol", "i128"],
          added_at: ["symbol", "u64"],
        },
      },
    );

    expect(decodeEmployeeInfo(scv)).toEqual({
      address: EMPLOYEE_1,
      salaryPerPeriod: BigInt(15_005_000_000),
      addedAt: 1_700_000_000,
    });
  });

  it("decodes camelCase native EmployeeInfo records", () => {
    expect(
      parseEmployeeInfoNative({
        address: EMPLOYEE_2,
        salaryPerPeriod: "2500000000",
        addedAt: 42,
      }),
    ).toEqual({
      address: EMPLOYEE_2,
      salaryPerPeriod: BigInt(2_500_000_000),
      addedAt: 42,
    });
  });

  it("decodes the Vec<EmployeeInfo> returned by get_agreement_employees", () => {
    const scv = nativeToScVal(
      [
        {
          address: EMPLOYEE_1,
          salary_per_period: BigInt(10_000_000),
          added_at: BigInt(100),
        },
        {
          address: EMPLOYEE_2,
          salary_per_period: BigInt(20_000_000),
          added_at: BigInt(200),
        },
      ],
      {
        type: {
          address: ["symbol", "address"],
          salary_per_period: ["symbol", "i128"],
          added_at: ["symbol", "u64"],
        },
      },
    );

    expect(decodeAgreementEmployees(scv)).toEqual([
      { address: EMPLOYEE_1, salaryPerPeriod: BigInt(10_000_000), addedAt: 100 },
      { address: EMPLOYEE_2, salaryPerPeriod: BigInt(20_000_000), addedAt: 200 },
    ]);
  });

  it("throws a decode error for malformed roster values", () => {
    expect(() => decodeAgreementEmployees(nativeToScVal("not-a-vec"))).toThrow(
      SorobanContractError,
    );
    expect(() =>
      decodeEmployeeInfo(
        nativeToScVal(
          { address: "not-an-address", salary_per_period: BigInt(1), added_at: BigInt(1) },
          {
            type: {
              address: ["symbol", "symbol"],
              salary_per_period: ["symbol", "i128"],
              added_at: ["symbol", "u64"],
            },
          },
        ),
      ),
    ).toThrow(/Invalid address/i);
    expect(() =>
      parseEmployeeInfoNative({
        address: EMPLOYEE_1,
        salary_per_period: BigInt(1),
      }),
    ).toThrow(/added_at/i);
  });

  it("round-trips numeric agreement ids as u64 and string ids as strings", () => {
    const numeric = encodeAgreementId("17");
    expect(scValToNative(numeric)).toBe(BigInt(17));
    expect(decodeAgreementId(numeric)).toBe("17");

    const stringId = encodeAgreementId("agreement-abc");
    expect(scValToNative(stringId)).toBe("agreement-abc");
    expect(decodeAgreementId(stringId)).toBe("agreement-abc");
    expect(decodeAgreementId(nativeToScVal(BigInt(99)))).toBe("99");
  });

  it("requires a configured contract id", () => {
    const previous = process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID;
    delete process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID;
    expect(() => getStelloPayContractId()).toThrow(/NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID/);
    process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    expect(getStelloPayContractId()).toBe(
      "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    );
    if (previous === undefined) delete process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID;
    else process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID = previous;
  });
});
