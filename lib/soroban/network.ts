/**
 * Network passphrases and Soroban RPC endpoints for the app's Stellar networks.
 */
import type { Network } from "@/types/wallet";

export const SOROBAN_RPC_URLS: Record<string, string> = {
  stellar: "https://soroban.stellar.org",
  testnet: "https://soroban-testnet.stellar.org",
  futurenet: "https://rpc-futurenet.stellar.org",
};

export const NETWORK_PASSPHRASES: Record<string, string> = {
  stellar: "Public Global Stellar Network ; September 2015",
  testnet: "Test SDF Network ; September 2015",
  futurenet: "Test SDF Future Network ; October 2022",
};

export function getNetworkPassphrase(network: Pick<Network, "id" | "passphrase">): string {
  if (network.passphrase && network.passphrase.trim()) {
    return network.passphrase;
  }
  const passphrase = NETWORK_PASSPHRASES[network.id];
  if (!passphrase) {
    throw new Error(`Unsupported Stellar network: ${network.id}`);
  }
  return passphrase;
}

export function getSorobanRpcUrl(networkId: string): string {
  const override = process.env.NEXT_PUBLIC_SOROBAN_RPC_URL?.trim();
  if (override) return override.replace(/\/+$/, "");
  const url = SOROBAN_RPC_URLS[networkId];
  if (!url) {
    throw new Error(`No Soroban RPC endpoint is configured for network "${networkId}".`);
  }
  return url;
}
