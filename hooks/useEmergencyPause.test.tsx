import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEmergencyPause } from "./useEmergencyPause";
import { realtimeRegistry } from "@/lib/realtime-registry";

vi.mock("@/context/wallet-context", () => ({
  useWallet: () => ({
    address: "GABC",
    network: { id: "testnet", name: "Testnet" },
  }),
}));

describe("useEmergencyPause", () => {
  beforeEach(() => {
    realtimeRegistry.clear();
  });

  it("deduplicates concurrent state and guardian requests", async () => {
    const fetchState = vi.fn(async () => ({
      status: "paused" as const,
      state: {
        isPaused: true,
        pausedAt: 100,
        pausedBy: "GABC",
        timelockEnd: null,
        approvals: null,
        approvalThreshold: null,
      },
    }));
    const fetchGuardians = vi.fn(async () => ["GABC"]);

    const first = renderHook(() =>
      useEmergencyPause({ fetchState, fetchGuardians }),
    );
    const second = renderHook(() =>
      useEmergencyPause({ fetchState, fetchGuardians }),
    );

    await waitFor(() => expect(first.result.current.isPaused).toBe(true));
    await waitFor(() => expect(second.result.current.isGuardian).toBe(true));
    expect(fetchState).toHaveBeenCalledTimes(1);
    expect(fetchGuardians).toHaveBeenCalledTimes(1);
  });

  it("polls and refreshes on window focus", async () => {
    vi.useFakeTimers();
    const fetchState = vi.fn(async () => ({
      status: "not_paused" as const,
      state: {
        isPaused: false,
        pausedAt: null,
        pausedBy: null,
        timelockEnd: null,
        approvals: null,
        approvalThreshold: null,
      },
    }));
    const fetchGuardians = vi.fn(async () => []);

    renderHook(() =>
      useEmergencyPause({
        fetchState,
        fetchGuardians,
        pollIntervalMs: 60_000,
      }),
    );
    await act(async () => {});
    expect(fetchState).toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(fetchState.mock.calls.length).toBeGreaterThanOrEqual(2);
    vi.useRealTimers();
  });
});
