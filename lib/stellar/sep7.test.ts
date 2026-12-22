/**
 * @fileoverview Unit tests for SEP-0007 URI builder and parser.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import {
  buildSep7Uri,
  parseSep7Uri,
  isValidSep7Uri,
  buildSep7SignPayload,
  removeSep7SignatureParam,
  verifySep7Signature,
  fetchStellarTomlSigningKey,
} from "./sep7";

describe("buildSep7Uri", () => {
  const validDestination = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

  it("builds a minimal URI with only destination", () => {
    const uri = buildSep7Uri({ destination: validDestination });
    expect(uri).toBe(`web+stellar:pay?destination=${validDestination}`);
  });

  it("builds a URI with amount", () => {
    const uri = buildSep7Uri({ destination: validDestination, amount: "10.50" });
    expect(uri).toContain("destination=" + validDestination);
    expect(uri).toContain("amount=10.5");
  });

  it("caps amount precision at 7 decimal places", () => {
    const uri = buildSep7Uri({ destination: validDestination, amount: "10.123456789" });
    expect(uri).toContain("amount=10.1234568");
  });

  it("builds a URI with asset code", () => {
    const uri = buildSep7Uri({ destination: validDestination, assetCode: "USDC" });
    expect(uri).toContain("asset_code=USDC");
  });

  it("builds a URI with asset issuer", () => {
    const issuer = "GD5JF5GQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ";
    const uri = buildSep7Uri({ destination: validDestination, assetCode: "USDC", assetIssuer: issuer });
    expect(uri).toContain("asset_issuer=" + issuer);
  });

  it("percent-encodes memo", () => {
    const uri = buildSep7Uri({ destination: validDestination, memo: "Invoice #123" });
    expect(uri).toContain("memo=Invoice%20%23123");
  });

  it("percent-encodes message", () => {
    const uri = buildSep7Uri({ destination: validDestination, message: "Payment for services" });
    expect(uri).toContain("msg=Payment%20for%20services");
  });

  it("includes memo type when memo is provided", () => {
    const uri = buildSep7Uri({ destination: validDestination, memo: "123", memoType: "id" });
    expect(uri).toContain("memo=123");
    expect(uri).toContain("memo_type=id");
  });

  it("rejects invalid destination address", () => {
    expect(() => buildSep7Uri({ destination: "invalid" })).toThrow("Invalid destination address");
  });

  it("rejects negative amounts", () => {
    expect(() => buildSep7Uri({ destination: validDestination, amount: "-10" })).toThrow("Invalid amount");
  });

  it("rejects non-numeric amounts", () => {
    expect(() => buildSep7Uri({ destination: validDestination, amount: "abc" })).toThrow("Invalid amount");
  });

  it("rejects amounts with more than 7 decimal places", () => {
    expect(() => buildSep7Uri({ destination: validDestination, amount: "10.12345678" })).toThrow(
      "Invalid amount",
    );
  });

  it("rejects invalid asset issuer address", () => {
    expect(() =>
      buildSep7Uri({ destination: validDestination, assetCode: "USDC", assetIssuer: "invalid" }),
    ).toThrow("Invalid asset issuer address");
  });
});

describe("parseSep7Uri", () => {
  const validDestination = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

  it("parses a minimal URI with only destination", () => {
    const uri = `web+stellar:pay?destination=${validDestination}`;
    const parsed = parseSep7Uri(uri);
    expect(parsed.destination).toBe(validDestination);
    expect(parsed.amount).toBeUndefined();
  });

  it("parses a URI with amount", () => {
    const uri = `web+stellar:pay?destination=${validDestination}&amount=10.5`;
    const parsed = parseSep7Uri(uri);
    expect(parsed.amount).toBe("10.5");
  });

  it("parses a URI with asset code", () => {
    const uri = `web+stellar:pay?destination=${validDestination}&asset_code=USDC`;
    const parsed = parseSep7Uri(uri);
    expect(parsed.assetCode).toBe("USDC");
  });

  it("parses a URI with asset issuer", () => {
    const issuer = "GD5JF5GQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ";
    const uri = `web+stellar:pay?destination=${validDestination}&asset_code=USDC&asset_issuer=${issuer}`;
    const parsed = parseSep7Uri(uri);
    expect(parsed.assetIssuer).toBe(issuer);
  });

  it("decodes percent-encoded memo", () => {
    const uri = `web+stellar:pay?destination=${validDestination}&memo=Invoice%20%23123&memo_type=text`;
    const parsed = parseSep7Uri(uri);
    expect(parsed.memo).toBe("Invoice #123");
    expect(parsed.memoType).toBe("text");
  });

  it("decodes percent-encoded message", () => {
    const uri = `web+stellar:pay?destination=${validDestination}&msg=Payment%20for%20services`;
    const parsed = parseSep7Uri(uri);
    expect(parsed.message).toBe("Payment for services");
  });

  it("rejects URIs with unknown scheme", () => {
    expect(() => parseSep7Uri("http://example.com")).toThrow("Invalid URI scheme");
  });

  it("rejects URIs without destination", () => {
    expect(() => parseSep7Uri("web+stellar:pay?amount=10")).toThrow("Missing required parameter");
  });

  it("rejects URIs with invalid destination", () => {
    expect(() => parseSep7Uri("web+stellar:pay?destination=invalid")).toThrow("Invalid destination address");
  });

  it("rejects URIs with invalid amount", () => {
    expect(() =>
      parseSep7Uri(`web+stellar:pay?destination=${validDestination}&amount=-10`),
    ).toThrow("Invalid amount");
  });

  it("rejects URIs with invalid asset issuer", () => {
    expect(() =>
      parseSep7Uri(`web+stellar:pay?destination=${validDestination}&asset_issuer=invalid`),
    ).toThrow("Invalid asset issuer address");
  });
});

describe("round-trip tests", () => {
  const validDestination = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
  const validIssuer = "GD5JF5GQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ7KQ";

  it("round-trips a simple URI", () => {
    const original = { destination: validDestination };
    const uri = buildSep7Uri(original);
    const parsed = parseSep7Uri(uri);
    expect(parsed.destination).toBe(original.destination);
  });

  it("round-trips a URI with all parameters", () => {
    const original = {
      destination: validDestination,
      amount: "10.50",
      assetCode: "USDC",
      assetIssuer: validIssuer,
      memo: "Invoice #123",
      memoType: "text" as const,
      message: "Payment for services",
    };
    const uri = buildSep7Uri(original);
    const parsed = parseSep7Uri(uri);
    expect(parsed.destination).toBe(original.destination);
    expect(parsed.amount).toBe("10.5");
    expect(parsed.assetCode).toBe(original.assetCode);
    expect(parsed.assetIssuer).toBe(original.assetIssuer);
    expect(parsed.memo).toBe(original.memo);
    expect(parsed.memoType).toBe(original.memoType);
    expect(parsed.message).toBe(original.message);
  });

  it("round-trips a URI with special characters in memo", () => {
    const original = {
      destination: validDestination,
      memo: "Hello & goodbye! @user #tag",
      memoType: "text" as const,
    };
    const uri = buildSep7Uri(original);
    const parsed = parseSep7Uri(uri);
    expect(parsed.memo).toBe(original.memo);
  });
});

describe("isValidSep7Uri", () => {
  const validDestination = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

  it("returns true for valid URIs", () => {
    const uri = `web+stellar:pay?destination=${validDestination}`;
    expect(isValidSep7Uri(uri)).toBe(true);
  });

  it("returns false for URIs with invalid scheme", () => {
    expect(isValidSep7Uri("http://example.com")).toBe(false);
  });

  it("returns false for URIs with invalid destination", () => {
    expect(isValidSep7Uri("web+stellar:pay?destination=invalid")).toBe(false);
  });

  it("returns false for URIs with invalid amount", () => {
    expect(isValidSep7Uri(`web+stellar:pay?destination=${validDestination}&amount=-10`)).toBe(false);
  });

  it("returns false for empty string", () => {
    expect(isValidSep7Uri("")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// origin_domain and signature field parsing
// ---------------------------------------------------------------------------

describe("parseSep7Uri – origin_domain and signature", () => {
  const validDestination = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

  it("parses origin_domain when present", () => {
    const uri = `web+stellar:pay?destination=${validDestination}&origin_domain=example.com`;
    const parsed = parseSep7Uri(uri);
    expect(parsed.originDomain).toBe("example.com");
  });

  it("parses signature when present", () => {
    const uri = `web+stellar:pay?destination=${validDestination}&signature=ABCD1234`;
    const parsed = parseSep7Uri(uri);
    expect(parsed.signature).toBe("ABCD1234");
  });

  it("returns undefined for origin_domain and signature when absent", () => {
    const uri = `web+stellar:pay?destination=${validDestination}`;
    const parsed = parseSep7Uri(uri);
    expect(parsed.originDomain).toBeUndefined();
    expect(parsed.signature).toBeUndefined();
  });
});

describe("buildSep7Uri – origin_domain and signature", () => {
  const validDestination = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

  it("includes origin_domain when provided", () => {
    const uri = buildSep7Uri({ destination: validDestination, originDomain: "example.com" });
    expect(uri).toContain("origin_domain=example.com");
  });

  it("includes signature when provided", () => {
    const uri = buildSep7Uri({ destination: validDestination, signature: "ABCD1234" });
    expect(uri).toContain("signature=ABCD1234");
  });

  it("omits origin_domain and signature when not provided", () => {
    const uri = buildSep7Uri({ destination: validDestination });
    expect(uri).not.toContain("origin_domain");
    expect(uri).not.toContain("signature");
  });
});

// ---------------------------------------------------------------------------
// buildSep7SignPayload and removeSep7SignatureParam
// ---------------------------------------------------------------------------

describe("removeSep7SignatureParam", () => {
  const dest = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

  it("removes the signature parameter from a URI", () => {
    const uri = `web+stellar:pay?destination=${dest}&signature=ABCD1234`;
    const result = removeSep7SignatureParam(uri);
    expect(result).not.toContain("signature");
    expect(result).toContain(`destination=${dest}`);
  });

  it("preserves all other parameters when removing signature", () => {
    const uri = `web+stellar:pay?destination=${dest}&amount=10&signature=ABCD1234&origin_domain=example.com`;
    const result = removeSep7SignatureParam(uri);
    expect(result).toContain("amount=10");
    expect(result).toContain("origin_domain=example.com");
    expect(result).not.toContain("signature");
  });

  it("returns the URI unchanged when no signature param is present", () => {
    const uri = `web+stellar:pay?destination=${dest}&amount=10`;
    expect(removeSep7SignatureParam(uri)).toBe(uri);
  });

  it("returns the input unchanged for a non-SEP-7 URI", () => {
    const uri = "https://example.com?signature=abc";
    expect(removeSep7SignatureParam(uri)).toBe(uri);
  });
});

describe("buildSep7SignPayload", () => {
  const dest = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

  it("produces a payload starting with sep7:pos.sign followed by a null byte", () => {
    const uri = `web+stellar:pay?destination=${dest}`;
    const payload = buildSep7SignPayload(uri);
    const prefix = "sep7:pos.sign";
    const enc = new TextEncoder();
    const prefixBytes = enc.encode(prefix);
    // First bytes must match the prefix.
    for (let i = 0; i < prefixBytes.length; i++) {
      expect(payload[i]).toBe(prefixBytes[i]);
    }
    // Byte after prefix must be null.
    expect(payload[prefixBytes.length]).toBe(0x00);
  });

  it("strips the signature parameter before building the payload", () => {
    const uri = `web+stellar:pay?destination=${dest}&signature=SIG`;
    const payload = buildSep7SignPayload(uri);
    const text = new TextDecoder().decode(payload);
    expect(text).not.toContain("signature=SIG");
    expect(text).toContain(`destination=${dest}`);
  });

  it("produces a deterministic payload (same input → same output)", () => {
    const uri = `web+stellar:pay?destination=${dest}&amount=10`;
    expect(buildSep7SignPayload(uri)).toEqual(buildSep7SignPayload(uri));
  });
});

// ---------------------------------------------------------------------------
// verifySep7Signature – unit tests with known keypair
// ---------------------------------------------------------------------------

describe("verifySep7Signature", () => {
  const dest = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns unsigned when no origin_domain and no signature", async () => {
    const uri = `web+stellar:pay?destination=${dest}`;
    const result = await verifySep7Signature(uri);
    expect(result.status).toBe("unsigned");
  });

  it("returns unsigned when origin_domain is present but no signature", async () => {
    const uri = `web+stellar:pay?destination=${dest}&origin_domain=example.com`;
    const result = await verifySep7Signature(uri);
    expect(result.status).toBe("unsigned");
  });

  it("returns invalid when signature is present but origin_domain is missing", async () => {
    const uri = `web+stellar:pay?destination=${dest}&signature=ABCD1234`;
    const result = await verifySep7Signature(uri);
    expect(result.status).toBe("invalid");
    if (result.status === "invalid") {
      expect(result.reason).toMatch(/origin_domain/i);
    }
  });

  it("returns invalid when the stellar.toml fetch fails", async () => {
    vi.spyOn(global, "fetch").mockRejectedValueOnce(new Error("network error"));
    const uri = `web+stellar:pay?destination=${dest}&origin_domain=unreachable.example&signature=ABCD1234`;
    const result = await verifySep7Signature(uri);
    expect(result.status).toBe("invalid");
  });

  it("returns invalid when the stellar.toml does not contain URI_REQUEST_SIGNING_KEY", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce({
      ok: true,
      text: async () => "NETWORK_PASSPHRASE=testnet\n",
    } as Response);
    const uri = `web+stellar:pay?destination=${dest}&origin_domain=example.com&signature=ABCD1234`;
    const result = await verifySep7Signature(uri);
    expect(result.status).toBe("invalid");
  });

  it("returns invalid for a malformed URI", async () => {
    const result = await verifySep7Signature("not-a-uri");
    expect(result.status).toBe("invalid");
  });

  /**
   * Known-keypair test vector for SEP-0007 signature verification.
   *
   * Generates a WebCrypto Ed25519 keypair, encodes the public key as a valid
   * Stellar G-address (using the same base32+CRC encoding our decoder reads),
   * signs the SEP-0007 payload, and verifies end-to-end via verifySep7Signature.
   *
   * This exercises the full path: buildSep7SignPayload → WebCrypto verify → "signed".
   */
  it("returns signed for a valid known-keypair signature (test vector)", async () => {
    // Generate an Ed25519 keypair.
    const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);

    // Export raw public key (32 bytes).
    const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));

    // Encode raw key as a valid Stellar G-address:
    // Layout: [0x30 version][32 raw bytes][2 crc bytes] → base32
    const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    function encodeBase32(bytes: Uint8Array): string {
      let bits = 0, value = 0, output = "";
      for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
          output += ALPHABET[(value >>> (bits - 5)) & 31];
          bits -= 5;
        }
      }
      if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
      return output;
    }
    function crc16Xmodem(data: number[]): number {
      let crc = 0;
      for (const byte of data) {
        for (let i = 0; i < 8; i++) {
          const bit = (crc ^ (byte << (8 + i))) & 0x8000;
          crc = ((crc << 1) & 0xffff) ^ (bit ? 0x1021 : 0);
        }
      }
      return crc;
    }
    const payload33 = [6 << 3, ...rawPub]; // version 0x30 + 32 raw bytes
    const crc = crc16Xmodem(payload33);
    const keyBytes = new Uint8Array([...payload33, crc & 0xff, (crc >> 8) & 0xff]);
    const gAddress = encodeBase32(keyBytes);

    // Build URI (without signature).
    const uri = `web+stellar:pay?destination=${dest}&amount=5&origin_domain=testdomain.example`;
    const payloadBytes = buildSep7SignPayload(uri);

    // Sign with the private key.
    const sigBytes = await crypto.subtle.sign("Ed25519", keyPair.privateKey, payloadBytes);
    const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sigBytes)))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

    // Mock stellar.toml fetch to return our generated G-address.
    vi.spyOn(global, "fetch").mockResolvedValueOnce({
      ok: true,
      text: async () => `URI_REQUEST_SIGNING_KEY="${gAddress}"\n`,
    } as Response);

    const signedUri = `${uri}&signature=${sigB64}`;
    const result = await verifySep7Signature(signedUri);
    expect(result.status).toBe("signed");
  });
});

