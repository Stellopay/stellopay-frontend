import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import type { SorobanClient } from "./client";
import {
  decodeAddressVec,
  decodeAgreement,
  decodeAgreementMode,
  decodeAgreementStatus,
  decodeBool,
  decodeDisputeStatus,
  decodeEmployeeInfo,
  decodeI128,
  decodeMilestone,
  decodeOptionalAgreement,
  decodeOptionalI128,
  decodeOptionalMilestone,
  decodeOptionalU32,
  decodeOptionalU64Seconds,
  decodeU128,
  decodeU32,
  decodeU64Seconds,
  encodeU128,
  encodeU32,
  getAgreement,
  getAgreementEmployees,
  getDisputeStatus,
  getMilestone,
  getMilestoneCount,
  isEmergencyPaused,
  SorobanDecodeError,
} from "./stellopay";

const EMPLOYER = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const EMPLOYEE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const TOKEN = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

function enumScVal(variant: string): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(variant)]);
}

function mapEntry(key: string, val: xdr.ScVal): xdr.ScMapEntry {
  return new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol(key),
    val,
  });
}

function buildAgreementScVal(overrides: Partial<Record<string, xdr.ScVal>> = {}) {
  const fields: Record<string, xdr.ScVal> = {
    id: nativeToScVal(340282366920938463463374607431768211455n, { type: "u128" }),
    employer: new Address(EMPLOYER).toScVal(),
    token: new Address(TOKEN).toScVal(),
    mode: enumScVal("Escrow"),
    status: enumScVal("Active"),
    total_amount: nativeToScVal(10_000_000_000n, { type: "i128" }),
    paid_amount: nativeToScVal(2_500_000_000n, { type: "i128" }),
    created_at: nativeToScVal(1_700_000_000n, { type: "u64" }),
    activated_at: nativeToScVal(1_700_000_600n, { type: "u64" }),
    cancelled_at: xdr.ScVal.scvVoid(),
    grace_period_seconds: nativeToScVal(604_800n, { type: "u64" }),
    dispute_status: enumScVal("None"),
    dispute_raised_at: xdr.ScVal.scvVoid(),
    amount_per_period: nativeToScVal(2_500_000_000n, { type: "i128" }),
    period_seconds: nativeToScVal(2_592_000n, { type: "u64" }),
    num_periods: nativeToScVal(4, { type: "u32" }),
    claimed_periods: nativeToScVal(1, { type: "u32" }),
    ...overrides,
  };
  return xdr.ScVal.scvMap(
    Object.entries(fields).map(([key, val]) => mapEntry(key, val)),
  );
}

function buildEmployeeInfoScVal(): xdr.ScVal {
  return xdr.ScVal.scvMap([
    mapEntry("address", new Address(EMPLOYEE).toScVal()),
    mapEntry("salary_per_period", nativeToScVal(5_000_000_000n, { type: "i128" })),
    mapEntry("added_at", nativeToScVal(1_700_123_456n, { type: "u64" })),
  ]);
}

function buildMilestoneScVal(): xdr.ScVal {
  return xdr.ScVal.scvMap([
    mapEntry("id", nativeToScVal(2, { type: "u32" })),
    mapEntry("amount", nativeToScVal(750_000_000n, { type: "i128" })),
    mapEntry("approved", nativeToScVal(true, { type: "bool" })),
    mapEntry("claimed", nativeToScVal(false, { type: "bool" })),
  ]);
}

function createStubClient(retval: xdr.ScVal) {
  const simulateRead = vi.fn(
    async (
      _method: string,
      _args?: xdr.ScVal[],
      options?: { decode?: (val: xdr.ScVal) => unknown; signal?: AbortSignal },
    ) => (options?.decode ? options.decode(retval) : retval),
  );
  return {
    client: { simulateRead } as unknown as SorobanClient,
    simulateRead,
  };
}

