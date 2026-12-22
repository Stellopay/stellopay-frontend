/**
 * Soroban network configuration.
 * @file lib/soroban/config.ts
 *
 * The RBAC integration only activates when a network has an RBAC contract id
 * configured. Network-specific env vars take precedence over the generic
 * `NEXT_PUBLIC_RBAC_CONTRACT_ID` fallback so mainnet and testnet deployments
 * can never accidentally share the same contract.
 * Per-network Soroban RPC and StelloPay contract configuration.
 *
 * Reads `NEXT_PUBLIC_SOROBAN_RPC_URL_<NET>` and
 * `NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_<NET>` live from `process.env` so Next.js
 * can inline public variables at build time and tests can stub them with
 * `vi.stubEnv`.
 *
 * This module intentionally has no runtime imports from `@stellar/stellar-sdk`
 * so it remains lightweight and Edge-safe when imported by
 * `lib/security-headers.ts` (used from `middleware.ts`).
 */

import type { Network } from "@/types/wallet";

/** Network IDs supported by StelloPay's Soroban configuration. */
export type SorobanNetworkId = "stellar" | "testnet" | "futurenet";

export const STELLAR_NETWORK_PASSPHRASES: Record<SorobanNetworkId, string> = {
/**
 * Resolved Soroban configuration for a single Stellar network.
 *
 * Returned by {@link getSorobanConfig} when both an RPC URL and a contract ID
 * are configured and valid for the network.
 */
export interface SorobanConfig {
  /** Normalized Soroban RPC base URL (no trailing slash). */
  rpcUrl: string;
  /** Stellar network passphrase used for building and signing transactions. */
  passphrase: string;
  /** Deployed `stello_pay_contract` StrKey contract ID (`C...`). */
  contractId: string;
}

/**
 * Canonical Stellar network passphrases for supported networks.
 * Mirrors `Networks.*` from `@stellar/stellar-sdk` and
 * `lib/stellar/freighter.ts`.
 */
export const SOROBAN_NETWORK_PASSPHRASES: Record<SorobanNetworkId, string> = {
  stellar: "Public Global Stellar Network ; September 2015",
  testnet: "Test SDF Network ; September 2015",
  futurenet: "Test SDF Future Network ; October 2022",
};

export const SOROBAN_RPC_URLS: Record<SorobanNetworkId, string> = {
  stellar: "https://mainnet.sorobanrpc.com",
  testnet: "https://soroban-testnet.stellar.org",
  futurenet: "https://rpc-futurenet.stellar.org",
};

export const SOROBAN_HORIZON_URLS: Record<SorobanNetworkId, string> = {
  stellar: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
  futurenet: "https://horizon-futurenet.stellar.org",
};

export function isSorobanNetworkId(id: string): id is SorobanNetworkId {
  return Object.prototype.hasOwnProperty.call(SOROBAN_RPC_URLS, id);
interface RawNetworkEnv {
  rpcUrl: string | undefined;
  contractId: string | undefined;
}

export function getNetworkPassphrase(networkId: string): string {
  const key: SorobanNetworkId = isSorobanNetworkId(networkId)
    ? networkId
    : "stellar";
  return (
    process.env.NEXT_PUBLIC_SOROBAN_NETWORK_PASSPHRASE?.trim() ||
    STELLAR_NETWORK_PASSPHRASES[key]
  );
}
const CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/;

export function getSorobanRpcUrl(networkId: string): string {
  const override = process.env.NEXT_PUBLIC_SOROBAN_RPC_URL?.trim();
  if (override) return override;
  const key: SorobanNetworkId = isSorobanNetworkId(networkId)
    ? networkId
    : "stellar";
  return SOROBAN_RPC_URLS[key];
}

export function getSorobanHorizonUrl(networkId: string): string {
  const override = process.env.NEXT_PUBLIC_HORIZON_URL?.trim();
  if (override) return override;
  const key: SorobanNetworkId = isSorobanNetworkId(networkId)
    ? networkId
    : "stellar";
  return SOROBAN_HORIZON_URLS[key];
}

function readEnv(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
/** Returns true when `id` matches a supported Soroban network identifier. */
export function isSorobanNetworkId(id: string): id is SorobanNetworkId {
  return Object.prototype.hasOwnProperty.call(SOROBAN_NETWORK_PASSPHRASES, id);
}

/**
 * Resolves the configured RBAC contract id for a network, or `null` when RBAC
 * is not configured (in which case the app falls back to its local role).
 * Validates and checks whether a URL points to a loopback host where plain
 * `http:` is acceptable for local Soroban nodes / quickstart containers.
 */
export function getRbacContractId(networkId: string): string | null {
  const networkKey = networkId.toUpperCase();
export function isLoopbackHttpUrl(urlString: string): boolean {
  try {
    const url = new URL(urlString);
    return (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

  if (networkKey === "STELLAR" || networkKey === "MAINNET" || networkKey === "PUBLIC") {
    const specific = readEnv(process.env.NEXT_PUBLIC_RBAC_CONTRACT_ID_STELLAR);
    if (specific) return specific;
  } else if (networkKey === "TESTNET") {
    const specific = readEnv(process.env.NEXT_PUBLIC_RBAC_CONTRACT_ID_TESTNET);
    if (specific) return specific;
  } else if (networkKey === "FUTURENET") {
    const specific = readEnv(process.env.NEXT_PUBLIC_RBAC_CONTRACT_ID_FUTURENET);
    if (specific) return specific;
/**
 * Validates and normalizes an RPC URL. Returns `null` when missing, malformed,
 * containing credentials, or using a disallowed protocol.
 */
function normalizeRpcUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  return readEnv(process.env.NEXT_PUBLIC_RBAC_CONTRACT_ID);
  const isLoopback =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  const protocolAllowed =
    parsed.protocol === "https:" || (isLoopback && parsed.protocol === "http:");

  if (!protocolAllowed || parsed.username || parsed.password) {
    return null;
  }

  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Validates a Soroban contract StrKey ID (`C` followed by 55 base32 chars).
 * Returns the trimmed ID or `null` when missing/invalid.
 */
function normalizeContractId(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || !CONTRACT_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Reads the static `NEXT_PUBLIC_*` env vars for the given network.
 * Static property accesses are required for Next.js client bundle inlining.
 */
function readNetworkEnv(networkId: SorobanNetworkId): RawNetworkEnv {
  switch (networkId) {
    case "stellar":
      return {
        rpcUrl: process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET,
        contractId: process.env.NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_MAINNET,
      };
    case "testnet":
      return {
        rpcUrl: process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET,
        contractId: process.env.NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_TESTNET,
      };
    case "futurenet":
      return {
        rpcUrl: process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_FUTURENET,
        contractId: process.env.NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_FUTURENET,
      };
  }
}

/**
 * Returns the Soroban configuration for `network`, or `null` when contract
 * features are not configured (or invalid) for that network.
 *
 * Callers should treat `null` as "contract features unavailable on this
 * network" and surface an appropriate message in the UI.
 *
 * @param network Active wallet network from `WalletProvider`.
 * @returns Validated `{ rpcUrl, passphrase, contractId }` or `null`.
 */
export function getSorobanConfig(network: Network): SorobanConfig | null {
  if (!isSorobanNetworkId(network.id)) {
    return null;
  }

  const raw = readNetworkEnv(network.id);
  const rpcUrl = normalizeRpcUrl(raw.rpcUrl);
  const contractId = normalizeContractId(raw.contractId);

  if (!rpcUrl || !contractId) {
    return null;
  }

  return {
    rpcUrl,
    passphrase: SOROBAN_NETWORK_PASSPHRASES[network.id],
    contractId,
  };
}

/**
 * Returns the unique, validated URL origins (`protocol//host[:port]`) for all
 * configured `NEXT_PUBLIC_SOROBAN_RPC_URL_*` environment variables.
 *
 * Used by `lib/security-headers.ts` to allow only configured Soroban RPC hosts
 * in the CSP `connect-src` directive. Invalid or unset variables are ignored.
 */
export function getConfiguredSorobanRpcOrigins(): string[] {
  const candidates = [
    process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET,
    process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET,
    process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_FUTURENET,
  ];

  const origins = new Set<string>();
  for (const candidate of candidates) {
    const normalized = normalizeRpcUrl(candidate);
    if (!normalized) continue;
    origins.add(new URL(normalized).origin);
  }

  return Array.from(origins);
}
