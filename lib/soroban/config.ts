/**
 * Soroban network configuration.
 *
 * The RBAC integration only activates when a network has an RBAC contract id
 * configured. Network-specific env vars take precedence over the generic
 * `NEXT_PUBLIC_RBAC_CONTRACT_ID` fallback so mainnet and testnet deployments
 * can never accidentally share the same contract.
 */

export type SorobanNetworkId = "stellar" | "testnet" | "futurenet";

export const STELLAR_NETWORK_PASSPHRASES: Record<SorobanNetworkId, string> = {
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
}

/**
 * Resolves the configured RBAC contract id for a network, or `null` when RBAC
 * is not configured (in which case the app falls back to its local role).
 */
export function getRbacContractId(networkId: string): string | null {
  const networkKey = networkId.toUpperCase();

  if (networkKey === "STELLAR" || networkKey === "MAINNET" || networkKey === "PUBLIC") {
    const specific = readEnv(process.env.NEXT_PUBLIC_RBAC_CONTRACT_ID_STELLAR);
    if (specific) return specific;
  } else if (networkKey === "TESTNET") {
    const specific = readEnv(process.env.NEXT_PUBLIC_RBAC_CONTRACT_ID_TESTNET);
    if (specific) return specific;
  } else if (networkKey === "FUTURENET") {
    const specific = readEnv(process.env.NEXT_PUBLIC_RBAC_CONTRACT_ID_FUTURENET);
    if (specific) return specific;
  }

  return readEnv(process.env.NEXT_PUBLIC_RBAC_CONTRACT_ID);
}
