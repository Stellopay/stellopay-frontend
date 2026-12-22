import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getEmergencyGuardians,
  getEmergencyPauseState,
  submitEmergencyPauseAction,
} from "./emergency-pause";

const testnet = { id: "testnet", name: "Testnet" };

describe("Soroban emergency pause helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("returns unknown rather than not-paused on RPC failure", async () => {
    vi.stubEnv("NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_TESTNET", "C123");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));

    await expect(getEmergencyPauseState(testnet)).resolves.toEqual({
      status: "unknown",
      state: null,
    });
  });

  it("normalizes paused contract state", async () => {
    vi.stubEnv("NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_TESTNET", "C123");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({
          is_paused: true,
          paused_at: "123",
          timelock_end: null,
        }),
      }),
    );

    await expect(getEmergencyPauseState(testnet)).resolves.toEqual({
      status: "paused",
      state: {
        isPaused: true,
        pausedAt: 123,
        pausedBy: null,
        timelockEnd: null,
        approvals: null,
        approvalThreshold: null,
      },
    });
  });

  it("reads guardians and surfaces unconfigured write actions", async () => {
    vi.stubEnv("NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_TESTNET", "C123");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ guardians: ["GABC", "GDEF"] }),
      }),
    );

    await expect(getEmergencyGuardians(testnet)).resolves.toEqual([
      "GABC",
      "GDEF",
    ]);
    await expect(
      submitEmergencyPauseAction("approve", testnet, "GABC"),
    ).rejects.toThrow(/Soroban contract binding/i);
  });
});
