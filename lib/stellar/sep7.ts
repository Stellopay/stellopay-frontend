/**
 * @fileoverview SEP-0007 URI builder, parser, and signature verifier for Stellar payment requests.
 *
 * SEP-0007 defines a URI scheme for Stellar payment requests:
 * web+stellar:pay?destination=<address>&amount=<amount>&asset_code=<code>&asset_issuer=<issuer>&memo=<memo>&msg=<message>
 *
 * This module provides strict validation and encoding/decoding for building and parsing
 * these URIs. All memo values are percent-encoded to ensure safe transmission.
 *
 * Security notes:
 * - Destination addresses are validated using isValidStellarAddress from utils/stellarAddress.ts
 * - Amounts are capped at 7 decimal places (Stellar's precision limit)
 * - Negative amounts are rejected
 * - Only the web+stellar:pay scheme is accepted (unknown schemes are rejected)
 * - Memo values are always percent-encoded when building and decoded when parsing
 * - Signature verification follows the SEP-0007 spec exactly:
 *   payload = "sep7:pos.sign" + 0x0 + "web+stellar:" + "pay" + "?" + queryStringWithoutSignature
 */

import { isValidStellarAddress } from "@/utils/stellarAddress";

/** Maximum decimal places for Stellar amounts (protocol precision limit). */
const MAX_AMOUNT_DECIMALS = 7;

/** Valid SEP-0007 URI scheme. */
const STELLAR_PAY_SCHEME = "web+stellar:pay";

/**
 * Parameters for building a SEP-0007 payment URI.
 */
export interface Sep7PayParams {
  /** The destination Stellar address (G... or M...). */
  destination: string;
  /** Optional amount in decimal format (e.g., "10.50"). Capped at 7 decimals. */
  amount?: string;
  /** Optional asset code (e.g., "USDC", "XLM"). */
  assetCode?: string;
  /** Optional asset issuer address (required for custom assets). */
  assetIssuer?: string;
  /** Optional memo value (will be percent-encoded). */
  memo?: string;
  /** Optional memo type (text, id, hash, return). Defaults to "text". */
  memoType?: "text" | "id" | "hash" | "return";
  /** Optional human-readable message (will be percent-encoded). */
  message?: string;
  /** Optional origin domain that issued the request (e.g. "example.com"). */
  originDomain?: string;
  /** Optional base64-encoded Ed25519 signature over the SEP-7 payload. */
  signature?: string;
}

/**
 * Parsed SEP-0007 payment URI components.
 */
export interface ParsedSep7Uri {
  /** The destination Stellar address. */
  destination: string;
  /** The amount if present. */
  amount?: string;
  /** The asset code if present. */
  assetCode?: string;
  /** The asset issuer if present. */
  assetIssuer?: string;
  /** The memo value if present. */
  memo?: string;
  /** The memo type if present. */
  memoType?: string;
  /** The message if present. */
  message?: string;
  /** The origin_domain field if present. */
  originDomain?: string;
  /** The base64-encoded signature if present. */
  signature?: string;
}

/**
 * Result of a SEP-0007 signature verification attempt.
 */
export type Sep7VerificationResult =
  | { status: "signed"; signingKey: string }
  | { status: "unsigned" }
  | { status: "invalid"; reason: string };

/**
 * Validates an amount string for Stellar payment URIs.
 *
 * - Must be a valid decimal number
 * - Must be non-negative
 * - Must not exceed 7 decimal places
 *
 * @param amount - The amount string to validate.
 * @returns true if valid, false otherwise.
 */
function isValidAmount(amount: string): boolean {
  if (typeof amount !== "string" || amount.trim() === "") {
    return false;
  }

  // Check if it's a valid decimal number
  const num = Number(amount);
  if (isNaN(num)) {
    return false;
  }

  // Reject negative amounts
  if (num < 0) {
    return false;
  }

  // Check decimal precision
  if (amount.includes(".")) {
    const decimalPart = amount.split(".")[1];
    if (decimalPart && decimalPart.length > MAX_AMOUNT_DECIMALS) {
      return false;
    }
  }

  return true;
}

