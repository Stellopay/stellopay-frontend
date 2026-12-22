/**
 * Grace-period extension policy helpers.
 *
 * All arithmetic stays in whole seconds. The contract's policy caps a single
 * extension call and the cumulative extension as basis points of the
 * agreement's original grace period.
 */

export interface GraceExtensionPolicy {
  maxCumulativeExtensionBps: number;
  maxExtensionPerCallSeconds: number;
}

export interface GraceExtensionLimits {
  maxPerCallSeconds: number;
  cumulativeCapSeconds: number;
  remainingCumulativeSeconds: number;
  maxAdditionalSeconds: number;
}

export type GraceExtensionUnit = "hours" | "days";

export const SECONDS_PER_HOUR = 3_600;
export const SECONDS_PER_DAY = 86_400;

function toNonNegativeInteger(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative number.`);
  }
  return Math.floor(value);
}

/** Derives the per-call and remaining cumulative limits from a contract policy. */
export function getGraceExtensionLimits(
  policy: GraceExtensionPolicy,
  gracePeriodSeconds: number,
  currentExtensionSeconds = 0,
): GraceExtensionLimits {
  const bps = toNonNegativeInteger(
    policy.maxCumulativeExtensionBps,
    "maxCumulativeExtensionBps",
  );
  const maxPerCallSeconds = toNonNegativeInteger(
    policy.maxExtensionPerCallSeconds,
    "maxExtensionPerCallSeconds",
  );
  const base = toNonNegativeInteger(gracePeriodSeconds, "gracePeriodSeconds");
  const current = toNonNegativeInteger(
    currentExtensionSeconds,
    "currentExtensionSeconds",
  );
  const cumulativeCapSeconds = Math.floor((base * bps) / 10_000);
  const remainingCumulativeSeconds = Math.max(
    0,
    cumulativeCapSeconds - current,
  );
  return {
    maxPerCallSeconds,
    cumulativeCapSeconds,
    remainingCumulativeSeconds,
    maxAdditionalSeconds: Math.min(
      maxPerCallSeconds,
      remainingCumulativeSeconds,
    ),
  };
}

/** Returns a user-facing error, or null when `additionalSeconds` is allowed. */
export function validateGraceExtensionSeconds(
  additionalSeconds: number,
  options: {
    policy: GraceExtensionPolicy;
    gracePeriodSeconds: number;
    currentExtensionSeconds?: number;
  },
): string | null {
  if (!Number.isSafeInteger(additionalSeconds) || additionalSeconds <= 0) {
    return "Extension must be a positive whole number of seconds.";
  }
  const limits = getGraceExtensionLimits(
    options.policy,
    options.gracePeriodSeconds,
    options.currentExtensionSeconds ?? 0,
  );
  if (limits.maxAdditionalSeconds <= 0) {
    return "No further grace-period extension is available for this agreement.";
  }
  if (additionalSeconds > limits.maxPerCallSeconds) {
    return `Extension cannot exceed ${limits.maxPerCallSeconds.toLocaleString()} seconds per request.`;
  }
  if (additionalSeconds > limits.remainingCumulativeSeconds) {
    return `Extension exceeds the remaining cumulative cap of ${limits.remainingCumulativeSeconds.toLocaleString()} seconds.`;
  }
  return null;
}

/**
 * Converts an hours/days form value into whole seconds.
 * Returns null for empty, non-positive, non-numeric or fractional-second input.
 */
export function graceExtensionInputToSeconds(
  value: string,
  unit: GraceExtensionUnit,
): number | null {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const multiplier =
    unit === "days" ? SECONDS_PER_DAY : SECONDS_PER_HOUR;
  const seconds = amount * multiplier;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return null;
  return seconds;
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(safe / 86_400);
  const hours = Math.floor((safe % 86_400) / 3_600);
  const minutes = Math.floor((safe % 3_600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  if (days > 0) return `${days}d ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}
