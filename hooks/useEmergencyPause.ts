"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "@/context/wallet-context";
import { realtimeRegistry } from "@/lib/realtime-registry";
import {
  getEmergencyGuardians,
  getEmergencyPauseState,
  type EmergencyPauseState,
  type EmergencyPauseStatus,
} from "@/lib/soroban/emergency-pause";

const emergencyPauseRequests = new Map<
  string,
  Promise<{ status: EmergencyPauseStatus; guardians: string[] }>
>();

export interface UseEmergencyPauseOptions {
  pollIntervalMs?: number;
  enabled?: boolean;
  fetchState?: (
    signal?: AbortSignal,
  ) => Promise<EmergencyPauseStatus>;
  fetchGuardians?: (signal?: AbortSignal) => Promise<string[]>;
}

export interface UseEmergencyPauseResult {
  status: EmergencyPauseStatus;
  state: EmergencyPauseState | null;
  isPaused: boolean;
  isUnknown: boolean;
  isLoading: boolean;
  guardians: string[];
  isGuardian: boolean;
  refetch: () => Promise<void>;
}

export function useEmergencyPause(
  options: UseEmergencyPauseOptions = {},
): UseEmergencyPauseResult {
  let wallet:
    | ReturnType<typeof useWallet>
    | null = null;
  try {
    wallet = useWallet();
  } catch {
    wallet = null;
  }
  const network = wallet?.network ?? { id: "stellar", name: "Stellar" };
  const address = wallet?.address ?? null;
  const pollIntervalMs = options.pollIntervalMs ?? 60_000;
  const enabled = options.enabled ?? true;
  const [status, setStatus] = useState<EmergencyPauseStatus>({
    status: "unknown",
    state: null,
  });
  const [guardians, setGuardians] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const inFlightRef = useRef<Promise<void> | null>(null);

  const refetch = useCallback(async () => {
    if (!enabled) return;
    const key = `emergency-pause:${network.id}:${address ?? "none"}`;
    const existing = emergencyPauseRequests.get(key);
    if (existing) {
      try {
        const result = await existing;
        setStatus(result.status);
        setGuardians(result.guardians);
        setIsLoading(false);
      } catch {
        setStatus({ status: "unknown", state: null });
        setGuardians([]);
        setIsLoading(false);
      }
      return;
    }
    if (inFlightRef.current) return inFlightRef.current;

    realtimeRegistry.invalidateRequest(key);
    const acquired = realtimeRegistry.acquire<EmergencyPauseStatus>(
      key,
      (signal) =>
        options.fetchState
          ? options.fetchState(signal)
          : getEmergencyPauseState(network, signal),
    );

    const guardianKey = `emergency-guardians:${network.id}:${address ?? "none"}`;
    realtimeRegistry.invalidateRequest(guardianKey);
    const guardiansAcquired = realtimeRegistry.acquire<string[]>(
      guardianKey,
      (signal) =>
        options.fetchGuardians
          ? options.fetchGuardians(signal)
          : getEmergencyGuardians(network, signal),
    );

    const request = Promise.all([
      acquired.promise,
      guardiansAcquired.promise,
    ])
      .then(([nextStatus, nextGuardians]) => {
        setStatus(nextStatus);
        setGuardians(nextGuardians);
        setIsLoading(false);
        realtimeRegistry.emit("emergency-pause-state", nextStatus);
        return { status: nextStatus, guardians: nextGuardians };
      })
      .catch((error) => {
        if (
          error instanceof DOMException &&
          error.name === "AbortError"
        ) {
          return { status: { status: "unknown", state: null } as EmergencyPauseStatus, guardians: [] };
        }
        setStatus({ status: "unknown", state: null });
        setGuardians([]);
        setIsLoading(false);
        return {
          status: { status: "unknown", state: null } as EmergencyPauseStatus,
          guardians: [],
        };
      })
      .finally(() => {
        acquired.dispose();
        guardiansAcquired.dispose();
        inFlightRef.current = null;
        emergencyPauseRequests.delete(key);
      });

    inFlightRef.current = request;
    emergencyPauseRequests.set(key, request);
    return request;
  }, [address, enabled, network, options.fetchGuardians, options.fetchState]);

  useEffect(() => {
    if (!enabled) {
      setIsLoading(false);
      return;
    }
    void refetch();
    const interval = window.setInterval(() => void refetch(), pollIntervalMs);
    const handleFocus = () => void refetch();
    window.addEventListener("focus", handleFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", handleFocus);
    };
  }, [enabled, pollIntervalMs, refetch]);

  return {
    status,
    state: status.state,
    isPaused: status.status === "paused",
    isUnknown: status.status === "unknown",
    isLoading,
    guardians,
    isGuardian:
      Boolean(address) &&
      guardians.some(
        (guardian) => guardian.toUpperCase() === address!.toUpperCase(),
      ),
    refetch,
  };
}
