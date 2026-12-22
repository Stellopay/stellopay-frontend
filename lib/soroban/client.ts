import {
  Address,
  BASE_FEE,
  Contract,
  Networks,
  nativeToScVal,
  rpc,
  scValToNative,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import type { Network } from "@/types/wallet";
import { signFreighterTransaction } from "@/lib/stellar/freighter";

export interface SorobanConfig {
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
  startLedger: number;
}

export class SorobanConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SorobanConfigurationError";
  }
}

function networkSettings(network: Network): {
  contractId: string | undefined;
  rpcUrl: string;
  networkPassphrase: string;
} {
  switch (network.id) {
    case "stellar":
      return {
        contractId: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_STELLAR,
        rpcUrl:
          process.env.NEXT_PUBLIC_STELLAR_RPC_URL_STELLAR ??
          "https://soroban-rpc.stellar.org",
        networkPassphrase: network.passphrase ?? Networks.PUBLIC,
      };
    case "testnet":
      return {
        contractId: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_TESTNET,
        rpcUrl:
          process.env.NEXT_PUBLIC_STELLAR_RPC_URL_TESTNET ??
          "https://soroban-testnet.stellar.org",
        networkPassphrase: network.passphrase ?? Networks.TESTNET,
      };
    case "futurenet":
      return {
        contractId: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_FUTURENET,
        rpcUrl:
          process.env.NEXT_PUBLIC_STELLAR_RPC_URL_FUTURENET ??
          "https://rpc-futurenet.stellar.org",
        networkPassphrase:
          network.passphrase ?? "Test SDF Future Network ; October 2022",
      };
    default:
      throw new SorobanConfigurationError(
        `Soroban claims are not configured for the ${network.name} network.`,
      );
  }
}

export function getSorobanConfig(network: Network): SorobanConfig {
  const settings = networkSettings(network);
  if (!settings.contractId?.trim()) {
    throw new SorobanConfigurationError(
      `Set NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_${network.id.toUpperCase()} to enable claims on ${network.name}.`,
    );
  }

  const configuredStartLedger = process.env.NEXT_PUBLIC_STELLO_START_LEDGER;
  const startLedger = configuredStartLedger
    ? Number(configuredStartLedger)
    : 1;
  if (!Number.isSafeInteger(startLedger) || startLedger < 1) {
    throw new SorobanConfigurationError(
      "NEXT_PUBLIC_STELLO_START_LEDGER must be a positive ledger number.",
    );
  }

  return {
    contractId: settings.contractId.trim(),
    rpcUrl: settings.rpcUrl,
    networkPassphrase: settings.networkPassphrase,
    startLedger,
  };
}

export function createSorobanServer(config: SorobanConfig): rpc.Server {
  return new rpc.Server(config.rpcUrl);
}

export function contractCall(
  contractId: string,
  method: string,
  ...args: ReturnType<typeof nativeToScVal>[]
) {
  return new Contract(contractId).call(method, ...args);
}

export function scAddress(address: string) {
  return new Address(address).toScVal();
}

export function scU32(value: number) {
  return nativeToScVal(value, { type: "u32" });
}

export function scU128(value: string) {
  return nativeToScVal(BigInt(value), { type: "u128" });
}

export function scU32Vector(values: number[]) {
  return nativeToScVal(values, { type: "u32" });
}

export function decodeScVal(value: Parameters<typeof scValToNative>[0]): unknown {
  return scValToNative(value);
}

export function readSimulationResult(
  simulation: Awaited<
    ReturnType<rpc.Server["simulateTransaction"]>
  >,
): unknown {
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(simulation.error);
  }
  if (!simulation.result) {
    throw new Error("Soroban RPC returned no contract result.");
  }
  return decodeScVal(simulation.result.retval);
}

export async function simulateContractCall(
  server: rpc.Server,
  sourceAddress: string,
  networkPassphrase: string,
  contractId: string,
  method: string,
  args: ReturnType<typeof nativeToScVal>[],
): Promise<unknown> {
  const sourceAccount = await server.getAccount(sourceAddress);
  const transaction = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(contractCall(contractId, method, ...args))
    .setTimeout(30)
    .build();

  const simulation = await server.simulateTransaction(transaction);
  return readSimulationResult(simulation);
}

export async function simulateSignAndSend(
  server: rpc.Server,
  sourceAddress: string,
  networkPassphrase: string,
  contractId: string,
  method: string,
  args: ReturnType<typeof nativeToScVal>[],
): Promise<string> {
  const sourceAccount = await server.getAccount(sourceAddress);
  const transaction = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(contractCall(contractId, method, ...args))
    .setTimeout(30)
    .build();

  const simulation = await server.simulateTransaction(transaction);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(simulation.error);
  }
  const prepared = rpc.assembleTransaction(transaction, simulation).build();
  const signedXdr = await signFreighterTransaction(
    prepared.toXDR(),
    networkPassphrase,
    sourceAddress,
  );
  const signedTransaction = TransactionBuilder.fromXDR(
    signedXdr,
    networkPassphrase,
  );
  const submitted = await server.sendTransaction(signedTransaction);

  if (
    submitted.status === "ERROR" ||
    submitted.status === "TRY_AGAIN_LATER"
  ) {
    throw new Error(
      `Soroban RPC could not queue the signed claim transaction (${submitted.status}).`,
    );
  }

  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = await server.getTransaction(submitted.hash);
    if (result.status === "SUCCESS") return submitted.hash;
    if (result.status === "FAILED") {
      throw new Error("The claim transaction failed on the Stellar network.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  throw new Error(
    `Claim transaction ${submitted.hash} was submitted but not confirmed before the wait timed out.`,
  );
}