/**
 * Formats an amount to ensure it doesn't exceed 7 decimal places.
 *
 * @param amount - The amount string to format.
 * @returns The formatted amount string.
 * @throws Error if the amount is invalid.
 */
function formatAmount(amount: string): string {
  if (!isValidAmount(amount)) {
    throw new Error(
      `Invalid amount: ${amount}. Amount must be a non-negative decimal with at most ${MAX_AMOUNT_DECIMALS} decimal places.`,
    );
  }

  const num = Number(amount);
  // Round to 7 decimal places to ensure precision cap
  return num.toFixed(MAX_AMOUNT_DECIMALS).replace(/\.?0+$/, "");
}

/**
 * Percent-encodes a value for safe URI inclusion.
 *
 * Uses encodeURIComponent but preserves certain characters that are
 * safe in query parameters for better readability.
 *
 * @param value - The value to encode.
 * @returns The percent-encoded value.
 */
function encodeQueryParam(value: string): string {
  return encodeURIComponent(value);
}

/**
 * Decodes a percent-encoded query parameter value.
 *
 * @param value - The percent-encoded value.
 * @returns The decoded value.
 */
function decodeQueryParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // If decoding fails, return the original value
    return value;
  }
}

/**
 * Builds a SEP-0007 payment URI from the given parameters.
 *
 * The destination address is validated using isValidStellarAddress.
 * Amounts are validated and capped at 7 decimal places.
 * Memo and message values are percent-encoded.
 *
 * @param params - The payment parameters.
 * @returns The complete SEP-0007 URI.
 * @throws Error if validation fails.
 *
 * @example
 * buildSep7Uri({
 *   destination: "GD5...",
 *   amount: "10.50",
 *   assetCode: "USDC",
 *   assetIssuer: "GA5...",
 *   memo: "Invoice #123"
 * });
 * // => "web+stellar:pay?destination=GD5...&amount=10.5&asset_code=USDC&asset_issuer=GA5...&memo=Invoice%20%23123"
 */
export function buildSep7Uri(params: Sep7PayParams): string {
  const { destination, amount, assetCode, assetIssuer, memo, memoType = "text", message, originDomain, signature } = params;

  // Validate destination
  if (!isValidStellarAddress(destination)) {
    throw new Error(`Invalid destination address: ${destination}`);
  }

  // Validate and format amount if provided
  let formattedAmount: string | undefined;
  if (amount !== undefined && amount !== "") {
    formattedAmount = formatAmount(amount);
  }

  // Build query parameters
  const queryParams = new URLSearchParams();

  // Destination is required
  queryParams.set("destination", destination);

  // Add optional parameters
  if (formattedAmount !== undefined) {
    queryParams.set("amount", formattedAmount);
  }

  if (assetCode !== undefined && assetCode !== "") {
    queryParams.set("asset_code", assetCode);
  }

  if (assetIssuer !== undefined && assetIssuer !== "") {
    // Validate issuer address
    if (!isValidStellarAddress(assetIssuer)) {
      throw new Error(`Invalid asset issuer address: ${assetIssuer}`);
    }
    queryParams.set("asset_issuer", assetIssuer);
  }

  if (memo !== undefined && memo !== "") {
    queryParams.set("memo", encodeQueryParam(memo));
    queryParams.set("memo_type", memoType);
  }

  if (message !== undefined && message !== "") {
    queryParams.set("msg", encodeQueryParam(message));
  }

  if (originDomain !== undefined && originDomain !== "") {
    queryParams.set("origin_domain", originDomain);
  }

  if (signature !== undefined && signature !== "") {
    queryParams.set("signature", signature);
  }

  return `${STELLAR_PAY_SCHEME}?${queryParams.toString()}`;
}

/**
 * Parses a SEP-0007 payment URI into its components.
 *
 * Only accepts URIs with the web+stellar:pay scheme.
 * Rejects unknown schemes and malformed URIs.
 * Validates the destination address and amount format.
 *
 * @param uri - The SEP-0007 URI to parse.
 * @returns The parsed URI components.
 * @throws Error if the URI is invalid or uses an unknown scheme.
 *
 * @example
 * parseSep7Uri("web+stellar:pay?destination=GD5...&amount=10.5");
 * // => { destination: "GD5...", amount: "10.5" }
 */
