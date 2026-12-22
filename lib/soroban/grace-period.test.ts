import { describe, expect, it } from "vitest";
import {
  formatCountdown,
  getGraceExtensionLimits,
  graceExtensionInputToSeconds,
  validateGraceExtensionSeconds,
} from "./grace-period";

describe("lib/soroban/grace-period", () => {
  it("derives per-call and cumulative limits from the policy", () => {
    const limits = getGraceExtensionLimits(
      { maxCumulativeExtensionBps: 10_000, maxExtensionPerCallSeconds: 3_600 },
      7_200,
      1_800,
    );
    expect(limits).toEqual({
      maxPerCallSeconds: 3_600,
      cumulativeCapSeconds: 7_200,
      remainingCumulativeSeconds: 5_400,
      maxAdditionalSeconds: 3_600,
    });
  });

  it("honours the per-call cap", () => {
    const policy = {
      maxCumulativeExtensionBps: 10_000,
      maxExtensionPerCallSeconds: 3_600,
    };
    expect(
      validateGraceExtensionSeconds(7_200, {
        policy,
        gracePeriodSeconds: 86_400,
      }),
    ).toMatch(/per request/i);
    expect(
      validateGraceExtensionSeconds(3_600, {
        policy,
        gracePeriodSeconds: 86_400,
      }),
    ).toBeNull();
  });

  it("honours the cumulative bps cap", () => {
    const policy = {
      maxCumulativeExtensionBps: 5_000,
      maxExtensionPerCallSeconds: 10_000,
    };
    // 50% of 3600s = 1800s cumulative; 1200s already used leaves 600s.
    expect(
      validateGraceExtensionSeconds(1_200, {
        policy,
        gracePeriodSeconds: 3_600,
        currentExtensionSeconds: 1_200,
      }),
    ).toMatch(/cumulative cap of 600/i);
    expect(
      validateGraceExtensionSeconds(600, {
        policy,
        gracePeriodSeconds: 3_600,
        currentExtensionSeconds: 1_200,
      }),
    ).toBeNull();
    expect(
      validateGraceExtensionSeconds(1, {
        policy,
        gracePeriodSeconds: 3_600,
        currentExtensionSeconds: 1_800,
      }),
    ).toMatch(/No further grace-period extension/i);
  });

  it("rejects zero, negative and non-integer seconds", () => {
    const policy = {
      maxCumulativeExtensionBps: 10_000,
      maxExtensionPerCallSeconds: 10_000,
    };
    expect(
      validateGraceExtensionSeconds(0, { policy, gracePeriodSeconds: 100 }),
    ).toMatch(/positive whole number/i);
    expect(
      validateGraceExtensionSeconds(-5, { policy, gracePeriodSeconds: 100 }),
    ).toMatch(/positive whole number/i);
    expect(
      validateGraceExtensionSeconds(1.5, { policy, gracePeriodSeconds: 100 }),
    ).toMatch(/positive whole number/i);
  });

  it("converts hours and days to seconds", () => {
    expect(graceExtensionInputToSeconds("24", "hours")).toBe(86_400);
    expect(graceExtensionInputToSeconds("1.5", "days")).toBe(129_600);
    expect(graceExtensionInputToSeconds("0", "hours")).toBeNull();
    expect(graceExtensionInputToSeconds("-1", "days")).toBeNull();
    expect(graceExtensionInputToSeconds("abc", "hours")).toBeNull();
    expect(graceExtensionInputToSeconds("", "hours")).toBeNull();
  });

  it("formats countdowns", () => {
    expect(formatCountdown(0)).toBe("00:00:00");
    expect(formatCountdown(65)).toBe("00:01:05");
    expect(formatCountdown(90_061)).toBe("1d 01:01:01");
  });
});
