export interface ClaimPeriodSummary {
  elapsedPeriods: number;
  claimablePeriods: number;
  nextClaimAt: number | null;
  claimableAmount: bigint;
}

export function calculateClaimPeriods({
  activatedAt,
  periodSeconds,
  claimedPeriods,
  totalPeriods,
  amountPerPeriod,
  now,
}: {
  activatedAt: number | null;
  periodSeconds: number;
  claimedPeriods: number;
  totalPeriods: number | null;
  amountPerPeriod: bigint;
  now: number;
}): ClaimPeriodSummary {
  if (!Number.isSafeInteger(periodSeconds) || periodSeconds <= 0) {
    throw new RangeError("Agreement period must be a positive number of seconds.");
  }
  if (!Number.isSafeInteger(claimedPeriods) || claimedPeriods < 0) {
    throw new RangeError("Claimed period count must be a non-negative integer.");
  }
  if (totalPeriods !== null && (!Number.isSafeInteger(totalPeriods) || totalPeriods < 0)) {
    throw new RangeError("Total period count must be a non-negative integer.");
  }
  if (amountPerPeriod < BigInt(0)) {
    throw new RangeError("Amount per period cannot be negative.");
  }
  if (activatedAt === null) {
    return {
      elapsedPeriods: 0,
      claimablePeriods: 0,
      nextClaimAt: null,
      claimableAmount: BigInt(0),
    };
  }

  const elapsedPeriods = Math.max(
    0,
    Math.floor((now - activatedAt) / periodSeconds),
  );
  const payablePeriods =
    totalPeriods === null
      ? elapsedPeriods
      : Math.min(elapsedPeriods, totalPeriods);
  const claimablePeriods = Math.max(0, payablePeriods - claimedPeriods);
  const nextClaimAt =
    totalPeriods !== null && elapsedPeriods >= totalPeriods
      ? null
      : activatedAt + (elapsedPeriods + 1) * periodSeconds;

  return {
    elapsedPeriods,
    claimablePeriods,
    nextClaimAt,
    claimableAmount: BigInt(claimablePeriods) * amountPerPeriod,
  };
}

export function formatTokenAmount(amount: bigint, decimals: number): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new RangeError("Token decimals must be between 0 and 18.");
  }

  const negative = amount < BigInt(0);
  const absolute = negative ? -amount : amount;
  const scale = BigInt(10) ** BigInt(decimals);
  const whole = absolute / scale;
  const fraction = absolute % scale;
  if (decimals === 0 || fraction === BigInt(0)) {
    return `${negative ? "-" : ""}${whole}`;
  }

  const fractionalDigits = fraction
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}.${fractionalDigits}`;
}

export function formatCountdown(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const days = Math.floor(safeSeconds / 86_400);
  const hours = Math.floor((safeSeconds % 86_400) / 3_600);
  const minutes = Math.floor((safeSeconds % 3_600) / 60);
  const remainingSeconds = safeSeconds % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${remainingSeconds}s`;
  return `${remainingSeconds}s`;
}
