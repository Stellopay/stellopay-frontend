import {
  Asset,
  BASE_FEE,
  Networks,
  Operation,
  Server,
  TransactionBuilder,
  StrKey,
  type Transaction,
} from "@stellar/stellar-sdk";
import type { Network } from "@/types/wallet";
import { getHorizonBaseUrl } from "@/lib/stellar/horizon";

export interface ChangeTrustParams {
  sourceAddress: string;
  code: string;
  issuer: string;
  limit: "0" | "MAX";
  network: Network;
  signedTransactionXdr?: string;
}

export function getNetworkPassphrase(network: Network): string {
  if (network.passphrase) return network.passphrase;
  if (network.id === "stellar") return Networks.PUBLIC;
  if (network.id === "testnet") return Networks.TESTNET;
  if (network.id === "futurenet") return Networks.FUTURENET;
  throw new Error(`Unsupported Stellar network: ${network.id}`);
}

export function validateTrustlineAsset(code: string, issuer: string): void {
  const normalizedCode = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,12}$/.test(normalizedCode)) {
    throw new Error("Asset code must contain 1-12 letters or numbers.");
  }
  if (!StrKey.isValidEd25519PublicKey(issuer.trim())) {
    throw new Error("Enter a valid Stellar issuer G-address.");
  }
}

export function calculateReserveImpact(
  nativeBalance: string,
  subentryCount: number,
  sellingLiabilities = "0",
): { reserveIncrease: string; spendableAfter: string } {
  const reserveIncrease = "0.5";
  const toStroops = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0") || "0");
  };
  const fromStroops = (value: bigint) => {
    const whole = value / 10_000_000n;
    const fraction = (value % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
    return `${whole}${fraction ? `.${fraction}` : ""}`;
  };
  const reserve = BigInt(2 + subentryCount) * 5_000_000n;
  const nextReserve = reserve + 5_000_000n;
  const available = toStroops(nativeBalance) - nextReserve - toStroops(sellingLiabilities);
  return {
    reserveIncrease,
    spendableAfter: fromStroops(available > 0n ? available : 0n),
  };
}

export function canRemoveTrustline(params: {
  balance: string;
  buyingLiabilities: string;
  sellingLiabilities: string;
}): { eligible: boolean; reason?: string } {
  const toStroops = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole || "0") * 10_000_000n +
      BigInt(fraction.padEnd(7, "0") || "0");
  };
  if (toStroops(params.balance) !== 0n ||
      toStroops(params.buyingLiabilities) !== 0n ||
      toStroops(params.sellingLiabilities) !== 0n) {
    return {
      eligible: false,
      reason: "Remove this asset from open offers and spend its full balance first.",
    };
  }
  return { eligible: true };
}

export async function buildChangeTrustTransaction(params: ChangeTrustParams): Promise<string> {
  validateTrustlineAsset(params.code, params.issuer);
  const passphrase = getNetworkPassphrase(params.network);
  const server = new Server(getHorizonBaseUrl(params.network), {
    allowHttp: getHorizonBaseUrl(params.network).startsWith("http://"),
  });
  const account = await server.loadAccount(params.sourceAddress);
  const asset = new Asset(params.code.trim().toUpperCase(), params.issuer.trim());
  const transaction = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(Operation.changeTrust({
      asset,
      limit: params.limit === "0" ? "0" : undefined,
    }))
    .setTimeout(180)
    .build();
  return transaction.toXDR();
}

export async function submitChangeTrustTransaction(
  signedTransactionXdr: string,
  network: Network,
): Promise<{ hash: string }> {
  const passphrase = getNetworkPassphrase(network);
  const server = new Server(getHorizonBaseUrl(network), {
    allowHttp: getHorizonBaseUrl(network).startsWith("http://"),
  });
  const transaction = TransactionBuilder.fromXDR(signedTransactionXdr, passphrase) as Transaction;
  const result = await server.submitTransaction(transaction);
  return { hash: result.hash };
}
