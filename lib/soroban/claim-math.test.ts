import { describe, expect, it } from "vitest";
import {
  calculateClaimPeriods,
  formatCountdown,
  formatTokenAmount,
} from "./claim-math";

describe("payroll claim period calculations", () => {
  const agreement = {
    activatedAt: 1_000,
    periodSeconds: 60,
    claimedPeriods: 0,
    totalPeriods: 4,
    amountPerPeriod: 2_500_000n,
  };

  it("does not make the next period available before its boundary", () => {
    expect(calculateClaimPeriods({ ...agreement, now: 1_059 })).toEqual({
      elapsedPeriods: 0,
      claimablePeriods: 0,
      nextClaimAt: 1_060,
      claimableAmount: 0n,
    });
  });

  it("makes a period available exactly at the boundary and caps the schedule", () => {
    expect(calculateClaimPeriods({ ...agreement, now: 1_060 })).toEqual({
      elapsedPeriods: 1,
      claimablePeriods: 1,
      nextClaimAt: 1_120,
      claimableAmount: 2_500_000n,
    });
    expect(
      calculateClaimPeriods({
        ...agreement,
        claimedPeriods: 3,
        now: 1_240,
      }),
    ).toEqual({
      elapsedPeriods: 4,
      claimablePeriods: 1,
      nextClaimAt: null,
      claimableAmount: 2_500_000n,
    });
  });

  it("does not report a countdown before activation", () => {
    expect(
      calculateClaimPeriods({
        ...agreement,
        activatedAt: null,
        now: 1_060,
      }),
    ).toEqual({
      elapsedPeriods: 0,
      claimablePeriods: 0,
      nextClaimAt: null,
      claimableAmount: 0n,
    });
  });
});

describe("claim display formatting", () => {
  it("formats token units without floating-point rounding", () => {
    expect(formatTokenAmount(123_456_789n, 7)).toBe("12.3456789");
    expect(formatTokenAmount(1_000_000n, 6)).toBe("1");
    expect(formatTokenAmount(125n, 0)).toBe("125");
  });

  it("formats short claim countdowns", () => {
    expect(formatCountdown(3_661)).toBe("1h 1m");
    expect(formatCountdown(59)).toBe("59s");
  });
});
