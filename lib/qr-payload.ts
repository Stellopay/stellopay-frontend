/**
 * @fileoverview Parsing helpers for QR payloads scanned into recipient fields.
 *
 * Supported payloads:
 * - Plain Stellar public addresses (`G...`) and muxed accounts (`M...`)
 * - SEP-0007 `web+stellar:pay` payment URIs (address, amount, asset, memo...)
 *
 * Every payload is validated before it is returned so callers can safely fill
 * form fields without touching the network.
 */

import { isValidStellarAddress } from "@/utils/stellarAddress";
import { isValidSep7Uri, parseSep7Uri, type ParsedSep7Uri } from "./stellar/sep7";

export type QrScanResult =
  | { kind: "address"; address: string }
  | { kind: "sep7"; raw: string; payment: ParsedSep7Uri };

/**
 * Parses a raw decoded QR string into a validated scan result.
 * Returns `null` for anything that is not a Stellar address or SEP-0007 pay URI.
 */
export function parseQrPayload(raw: string): QrScanResult | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^web\+stellar:/i.test(trimmed)) {
    if (!isValidSep7Uri(trimmed)) return null;
    try {
      return { kind: "sep7", raw: trimmed, payment: parseSep7Uri(trimmed) };
    } catch {
      return null;
    }
  }

  if (isValidStellarAddress(trimmed)) {
    return { kind: "address", address: trimmed.trim().toUpperCase() };
  }

  return null;
}

/** Extracts the recipient address from a scan result. */
export function recipientFromScan(result: QrScanResult): string {
  return result.kind === "sep7" ? result.payment.destination : result.address;
}
