"use client";

import { useEmergencyPause } from "@/hooks/useEmergencyPause";

export interface ContractWriteGuard {
  disabled: boolean;
  reason: string | null;
  isPaused: boolean;
  isUnknown: boolean;
}

export function useContractWriteGuard(): ContractWriteGuard {
  const { isPaused, isUnknown, isLoading } = useEmergencyPause();

  if (isLoading) {
    return {
      disabled: false,
      reason: null,
      isPaused: false,
      isUnknown,
    };
  }
  if (isPaused) {
    return {
      disabled: true,
      reason:
        "Contract writes are disabled because the stello_pay contract is emergency-paused.",
      isPaused: true,
      isUnknown: false,
    };
  }
  return {
    disabled: false,
    reason: isUnknown
      ? "Contract pause status is unknown. Contract writes rely on simulation."
      : null,
    isPaused: false,
    isUnknown,
  };
}
