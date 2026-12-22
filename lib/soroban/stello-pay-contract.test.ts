// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
  encodeAgreementId,
  extendGracePeriod,
  finalizeGracePeriod,
  getGraceExtensionPolicy,
  getGracePeriodEnd,
  getStelloPayContractId,
  isGracePeriodActive,
  normalizeSorobanErrorMessage,
  parseAgreementNative,
  parseGraceExtensionPolicyNative,
  pauseAgreement,
  resumeAgreement,
  type SorobanCallContext,
} from "./stello-pay-contract";

const SOURCE = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const EMPLOYER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const TOKEN = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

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
        max_cumulative_extension_bps: 5_000,
        max_extension_per_call_seconds: BigInt(3_600),
      },
      {
        type: {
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

  it("round-trips numeric agreement ids as u128 and string ids as strings", () => {
    const numeric = encodeAgreementId("17");
    expect(scValToNative(numeric)).toBe(BigInt(17));
    expect(decodeAgreementId(numeric)).toBe("17");
    const stringId = encodeAgreementId("agreement-abc");
    expect(scValToNative(stringId)).toBe("agreement-abc");
    expect(decodeAgreementId(stringId)).toBe("agreement-abc");
  });

  it("requires a configured contract id", () => {
    delete process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID;
    expect(() => getStelloPayContractId()).toThrow(
      /NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID/,
    );
  });
});
