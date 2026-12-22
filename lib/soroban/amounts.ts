/**
 * Token base-unit conversion for Soroban i128 amounts.
 *
 * Stellar Asset Contracts (SAC) and most Stellar tokens use 7 decimals, the
 * same precision as stroops. All arithmetic is done with BigInt on decimal
 * strings so floating point never touches an amount.
 */

export const SAC_DECIMALS = 7;

/**
 * Converts a positive decimal string (e.g. "1500.50") into token base units.
 * Throws on invalid input, negative values, or more decimals than supported.
 */
export function decimalToBaseUnits(
  raw: string,
  decimals: number = SAC_DECIMALS,
): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 38) {
    throw new RangeError(`Invalid token decimals: ${decimals}`);
  }
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new Error("Amount must be a positive decimal number.");
  }
  const [whole, fraction = ""] = trimmed.split(".");
  if (fraction.length > decimals) {
    throw new Error(`Amount can have at most ${decimals} decimal places.`);
  }
  const scale = BigInt(10) ** BigInt(decimals);
  const padded = fraction.padEnd(decimals, "0");
  return BigInt(whole) * scale + (padded ? BigInt(padded) : BigInt(0));
}

/**
 * Converts integer token base units back to a clean decimal string without
 * trailing zeros.
 */
export function baseUnitsToDecimal(
  units: bigint,
  decimals: number = SAC_DECIMALS,
): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 38) {
    throw new RangeError(`Invalid token decimals: ${decimals}`);
  }
  const negative = units < BigInt(0) ? "-" : "";
  const absolute = units < BigInt(0) ? -units : units;
  const scale = BigInt(10) ** BigInt(decimals);
  const whole = absolute / scale;
  const remainder = absolute % scale;
  if (remainder === BigInt(0)) return `${negative}${whole}`;
  const fraction = remainder
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return `${negative}${whole}.${fraction}`;
}

/** Returns true when `raw` is a strictly positive decimal within `decimals`. */
export function isValidPositiveAmount(
  raw: string,
  decimals: number = SAC_DECIMALS,
): boolean {
  try {
    return decimalToBaseUnits(raw, decimals) > BigInt(0);
  } catch {
    return false;
  }
}
