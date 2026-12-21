/**
 * Thin adapter over @stellar/freighter-api. All Freighter access goes through
 * this module so tests can mock it without touching the browser extension.
 */

import {
  getAddress as freighterGetAddress,
  getNetwork as freighterGetNetwork,
  isConnected as freighterIsConnected,
  requestAccess as freighterRequestAccess,
  signTransaction as freighterSignTransaction,
} from "@stellar/freighter-api";

const USER_REJECTED_CODE = 4001;

export class FreighterNotInstalledError extends Error {
  readonly code = "FREIGHTER_NOT_INSTALLED";
  constructor() {
    super(
      "Freighter extension is not installed. Install it at https://freighter.app",
    );
    this.name = "FreighterNotInstalledError";
  }
}

export class FreighterUserRejectedError extends Error {
  readonly code = "USER_REJECTED";
  constructor() {
    super("The user rejected the Freighter request.");
    this.name = "FreighterUserRejectedError";
  }
}

export async function isFreighterInstalled(): Promise<boolean> {
  try {
    const { isConnected } = await freighterIsConnected();
    return typeof isConnected === "boolean";
  } catch {
    return false;
  }
}

export async function getFreighterAddress(): Promise<string | null> {
  await requestFreighterAccessIfNeeded();
  const result = await freighterGetAddress();
  const address =
    typeof result === "string"
      ? result
      : (result as { address?: string; error?: unknown }).address;
  const error = (result as { error?: unknown }).error;
  if (error) return null;
  return address || null;
}

export async function getFreighterNetwork(): Promise<{
  network: string;
  networkPassphrase: string;
} | null> {
  const result = await freighterGetNetwork();
  const error = (result as { error?: unknown }).error;
  if (error) return null;
  return {
    network: result.network,
    networkPassphrase: result.networkPassphrase,
  };
}

async function requestFreighterAccessIfNeeded(): Promise<void> {
  const connected = await isFreighterInstalled();
  if (!connected) throw new FreighterNotInstalledError();
  const access = await freighterRequestAccess();
  const error = (access as { error?: { code?: number; message?: string } }).error;
  if (error) {
    if (error.code === USER_REJECTED_CODE) throw new FreighterUserRejectedError();
    throw new Error(error.message ?? "Freighter access request failed.");
  }
}

/**
 * Signs a transaction XDR with Freighter and returns the signed XDR.
 */
export async function signFreighterTransaction(
  transactionXdr: string,
  networkPassphrase: string,
  address?: string,
): Promise<string> {
  const installed = await isFreighterInstalled();
  if (!installed) throw new FreighterNotInstalledError();

  const result = (await freighterSignTransaction(transactionXdr, {
    networkPassphrase,
    address,
  })) as
    | string
    | {
        signedTxXdr?: string;
        error?: { code?: number; message?: string };
      };

  if (typeof result === "string") {
    return result;
  }

  if (result?.error) {
    if (result.error.code === USER_REJECTED_CODE) {
      throw new FreighterUserRejectedError();
    }
    throw new Error(result.error.message ?? "Freighter signing failed.");
  }

  if (!result?.signedTxXdr) {
    throw new Error("Freighter returned an empty signed transaction.");
  }
  return result.signedTxXdr;
}