// ---------------------------------------------------------------------------
// fetchStellarTomlSigningKey
// ---------------------------------------------------------------------------

describe("fetchStellarTomlSigningKey", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns the signing key when present in the toml", async () => {
    const key = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
    vi.spyOn(global, "fetch").mockResolvedValueOnce({
      ok: true,
      text: async () => `URI_REQUEST_SIGNING_KEY="${key}"\n`,
    } as Response);
    const result = await fetchStellarTomlSigningKey("example.com");
    expect(result).toBe(key);
  });

  it("returns null when the toml does not contain the key", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce({
      ok: true,
      text: async () => "NETWORK_PASSPHRASE=testnet\n",
    } as Response);
    expect(await fetchStellarTomlSigningKey("example.com")).toBeNull();
  });

  it("returns null when the fetch fails", async () => {
    vi.spyOn(global, "fetch").mockRejectedValueOnce(new Error("network"));
    expect(await fetchStellarTomlSigningKey("bad.example")).toBeNull();
  });

  it("returns null for domains with path traversal", async () => {
    expect(await fetchStellarTomlSigningKey("../etc/passwd")).toBeNull();
  });

  it("returns null when HTTP status is non-200", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce({
      ok: false,
      status: 404,
    } as Response);
    expect(await fetchStellarTomlSigningKey("example.com")).toBeNull();
  });
});
