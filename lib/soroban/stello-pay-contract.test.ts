// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  canRaiseDispute,
  filterRaisedDisputesForAddress,
  getArbiter,
  isArbiterAddress,
  raiseDispute,
  resolveDispute,
  type Agreement,
} from "./stello-pay-contract";
import { SorobanContractError, type SorobanClient } from "./client";

const EMPLOYER = "GEMPLOYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1";
const CONTRIBUTOR = "GCONTRIBUTORAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2";
const ARBITER = "GARBITERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA3";
const OUTSIDER = "GOUTSIDERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4";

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
}

function makeMockClient(): SorobanClient {
  return {
    simulate: vi.fn().mockResolvedValue({ result: undefined }),
    invoke: vi.fn().mockResolvedValue({ result: undefined, txHash: "tx-hash-1" }),
  };
}

describe("stello_pay_contract dispute bindings", () => {
  describe("canRaiseDispute", () => {
    it("allows employer or contributor on Active or Paused agreements without a dispute", () => {
      expect(canRaiseDispute(makeAgreement({ status: "Active" }), EMPLOYER)).toBe(true);
      expect(canRaiseDispute(makeAgreement({ status: "Paused" }), CONTRIBUTOR)).toBe(true);
    });

    it("blocks outsiders, non-eligible statuses, and already-disputed agreements", () => {
      expect(canRaiseDispute(makeAgreement({ status: "Active" }), OUTSIDER)).toBe(false);
      expect(canRaiseDispute(makeAgreement({ status: "Completed" }), EMPLOYER)).toBe(false);
      expect(canRaiseDispute(makeAgreement({ status: "Cancelled" }), EMPLOYER)).toBe(false);
      expect(canRaiseDispute(makeAgreement({ status: "Created" }), EMPLOYER)).toBe(false);
      expect(
        canRaiseDispute(makeAgreement({ dispute_status: "Raised" }), EMPLOYER),
      ).toBe(false);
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
  });

  describe("getArbiter", () => {
    it("reads get_arbiter() from the contract", async () => {
      const client: SorobanClient = {
        simulate: vi.fn().mockResolvedValue({ result: ARBITER }),
        invoke: vi.fn(),
      };

      const arbiter = await getArbiter({
        networkId: "testnet",
        contractId: "C_STELLO_PAY",
        client,
      });

      expect(arbiter).toBe(ARBITER);
      expect(client.simulate).toHaveBeenCalledWith({
        contractId: "C_STELLO_PAY",
        method: "get_arbiter",
        args: [],
        networkId: "testnet",
      });
    });
  });
});