describe("lib/soroban/stellopay decoders", () => {
  it("encodes and decodes u128 agreement ids as decimal strings", () => {
    const max = "340282366920938463463374607431768211455";
    expect(decodeU128(encodeU128(max))).toBe(max);
    expect(decodeU128(encodeU128(42n))).toBe("42");
    expect(() => encodeU128("-1")).toThrow(RangeError);
    expect(() => encodeU128("abc")).toThrow(RangeError);
    expect(() => encodeU128((1n << 128n))).toThrow(RangeError);
  });

  it("encodes and decodes u32, optional u32, bool, i128, and u64 seconds", () => {
    expect(decodeU32(encodeU32(7))).toBe(7);
    expect(() => encodeU32(-1)).toThrow(RangeError);
    expect(decodeOptionalU32(xdr.ScVal.scvVoid())).toBeNull();
    expect(decodeOptionalU32(nativeToScVal(3, { type: "u32" }))).toBe(3);

    expect(decodeBool(nativeToScVal(true, { type: "bool" }))).toBe(true);
    expect(decodeI128(nativeToScVal(-12345678901234567890n, { type: "i128" }))).toBe(
      -12345678901234567890n,
    );
    expect(decodeOptionalI128(xdr.ScVal.scvVoid())).toBeNull();
    expect(decodeOptionalI128(nativeToScVal(999n, { type: "i128" }))).toBe(999n);

    expect(decodeU64Seconds(nativeToScVal(1_700_000_000n, { type: "u64" }))).toBe(
      1_700_000_000,
    );
    expect(decodeOptionalU64Seconds(xdr.ScVal.scvVoid())).toBeNull();
    expect(
      decodeOptionalU64Seconds(nativeToScVal(3600n, { type: "u64" })),
    ).toBe(3600);
  });

  it("decodes AgreementMode, AgreementStatus, and DisputeStatus enums", () => {
    expect(decodeAgreementMode(enumScVal("Payroll"))).toBe("Payroll");
    expect(decodeAgreementStatus(enumScVal("Disputed"))).toBe("Disputed");
    expect(decodeDisputeStatus(enumScVal("Raised"))).toBe("Raised");
    expect(() => decodeDisputeStatus(enumScVal("Invalid"))).toThrow(
      SorobanDecodeError,
    );
  });

  it("decodes Agreement and Option<Agreement>", () => {
    const decoded = decodeAgreement(buildAgreementScVal());
    expect(decoded).toEqual({
      id: "340282366920938463463374607431768211455",
      employer: EMPLOYER,
      token: TOKEN,
      mode: "Escrow",
      status: "Active",
      totalAmount: 10_000_000_000n,
      paidAmount: 2_500_000_000n,
      createdAt: 1_700_000_000,
      activatedAt: 1_700_000_600,
      cancelledAt: null,
      gracePeriodSeconds: 604_800,
      disputeStatus: "None",
      disputeRaisedAt: null,
      amountPerPeriod: 2_500_000_000n,
      periodSeconds: 2_592_000,
      numPeriods: 4,
      claimedPeriods: 1,
    });

    expect(decodeOptionalAgreement(xdr.ScVal.scvVoid())).toBeNull();
    expect(decodeOptionalAgreement(buildAgreementScVal())).toEqual(decoded);
  });

  it("decodes EmployeeInfo and Milestone", () => {
    expect(decodeEmployeeInfo(buildEmployeeInfoScVal())).toEqual({
      address: EMPLOYEE,
      salaryPerPeriod: 5_000_000_000n,
      addedAt: 1_700_123_456,
    });

    const milestone = decodeMilestone(buildMilestoneScVal());
    expect(milestone).toEqual({
      id: 2,
      amount: 750_000_000n,
      approved: true,
      claimed: false,
    });
    expect(decodeOptionalMilestone(xdr.ScVal.scvVoid())).toBeNull();
    expect(decodeOptionalMilestone(buildMilestoneScVal())).toEqual(milestone);
  });

  it("decodes address vectors and rejects invalid shapes", () => {
    const vec = xdr.ScVal.scvVec([
      new Address(EMPLOYER).toScVal(),
      new Address(EMPLOYEE).toScVal(),
    ]);
    expect(decodeAddressVec(vec)).toEqual([EMPLOYER, EMPLOYEE]);
    expect(() => decodeAddressVec(xdr.ScVal.scvVoid())).toThrow(
      SorobanDecodeError,
    );
    expect(() => decodeAgreement(nativeToScVal(123, { type: "u32" }))).toThrow(
      SorobanDecodeError,
    );
  });
});

describe("lib/soroban/stellopay typed read wrappers", () => {
  it("invokes get_agreement, get_agreement_employees, get_milestone_count, get_milestone, get_dispute_status, and is_emergency_paused", async () => {
    const agStub = createStubClient(buildAgreementScVal());
    const ag = await getAgreement(agStub.client, "123");
    expect(ag?.status).toBe("Active");
    expect(agStub.simulateRead).toHaveBeenCalledWith(
      "get_agreement",
      [expect.anything()],
      expect.objectContaining({ decode: expect.any(Function) }),
    );

    const empStub = createStubClient(
      xdr.ScVal.scvVec([new Address(EMPLOYEE).toScVal()]),
    );
    expect(await getAgreementEmployees(empStub.client, "123")).toEqual([
      EMPLOYEE,
    ]);
    expect(empStub.simulateRead).toHaveBeenCalledWith(
      "get_agreement_employees",
      [expect.anything()],
      expect.anything(),
    );

    const countStub = createStubClient(nativeToScVal(5, { type: "u32" }));
    expect(await getMilestoneCount(countStub.client, "123")).toBe(5);

    const msStub = createStubClient(buildMilestoneScVal());
    expect(await getMilestone(msStub.client, "123", 2)).toEqual({
      id: 2,
      amount: 750_000_000n,
      approved: true,
      claimed: false,
    });

    const disputeStub = createStubClient(enumScVal("Resolved"));
    expect(await getDisputeStatus(disputeStub.client, "123")).toBe("Resolved");

    const pausedStub = createStubClient(nativeToScVal(true, { type: "bool" }));
    expect(await isEmergencyPaused(pausedStub.client)).toBe(true);
  });
});
