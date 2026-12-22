// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { describe, expect, it } from "vitest";
import { nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canRaiseDispute,
  filterRaisedDisputesForAddress,
  getArbiter,
  isArbiterAddress,
  raiseDispute,
  resolveDispute,
  type Agreement,
  SorobanContractError,
  decodeAgreementEmployees,
  Account,
  Contract,
  nativeToScVal,
  scValToNative,
  type xdr,
} from "@stellar/stellar-sdk";

const hoisted = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; args: xdr.ScVal[] }>,
  nextRetval: null as xdr.ScVal | null,
}));

vi.mock("@stellar/stellar-sdk/rpc", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@stellar/stellar-sdk/rpc")>();
  const { nativeToScVal: n2s } = await import("@stellar/stellar-sdk");
  return {
    ...actual,
    assembleTransaction: (transaction: unknown) => ({
      build: () => transaction,
    }),
    Api: {
      ...actual.Api,
      isSimulationError: () => false,
      isSimulationSuccess: (simulation: { result?: unknown }) =>
        Boolean(simulation.result),
    },
    Server: class {
      async getAccount(source: string) {
        return new Account(source, "1");
      }
      async simulateTransaction() {
        return { result: { retval: hoisted.nextRetval ?? n2s(true) } };
      }
      async sendTransaction() {
        return { status: "PENDING", hash: "abc123" };
      }
      async getTransaction() {
        return {
          status: actual.Api.GetTransactionStatus.SUCCESS,
          returnValue: hoisted.nextRetval ?? undefined,
        };
      }
    },
  };
});

import {
  cancelAgreement,
  decodeAgreementId,
  decodeEmployeeInfo,
  encodeAgreementId,
  extendGracePeriod,
  finalizeGracePeriod,
  getGraceExtensionPolicy,
  getGracePeriodEnd,
  getStelloPayContractId,
  parseEmployeeInfoNative,
  isGracePeriodActive,
  normalizeSorobanErrorMessage,
  parseAgreementNative,
  parseGraceExtensionPolicyNative,
  pauseAgreement,
  resumeAgreement,
  type SorobanCallContext,
} from "./stello-pay-contract";
import { SorobanContractError, type SorobanClient } from "./client";

const EMPLOYER = "GEMPLOYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1";
const CONTRIBUTOR = "GCONTRIBUTORAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2";
const ARBITER = "GARBITERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA3";
const OUTSIDER = "GOUTSIDERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4";
const EMPLOYEE_1 = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const EMPLOYEE_2 = "GANPBUQ2AGRNJWMYIGOHYKIOZA2IQKZ4HHXCSMKPAILAI6FX2HTOHMEZ";
const SOURCE = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const EMPLOYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const TOKEN = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