export function parseSep7Uri(uri: string): ParsedSep7Uri {
  if (typeof uri !== "string" || uri.trim() === "") {
    throw new Error("URI must be a non-empty string");
  }

  // Check scheme
  if (!uri.startsWith(`${STELLAR_PAY_SCHEME}?`)) {
    throw new Error(
      `Invalid URI scheme. Expected "${STELLAR_PAY_SCHEME}?" but got "${uri.slice(0, 20)}..."`,
    );
  }

  // Extract query string
  const queryString = uri.slice(`${STELLAR_PAY_SCHEME}?`.length);
  const queryParams = new URLSearchParams(queryString);

  // Parse destination (required)
  const destination = queryParams.get("destination");
  if (!destination) {
    throw new Error("Missing required parameter: destination");
  }

  // Validate destination
  if (!isValidStellarAddress(destination)) {
    throw new Error(`Invalid destination address: ${destination}`);
  }

  // Parse optional parameters
  const amount = queryParams.get("amount") || undefined;
  const assetCode = queryParams.get("asset_code") || undefined;
  const assetIssuer = queryParams.get("asset_issuer") || undefined;
  const memo = queryParams.get("memo") || undefined;
  const memoType = queryParams.get("memo_type") || undefined;
  const message = queryParams.get("msg") || undefined;
  const originDomain = queryParams.get("origin_domain") || undefined;
  const signature = queryParams.get("signature") || undefined;

  // Validate amount if present
  if (amount !== undefined && !isValidAmount(amount)) {
    throw new Error(`Invalid amount: ${amount}`);
  }

  // Validate asset issuer if present
  if (assetIssuer !== undefined && !isValidStellarAddress(assetIssuer)) {
    throw new Error(`Invalid asset issuer address: ${assetIssuer}`);
  }

  // Decode memo and message if present
  const decodedMemo = memo !== undefined ? decodeQueryParam(memo) : undefined;
  const decodedMessage = message !== undefined ? decodeQueryParam(message) : undefined;

  return {
    destination,
    amount,
    assetCode,
    assetIssuer,
    memo: decodedMemo,
    memoType,
    message: decodedMessage,
    originDomain,
    signature,
  };
}

/**
 * Validates a SEP-0007 URI without throwing.
 *
 * @param uri - The URI to validate.
 * @returns true if valid, false otherwise.
 */
