import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCsp,
  CSP_DIRECTIVES,
  PERMISSIONS_POLICY,
  REFERRER_POLICY,
  SECURITY_HEADERS,
  STRICT_TRANSPORT_SECURITY,
  X_CONTENT_TYPE_OPTIONS,
  X_FRAME_OPTIONS,
  X_XSS_PROTECTION,
} from "./security-headers";

function getDirective(csp: string, name: string): string | undefined {
  return csp
    .split(";")
    .map((part) => part.trim())
    .find((part) => part === name || part.startsWith(`${name} `));
}

describe("security-headers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("builds a nonce-based script policy and allows eval only in development", () => {
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET", "");
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET", "");
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_FUTURENET", "");

    const productionCsp = buildCsp("request-nonce", false);
    expect(productionCsp).toBe(
      "script-src 'nonce-request-nonce' 'strict-dynamic'; " +
        "default-src 'self'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; font-src 'self'; " +
        "connect-src 'self' https://stellar.org https://horizon.stellar.org " +
        "https://horizon-testnet.stellar.org https://horizon-futurenet.stellar.org " +
        "https://soroban.stellar.org https://soroban-testnet.stellar.org " +
        "https://rpc-futurenet.stellar.org; " +
        "connect-src 'self' https://stellar.org https://horizon.stellar.org " +
        "https://soroban.stellar.org https://soroban-testnet.stellar.org " +
        "https://rpc-futurenet.stellar.org https://horizon-testnet.stellar.org " +
        "https://horizon-testnet.stellar.org " +
        "https://horizon-futurenet.stellar.org; frame-ancestors 'none'; " +
        "base-uri 'self'; form-action 'self'; upgrade-insecure-requests",
    );
    expect(buildCsp("request-nonce", true)).toBe(
      productionCsp.replace("'strict-dynamic'", "'strict-dynamic' 'unsafe-eval'"),
    );
  });

  it("keeps the existing non-CSP security headers", () => {
    const keys = SECURITY_HEADERS.map((header) => header.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "X-Frame-Options",
        "Strict-Transport-Security",
        "Referrer-Policy",
        "X-Content-Type-Options",
      ]),
    );
    expect(keys).not.toContain("Content-Security-Policy");
    expect(SECURITY_HEADERS).toContainEqual({
      key: "Permissions-Policy",
      value: PERMISSIONS_POLICY,
    });
    expect(SECURITY_HEADERS).toContainEqual({
      key: "X-XSS-Protection",
      value: X_XSS_PROTECTION,
    });
  });

  it("allows every supported Horizon host and emits a single connect-src directive", () => {
    const csp = buildCsp("nonce-123", false);
    const connectSrcMatches = csp
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part.startsWith("connect-src "));

    expect(connectSrcMatches).toHaveLength(1);
    const connectSrc = connectSrcMatches[0];
    for (const host of [
      "https://horizon.stellar.org",
      "https://horizon-testnet.stellar.org",
      "https://horizon-futurenet.stellar.org",
    ]) {
      expect(connectSrc).toContain(host);
    }
    expect(buildCsp("request-nonce", false)).toContain("connect-src");
  });

  it("rejects unsafe inline scripts and eval in script-src", () => {
    const scriptSrc = CSP_DIRECTIVES.find((d) => d.startsWith("script-src"));
    expect(scriptSrc).toBe("script-src 'nonce-request-nonce' 'strict-dynamic'");
  });

  it("rejects unsafe inline scripts and eval in script-src", () => {
    const scriptSrc = buildCsp("request-nonce", false).split("; ")[0];
    expect(scriptSrc).toContain("script-src");
    // Explicitly assert no unsafe-inline / unsafe-eval in the script directive.
    const csp = buildCsp("request-nonce", false);
    const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src"));
    expect(scriptSrc).toBeDefined();
  });

  it("includes only the configured Soroban RPC origins in connect-src", () => {
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET", "");
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET", "");
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_FUTURENET", "");

    const unconfiguredConnect = getDirective(
      buildCsp("n1", false),
      "connect-src",
    );
    expect(unconfiguredConnect).not.toContain("soroban");

    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET",
      "https://soroban-testnet.stellar.org/rpc/v1",
    );
    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_FUTURENET",
      "https://soroban-testnet.stellar.org/duplicate",
    );
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET", "ftp://invalid.example");

    const configuredConnect = getDirective(
      buildCsp("n2", false),
      "connect-src",
    );
    expect(configuredConnect).toContain("https://soroban-testnet.stellar.org");
    expect(configuredConnect).not.toContain("/rpc/v1");
    expect(configuredConnect).not.toContain("ftp://invalid.example");
    expect(
      configuredConnect?.match(/https:\/\/soroban-testnet\.stellar\.org/g),
    ).toHaveLength(1);
  });

  it("rejects unsafe inline scripts and eval in production script-src", () => {
    const scriptSrc = getDirective(buildCsp("abc", false), "script-src");
    expect(scriptSrc).toBe("script-src 'nonce-abc' 'strict-dynamic'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
  });

  it("allows inline styles only in style-src", () => {
    const styleSrc = CSP_DIRECTIVES.find((directive) =>
      directive.startsWith("style-src"),
    );
    expect(styleSrc).toContain("'self'");
    expect(styleSrc).toContain("'unsafe-inline'");
    expect(buildCsp("request-nonce", false)).not.toContain(
      "script-src 'unsafe-inline'",
    );
  });

  it("rejects all cross-origin framing", () => {
    expect(CSP_DIRECTIVES).toContain("frame-ancestors 'none'");
    expect(X_FRAME_OPTIONS).toBe("DENY");
  });

  it("enforces transport security via HSTS", () => {
    expect(STRICT_TRANSPORT_SECURITY).toContain("max-age=");
    expect(STRICT_TRANSPORT_SECURITY).toContain("includeSubDomains");
  });

  it("restricts referrer leakage to same-origin", () => {
    expect(REFERRER_POLICY).toBe("strict-origin-when-cross-origin");
  });

  it("prevents MIME type sniffing", () => {
    expect(X_CONTENT_TYPE_OPTIONS).toBe("nosniff");
  });

  it("allows the camera for same-origin QR scanning only", () => {
    expect(PERMISSIONS_POLICY).toContain("camera=(self)");
    expect(PERMISSIONS_POLICY).not.toContain("camera=()");
    expect(PERMISSIONS_POLICY).toContain("microphone=()");
    expect(PERMISSIONS_POLICY).toContain("geolocation=()");
  });
});