function makeAgreement(overrides: Partial<Agreement> = {}): Agreement {
  return {
    id: "agr-1",
    title: "Q4 Retainer",
    employer: EMPLOYER,
    contributor: CONTRIBUTOR,
    token: "USDC",
    tokenDecimals: 7,
    total_amount: BigInt("1000000000"),
    paid_amount: BigInt("200000000"),
    status: "Active",
    dispute_status: "None",
    dispute_raised_at: null,
    ...overrides,
  };
const context: SorobanCallContext = {
  network: { id: "testnet" },
  sourceAddress: SOURCE,
  signTransaction: async (xdr) => xdr,
};

let originalCall: Contract["call"];

beforeAll(() => {
  originalCall = Contract.prototype.call;
  vi.spyOn(Contract.prototype, "call").mockImplementation(function (
    this: Contract,
    method: string,
    ...args: xdr.ScVal[]
  ) {
    hoisted.calls.push({ method, args });
    return originalCall.call(this, method, ...args);
  });
});

beforeEach(() => {
  hoisted.calls.length = 0;
  hoisted.nextRetval = null;
  process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID = CONTRACT_ID;
});

function lastCall() {
  const call = hoisted.calls.at(-1);
  if (!call) throw new Error("Expected a contract invocation.");
  return call;
}
describe("lib/soroban/stello-pay-contract decoding", () => {
  it("decodes an EmployeeInfo struct with snake_case fields", () => {
    const scv = nativeToScVal(

describe("lib/soroban/stello-pay-contract lifecycle bindings", () => {
  it("invokes pause_agreement, resume_agreement, cancel_agreement and finalize_grace_period", async () => {
    await pauseAgreement(context, "42");
    expect(lastCall().method).toBe("pause_agreement");
    expect(scValToNative(lastCall().args[0])).toBe(BigInt(42));

    await resumeAgreement(context, "42");
    expect(lastCall().method).toBe("resume_agreement");
    expect(scValToNative(lastCall().args[0])).toBe(BigInt(42));

    await cancelAgreement(context, "42");
    expect(lastCall().method).toBe("cancel_agreement");
    expect(scValToNative(lastCall().args[0])).toBe(BigInt(42));

    await finalizeGracePeriod(context, "42");
    expect(lastCall().method).toBe("finalize_grace_period");
    expect(scValToNative(lastCall().args[0])).toBe(BigInt(42));
  });

  it("invokes extend_grace_period with caller, agreement id and additional seconds", async () => {
    await extendGracePeriod(context, {
      agreementId: "42",
      additionalSeconds: 86_400,
    });
    const call = lastCall();
    expect(call.method).toBe("extend_grace_period");
    expect(scValToNative(call.args[0])).toBe(SOURCE);
    expect(scValToNative(call.args[1])).toBe(BigInt(42));
    expect(scValToNative(call.args[2])).toBe(BigInt(86_400));
  });

  it("rejects non-positive extension seconds before simulation", async () => {
    await expect(
      extendGracePeriod(context, { agreementId: "42", additionalSeconds: 0 }),
    ).rejects.toThrow(/positive whole number/i);
    expect(hoisted.calls).toHaveLength(0);
  });

  it("reads grace period end, active flag and extension policy", async () => {
    hoisted.nextRetval = nativeToScVal(BigInt(1_700_000_000), { type: "u64" });
    await expect(getGracePeriodEnd(context, "7")).resolves.toBe(1_700_000_000);
    expect(lastCall().method).toBe("get_grace_period_end");

    hoisted.nextRetval = nativeToScVal(true);
    await expect(isGracePeriodActive(context, "7")).resolves.toBe(true);
    expect(lastCall().method).toBe("is_grace_period_active");

    hoisted.nextRetval = nativeToScVal(
      {
        address: EMPLOYEE_1,
        salary_per_period: BigInt(15_005_000_000),
        added_at: BigInt(1_700_000_000),
        max_cumulative_extension_bps: 5_000,
        max_extension_per_call_seconds: BigInt(3_600),
      },
      {
        type: {
          address: ["symbol", "address"],
          salary_per_period: ["symbol", "i128"],
          added_at: ["symbol", "u64"],
          max_cumulative_extension_bps: ["symbol", "u32"],
          max_extension_per_call_seconds: ["symbol", "u64"],
        },
      },
    );
    await expect(getGraceExtensionPolicy(context)).resolves.toEqual({
      maxCumulativeExtensionBps: 5_000,
      maxExtensionPerCallSeconds: 3_600,
    });
    expect(lastCall().method).toBe("get_grace_extension_policy");
  });

function makeMockClient(): SorobanClient {
  return {
    simulate: vi.fn().mockResolvedValue({ result: undefined }),
    invoke: vi.fn().mockResolvedValue({ result: undefined, txHash: "tx-hash-1" }),
  };
}
  it("maps contract lifecycle errors to readable messages", () => {
    expect(
      normalizeSorobanErrorMessage("HostError: Error(Contract, #2)"),
    ).toMatch(/not in a grace period/i);
    expect(
      normalizeSorobanErrorMessage("Error: GraceExtensionInvalid"),
    ).toMatch(/GraceExtensionInvalid/);
    expect(
      normalizeSorobanErrorMessage("Error(Contract, #33)"),
    ).toMatch(/GraceExtensionCapExceeded/);
    expect(normalizeSorobanErrorMessage("something else")).toBe(
      "something else",
    );
  });

describe("stello_pay_contract dispute bindings", () => {
  describe("canRaiseDispute", () => {
    it("allows employer or contributor on Active or Paused agreements without a dispute", () => {
      expect(canRaiseDispute(makeAgreement({ status: "Active" }), EMPLOYER)).toBe(true);
      expect(canRaiseDispute(makeAgreement({ status: "Paused" }), CONTRIBUTOR)).toBe(true);
  it("parses Agreement and GracePeriodExtensionPolicy records", () => {
    const agreement = parseAgreementNative({
      id: BigInt(9),
      employer: EMPLOYER,
      token: TOKEN,
      mode: "Payroll",
      status: "Cancelled",
      total_amount: BigInt(1000),
      paid_amount: BigInt(250),
      created_at: BigInt(100),
      activated_at: [BigInt(110)],
      cancelled_at: BigInt(200),
      grace_period_seconds: BigInt(86_400),
      dispute_status: "None",
      dispute_raised_at: null,
      amount_per_period: null,
      period_seconds: null,
      num_periods: null,
      claimed_periods: null,
    });

    it("blocks outsiders, non-eligible statuses, and already-disputed agreements", () => {
      expect(canRaiseDispute(makeAgreement({ status: "Active" }), OUTSIDER)).toBe(false);
      expect(canRaiseDispute(makeAgreement({ status: "Completed" }), EMPLOYER)).toBe(false);
      expect(canRaiseDispute(makeAgreement({ status: "Cancelled" }), EMPLOYER)).toBe(false);
      expect(canRaiseDispute(makeAgreement({ status: "Created" }), EMPLOYER)).toBe(false);
      expect(
        canRaiseDispute(makeAgreement({ dispute_status: "Raised" }), EMPLOYER),
      ).toBe(false);
    expect(decodeEmployeeInfo(scv)).toEqual({
      address: EMPLOYEE_1,
      salaryPerPeriod: BigInt(15_005_000_000),
      addedAt: 1_700_000_000,
    expect(agreement).toMatchObject({
      id: "9",
      employer: EMPLOYER,
      token: TOKEN,
      mode: "Payroll",
      status: "Cancelled",
      paidAmount: BigInt(250),
      activatedAt: 110,
      cancelledAt: 200,
      gracePeriodSeconds: 86_400,
    });
    expect(
      parseGraceExtensionPolicyNative({
        max_cumulative_extension_bps: 10_000,
        max_extension_per_call_seconds: 7_200,
      }),
    ).toEqual({
      maxCumulativeExtensionBps: 10_000,
      maxExtensionPerCallSeconds: 7_200,
    });
  });

  describe("filterRaisedDisputesForAddress & isArbiterAddress", () => {
    const agreements: Agreement[] = [
      makeAgreement({ id: "agr-raised-1", dispute_status: "Raised", dispute_raised_at: 1700000000 }),
      makeAgreement({ id: "agr-none", dispute_status: "None" }),
      makeAgreement({
        id: "agr-other-raised",
        employer: OUTSIDER,
        contributor: "GOTHERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA5",
        dispute_status: "Raised",
        dispute_raised_at: 1700000100,
  it("decodes camelCase native EmployeeInfo records", () => {
    expect(
      parseEmployeeInfoNative({
        address: EMPLOYEE_2,
        salaryPerPeriod: "2500000000",
        addedAt: 42,
      }),
    ];

    it("returns only Raised disputes involving the connected party", () => {
      const visible = filterRaisedDisputesForAddress(agreements, EMPLOYER, ARBITER);
      expect(visible.map((a) => a.id)).toEqual(["agr-raised-1"]);
    });

    it("returns all Raised disputes when connected address equals arbiter", () => {
      expect(isArbiterAddress(ARBITER, ARBITER)).toBe(true);
      expect(isArbiterAddress(EMPLOYER, ARBITER)).toBe(false);

      const visible = filterRaisedDisputesForAddress(agreements, ARBITER, ARBITER);
      expect(visible.map((a) => a.id)).toEqual(["agr-raised-1", "agr-other-raised"]);
    ).toEqual({
      address: EMPLOYEE_2,
      salaryPerPeriod: BigInt(2_500_000_000),
      addedAt: 42,
    });
  });

  describe("raiseDispute", () => {
    it("simulates and invokes raise_dispute(caller, agreement_id) with exact arguments", async () => {
      const client = makeMockClient();
      const result = await raiseDispute({
        caller: EMPLOYER,
        agreementId: "agr-42",
        networkId: "testnet",
        contractId: "C_STELLO_PAY",
        client,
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

      expect(result.txHash).toBe("tx-hash-1");
      expect(client.simulate).toHaveBeenCalledWith({
        contractId: "C_STELLO_PAY",
        method: "raise_dispute",
        args: [EMPLOYER, "agr-42"],
        caller: EMPLOYER,
        networkId: "testnet",
      });
      expect(client.invoke).toHaveBeenCalledWith({
        contractId: "C_STELLO_PAY",
        method: "raise_dispute",
        args: [EMPLOYER, "agr-42"],
        caller: EMPLOYER,
        networkId: "testnet",
      });
    });
    expect(decodeAgreementEmployees(scv)).toEqual([
      { address: EMPLOYEE_1, salaryPerPeriod: BigInt(10_000_000), addedAt: 100 },
      { address: EMPLOYEE_2, salaryPerPeriod: BigInt(20_000_000), addedAt: 200 },
    ]);
  });

  describe("resolveDispute", () => {
    it("validates split before simulating and rejects InvalidPayout without calling RPC", async () => {
      const client = makeMockClient();

      await expect(
        resolveDispute({
          caller: ARBITER,
          agreementId: "agr-1",
          payEmployee: BigInt("300000000"),
          refundEmployer: BigInt("400000000"),
          remainingBalance: BigInt("800000000"),
          client,
        }),
      ).rejects.toMatchObject({
        name: "SorobanContractError",
        code: "InvalidPayout",
      });

      expect(client.simulate).not.toHaveBeenCalled();
      expect(client.invoke).not.toHaveBeenCalled();
    });

    it("simulates and invokes resolve_dispute(caller, agreement_id, pay_employee, refund_employer)", async () => {
      const client = makeMockClient();
      const result = await resolveDispute({
        caller: ARBITER,
        agreementId: "agr-1",
        payEmployee: BigInt("500000000"),
        refundEmployer: BigInt("300000000"),
        remainingBalance: BigInt("800000000"),
        networkId: "testnet",
        contractId: "C_STELLO_PAY",
        client,
      });

      expect(result.txHash).toBe("tx-hash-1");
      expect(client.simulate).toHaveBeenCalledWith({
        contractId: "C_STELLO_PAY",
        method: "resolve_dispute",
        args: [ARBITER, "agr-1", BigInt("500000000"), BigInt("300000000")],
        caller: ARBITER,
        networkId: "testnet",
      });
      expect(client.invoke).toHaveBeenCalledWith({
        contractId: "C_STELLO_PAY",
        method: "resolve_dispute",
        args: [ARBITER, "agr-1", BigInt("500000000"), BigInt("300000000")],
        caller: ARBITER,
        networkId: "testnet",
      });
    });

    it("surfaces contract InvalidPayout and MultisigRequired errors from simulation", async () => {
      const invalidPayoutClient: SorobanClient = {
        simulate: vi
          .fn()
          .mockRejectedValue(new Error("HostError: Error(Contract, InvalidPayout)")),
        invoke: vi.fn(),
      };

      await expect(
        resolveDispute({
          caller: ARBITER,
          agreementId: "agr-1",
          payEmployee: BigInt("500000000"),
          refundEmployer: BigInt("300000000"),
          remainingBalance: BigInt("800000000"),
          client: invalidPayoutClient,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof SorobanContractError && err.code === "InvalidPayout",
      );

      const multisigClient: SorobanClient = {
        simulate: vi
          .fn()
          .mockRejectedValue(new Error("resolve_dispute_multisig required")),
        invoke: vi.fn(),
      };

      await expect(
        resolveDispute({
          caller: ARBITER,
          agreementId: "agr-1",
          payEmployee: BigInt("500000000"),
          refundEmployer: BigInt("300000000"),
          remainingBalance: BigInt("800000000"),
          client: multisigClient,
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof SorobanContractError && err.code === "MultisigRequired",
      );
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

  describe("getArbiter", () => {
    it("reads get_arbiter() from the contract", async () => {
      const client: SorobanClient = {
        simulate: vi.fn().mockResolvedValue({ result: ARBITER }),
        invoke: vi.fn(),
      };
  it("round-trips numeric agreement ids as u64 and string ids as strings", () => {
  it("round-trips numeric agreement ids as u128 and string ids as strings", () => {
    const numeric = encodeAgreementId("17");
    expect(scValToNative(numeric)).toBe(BigInt(17));
    expect(decodeAgreementId(numeric)).toBe("17");

      const arbiter = await getArbiter({
        networkId: "testnet",
        contractId: "C_STELLO_PAY",
        client,
      });
    const stringId = encodeAgreementId("agreement-abc");
    expect(scValToNative(stringId)).toBe("agreement-abc");
    expect(decodeAgreementId(stringId)).toBe("agreement-abc");
    expect(decodeAgreementId(nativeToScVal(BigInt(99)))).toBe("99");
  });

      expect(arbiter).toBe(ARBITER);
      expect(client.simulate).toHaveBeenCalledWith({
        contractId: "C_STELLO_PAY",
        method: "get_arbiter",
        args: [],
        networkId: "testnet",
      });
    });
  it("requires a configured contract id", () => {
    const previous = process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID;
    delete process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID;
    expect(() => getStelloPayContractId()).toThrow(/NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID/);
    process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    expect(getStelloPayContractId()).toBe(
      "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4",
    expect(() => getStelloPayContractId()).toThrow(
      /NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID/,
    );
    if (previous === undefined) delete process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID;
    else process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID = previous;
  });
});