export function isValidSep7Uri(uri: string): boolean {
  try {
    parseSep7Uri(uri);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// SEP-0007 Signature verification
// ---------------------------------------------------------------------------

/**
 * The fixed prefix defined by the SEP-0007 spec for the signed payload.
 * payload = prefix_byte + "sep7:pos.sign" + 0x0 + "web+stellar:" + "pay?" + queryStringWithoutSignature
 *
 * From the spec:
 *   payload = <prefix> + <operation> + <null byte> + <uri-without-signature>
 *   where prefix = "sep7:pos.sign" and <null byte> = 0x0
 *   and <uri-without-signature> = the full URI with the signature parameter stripped.
 */
const SEP7_SIGN_PREFIX = "sep7:pos.sign";

/**
 * Build the exact byte payload that was signed per the SEP-0007 spec.
 *
 * Layout:
 *   <prefix_string> | 0x00 | <uri_without_signature>
 *
 * where <uri_without_signature> is the full web+stellar:pay?... URI with the
 * &signature=... (or ?signature=...) parameter removed but all other params
 * preserved verbatim, including their original percent-encoding.
 *
 * @param uri - The full SEP-0007 URI (may include the signature parameter).
 * @returns Uint8Array of the payload to verify against.
 */
export function buildSep7SignPayload(uri: string): Uint8Array {
  // Strip the signature parameter from the URI before hashing.
  const uriWithoutSig = removeSep7SignatureParam(uri);

  const prefix = SEP7_SIGN_PREFIX;
  const enc = new TextEncoder();
  const prefixBytes = enc.encode(prefix);
  const uriBytes = enc.encode(uriWithoutSig);

  // Layout: [prefix][0x00][uri_without_signature]
  const payload = new Uint8Array(prefixBytes.length + 1 + uriBytes.length);
  payload.set(prefixBytes, 0);
  payload[prefixBytes.length] = 0x00;
  payload.set(uriBytes, prefixBytes.length + 1);
  return payload;
}

/**
 * Remove the `signature` parameter from a SEP-0007 URI, preserving all other
 * parameters and their original ordering/encoding.
 */
export function removeSep7SignatureParam(uri: string): string {
  if (!uri.startsWith(`${STELLAR_PAY_SCHEME}?`)) return uri;

  const queryString = uri.slice(`${STELLAR_PAY_SCHEME}?`.length);
  // Split on & boundaries and filter out the signature param.
  const parts = queryString.split("&").filter((part) => {
    const key = part.split("=")[0];
    return key !== "signature";
  });
  return `${STELLAR_PAY_SCHEME}?${parts.join("&")}`;
}

/**
 * Decode a base64url or base64 string into a Uint8Array.
 * SEP-0007 signatures are base64url-encoded ('+' → '-', '/' → '_', no padding).
 */
function base64ToBytes(b64: string): Uint8Array {
  // Normalize base64url → standard base64
  const standard = b64.replace(/-/g, "+").replace(/_/g, "/");
  // Add padding if missing
  const padded = standard.padEnd(
    standard.length + ((4 - (standard.length % 4)) % 4),
    "=",
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Decode a Stellar strkey (G...) into the raw 32-byte Ed25519 public key.
 *
 * Stellar strkeys use RFC 4648 base32 (alphabet A-Z2-7) with a 2-byte
 * version prefix and a 2-byte CRC-16 checksum. The raw payload (between
 * version and checksum) is the 32-byte Ed25519 key for G-addresses.
 *
 * Layout: [version(1)] [payload(32)] [checksum(2)] → base32-encoded → 56 chars.
 * Version byte for Ed25519 public key: 0x30 (decimal 48).
 *
 * Returns null on any decode or checksum failure.
 */
function stellarKeyToRawBytes(gAddress: string): Uint8Array | null {
  // Stellar base32 alphabet (RFC 4648)
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const lookup: Record<string, number> = {};
  for (let i = 0; i < ALPHABET.length; i++) lookup[ALPHABET[i]] = i;

  // Decode base32 → bytes
  const str = gAddress.toUpperCase().replace(/=+$/, "");
  if (str.length !== 56) return null; // 35 bytes base32-encodes to 56 chars

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of str) {
    if (!(char in lookup)) return null;
    value = (value << 5) | lookup[char];
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  // 35 bytes: 1 version + 32 payload + 2 checksum
  if (bytes.length !== 35) return null;

  // Version byte for Ed25519 public key is 6 << 3 = 48 = 0x30
  if (bytes[0] !== 6 << 3) return null;

  // Verify CRC-16/XMODEM checksum (little-endian, over first 33 bytes)
  const data = bytes.slice(0, 33);
  const checksum = bytes[33] | (bytes[34] << 8);
  let crc = 0;
  for (const byte of data) {
    for (let i = 0; i < 8; i++) {
      const bit = (crc ^ (byte << (8 + i))) & 0x8000;
      crc = ((crc << 1) & 0xffff) ^ (bit ? 0x1021 : 0);
    }
  }
  // CRC is stored little-endian in the strkey
  const expectedCrc = ((crc & 0xff) | ((crc >> 8) & 0xff) << 8);
  if (checksum !== expectedCrc) return null;

  return new Uint8Array(bytes.slice(1, 33));
}

/**
 * Verify a SEP-0007 signature using the Web Crypto Ed25519 API.
 *
 * @param payload - The raw payload bytes (from buildSep7SignPayload).
 * @param signatureB64 - The base64 or base64url-encoded signature from the URI.
 * @param rawPublicKey - The 32-byte raw Ed25519 public key.
 * @returns true if the signature is valid, false otherwise.
 */
async function verifyEd25519Signature(
  payload: Uint8Array,
  signatureB64: string,
  rawPublicKey: Uint8Array,
): Promise<boolean> {
  try {
    const signatureBytes = base64ToBytes(signatureB64);
    // Use ArrayBuffer to satisfy TypeScript's strict BufferSource overload
    const keyBuffer = rawPublicKey.buffer.slice(
      rawPublicKey.byteOffset,
      rawPublicKey.byteOffset + rawPublicKey.byteLength,
    ) as ArrayBuffer;
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyBuffer,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    const sigBuffer = signatureBytes.buffer.slice(
      signatureBytes.byteOffset,
      signatureBytes.byteOffset + signatureBytes.byteLength,
    ) as ArrayBuffer;
    const payloadBuffer = payload.buffer.slice(
      payload.byteOffset,
      payload.byteOffset + payload.byteLength,
    ) as ArrayBuffer;
    return await crypto.subtle.verify("Ed25519", cryptoKey, sigBuffer, payloadBuffer);
  } catch {
    return false;
  }
}

/**
 * Fetch the stellar.toml for a given domain and extract URI_REQUEST_SIGNING_KEY.
 *
 * Returns null when the toml is unreachable or the key is absent.
 * This function is intentionally side-effect-free and does not cache.
 *
 * @param originDomain - The domain to fetch the stellar.toml from (e.g. "example.com").
 * @param signal - Optional AbortSignal.
 */
export async function fetchStellarTomlSigningKey(
  originDomain: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    // Sanitize: only allow simple domain/host, no path traversal.
    const domain = originDomain.trim().replace(/\/+$/, "");
    if (!domain || domain.includes("@") || domain.includes("..")) return null;

    const url = `https://${domain}/.well-known/stellar.toml`;
    const res = await fetch(url, {
      headers: { Accept: "text/plain, */*" },
      cache: "no-store",
      signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    // Extract URI_REQUEST_SIGNING_KEY = "G..."
    const match = text.match(/URI_REQUEST_SIGNING_KEY\s*=\s*["']?([A-Z2-7]{56})["']?/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * Verify the SEP-0007 signature on a URI.
 *
 * Returns:
 *  - { status: "unsigned" }  — no origin_domain or signature field; treat as unverified.
 *  - { status: "signed"; signingKey }  — valid signature verified against origin_domain toml.
 *  - { status: "invalid"; reason }  — signature present but tampered / key mismatch / fetch failed.
 *
 * @param uri - The full SEP-0007 URI.
 * @param signal - Optional AbortSignal to cancel the stellar.toml fetch.
 */
export async function verifySep7Signature(
  uri: string,
  signal?: AbortSignal,
): Promise<Sep7VerificationResult> {
  let parsed: ParsedSep7Uri;
  try {
    parsed = parseSep7Uri(uri);
  } catch {
    return { status: "invalid", reason: "URI is not a valid SEP-0007 pay URI" };
  }

  // No origin_domain and no signature → unverified (not invalid).
  if (!parsed.originDomain && !parsed.signature) {
    return { status: "unsigned" };
  }

  // Has signature but no origin_domain → invalid (can't fetch the key).
  if (parsed.signature && !parsed.originDomain) {
    return { status: "invalid", reason: "signature present but origin_domain is missing" };
  }

  // Has origin_domain but no signature → unverified.
  if (parsed.originDomain && !parsed.signature) {
    return { status: "unsigned" };
  }

  // Both present — attempt to verify.
  const signingKey = await fetchStellarTomlSigningKey(parsed.originDomain!, signal);
  if (!signingKey) {
    return {
      status: "invalid",
      reason: `Could not retrieve URI_REQUEST_SIGNING_KEY from ${parsed.originDomain}/.well-known/stellar.toml`,
    };
  }

  const rawKey = stellarKeyToRawBytes(signingKey);
  if (!rawKey) {
    return {
      status: "invalid",
      reason: `URI_REQUEST_SIGNING_KEY "${signingKey}" is not a valid Stellar public key`,
    };
  }

  const payload = buildSep7SignPayload(uri);
  const valid = await verifyEd25519Signature(payload, parsed.signature!, rawKey);

  if (valid) {
    return { status: "signed", signingKey };
  }
  return { status: "invalid", reason: "Signature does not match the URI_REQUEST_SIGNING_KEY" };
}
