import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  nativeToScVal,
  rpc,
  scValToNative,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";
import type { Network } from "@/types/wallet";
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import { getNetworkPassphrase, getSorobanRpcUrl } from "./network";

export type MultisigOperationType =
  | "ContractUpgrade"
  | "LargePayment"
  | "DisputeResolution";

export interface MultisigOperation {
  id: string;
  kind: string;
  kindValues: unknown[];
  creator: string;
  status: string;
  createdAt: number | null;
  expiresAt: number | null;
  approvals: string[];
  threshold: number;
}

export interface MultisigSignerState {
  contractId: string;
  signers: string[];
  threshold: number;
  pendingSignerChange: {
    signers: string[];
    threshold: number;
    proposedAt: number | null;
    activationTimestamp: number | null;
  } | null;
  signerChangeDelay: number | null;
  operations: MultisigOperation[];
}

export const SIMULATION_SOURCE =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

function configuredContractId(networkId: string): string | null {
  switch (networkId) {
    case "stellar":
      return (
        process.env.NEXT_PUBLIC_MULTISIG_CONTRACT_ID_MAINNET?.trim() ||
        process.env.NEXT_PUBLIC_MULTISIG_CONTRACT_ID_STELLAR?.trim() ||
        null
      );
    case "testnet":
      return process.env.NEXT_PUBLIC_MULTISIG_CONTRACT_ID_TESTNET?.trim() || null;
    case "futurenet":
      return process.env.NEXT_PUBLIC_MULTISIG_CONTRACT_ID_FUTURENET?.trim() || null;
    default:
      return null;
  }
}

function configuredRpcUrl(networkId: string): string | null {
  switch (networkId) {
    case "stellar":
      return (
        process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET?.trim() ||
        process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_STELLAR?.trim() ||
        null
      );
    case "testnet":
      return process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET?.trim() || null;
    case "futurenet":
      return process.env.NEXT_PUBLIC_SOROBAN_RPC_URL_FUTURENET?.trim() || null;
    default:
      return null;
  }
}

function field(value: unknown, key: string): unknown {
  if (value instanceof Map) return value.get(key);
  if (typeof value === "object" && value !== null) {
    return (value as Record<string, unknown>)[key];
  }
  return undefined;
}

function enumParts(value: unknown): [string, unknown[]] {
  if (Array.isArray(value) && typeof value[0] === "string") {
    return [value[0], value.slice(1)];
  }
  if (value instanceof Map && value.size > 0) {
    const [name, payload] = value.entries().next().value as [unknown, unknown];
    return [
      String(name),
      payload === null || payload === undefined
        ? []
        : Array.isArray(payload)
          ? payload
          : [payload],
    ];
  }
  if (typeof value === "object" && value !== null) {
    const [name] = Object.keys(value);
    if (name) {
      const payload = (value as Record<string, unknown>)[name];
      return [
        name,
        payload === null || payload === undefined
          ? []
          : Array.isArray(payload)
            ? payload
            : [payload],
      ];
    }
  }
  throw new Error("Soroban returned an invalid multisig operation kind.");
}

function asAddress(value: unknown, label: string): string {
  if (value instanceof Address) return value.toString();
  if (typeof value === "string") return value;
  throw new Error(`Soroban returned an invalid ${label}.`);
}

function asNumber(value: unknown, label: string): number {
  const parsed =
    typeof value === "bigint" || typeof value === "number"
      ? Number(value)
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Soroban returned an invalid ${label}.`);
  }
  return parsed;
}

function operationType(
  kind: string,
  kindValues: unknown[],
): MultisigOperationType {
  const operationTypeName =
    kind === "SetThresholdOverride"
      ? enumParts(kindValues[0])[0]
      : kind;
  if (
    operationTypeName === "ContractUpgrade" ||
    operationTypeName === "LargePayment" ||
    operationTypeName === "DisputeResolution"
  ) {
    return operationTypeName;
  }
  throw new Error(`Unsupported multisig operation kind: ${operationTypeName}.`);
}

function contractEnum(name: string): xdr.ScVal {
  return nativeToScVal(
    [nativeToScVal(name, { type: "symbol" })],
    { type: "vec" },
  );
}

function contractKind(name: string, values: xdr.ScVal[]): xdr.ScVal {
  return nativeToScVal(
    [nativeToScVal(name, { type: "symbol" }), ...values],
    { type: "vec" },
  );
}

function getServer(network: Network): {
  server: rpc.Server;
  contractId: string;
  passphrase: string;
} {
  const contractId = configuredContractId(network.id);
  if (!contractId) {
    throw new Error(
      `Set NEXT_PUBLIC_MULTISIG_CONTRACT_ID_${network.id.toUpperCase()} to enable on-chain approvals.`,
    );
  }
  if (!/^C[A-Z2-7]{55}$/.test(contractId)) {
    throw new Error("The configured multisig contract ID is invalid.");
  }
  const rpcUrl = configuredRpcUrl(network.id) ?? getSorobanRpcUrl(network.id);
  let parsedRpcUrl: URL;
  try {
    parsedRpcUrl = new URL(rpcUrl);
  } catch {
    throw new Error("The configured Soroban RPC URL is invalid.");
  }
  const isLoopback =
    parsedRpcUrl.hostname === "localhost" ||
    parsedRpcUrl.hostname === "127.0.0.1";
  if (
    (parsedRpcUrl.protocol !== "https:" &&
      !(isLoopback && parsedRpcUrl.protocol === "http:")) ||
    parsedRpcUrl.username ||
    parsedRpcUrl.password
  ) {
    throw new Error("The configured Soroban RPC URL is not allowed.");
  }
  return {
    server: new rpc.Server(rpcUrl, { allowHttp: isLoopback }),
    contractId,
    passphrase: network.passphrase ?? getNetworkPassphrase(network),
  };
}

async function read(
  server: rpc.Server,
  contractId: string,
  passphrase: string,
  method: string,
  args: xdr.ScVal[] = [],
): Promise<unknown> {
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(new Account(SIMULATION_SOURCE, "0"), {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();
  const result = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(result)) {
    throw new Error(`Could not read multisig ${method}: ${result.error}`);
  }
  if (rpc.Api.isSimulationRestore(result)) {
    throw new Error(`Multisig ${method} requires a state-restored simulation.`);
  }
  if (!result.result?.retval) {
    throw new Error(`Multisig ${method} returned no value.`);
  }
  return scValToNative(result.result.retval);
}

async function invoke(
  network: Network,
  source: string,
  method: string,
  args: xdr.ScVal[],
): Promise<void> {
  const { server, contractId, passphrase } = getServer(network);
  const contract = new Contract(contractId);
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();
  const prepared = await server.prepareTransaction(tx);
  const signedXdr = await signFreighterTransaction(
    prepared.toXDR(),
    passphrase,
    source,
  );
  const sent = await server.sendTransaction(
    TransactionBuilder.fromXDR(signedXdr, passphrase),
  );
  if (sent.status === "ERROR") {
    throw new Error(`Multisig ${method} transaction failed to submit.`);
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const result = await server.getTransaction(sent.hash);
    if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return;
    if (result.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Multisig ${method} transaction failed on-chain.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`Multisig ${method} transaction confirmation timed out.`);
}

function asId(value: unknown, label: string): string {
  if (typeof value === "bigint" && value >= 0n) return value.toString();
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  throw new Error(`Soroban returned an invalid ${label}.`);
}

function operationFromNative(
  value: unknown,
  approvals: unknown,
  threshold: unknown,
): MultisigOperation {
  const id = field(value, "id");
  const [kind, kindValues] = enumParts(field(value, "kind"));
  const rawApprovals = Array.isArray(approvals) ? approvals : [];
  const rawCreatedAt = field(value, "created_at");
  const rawExpiresAt = field(value, "expires_at");
  return {
    id: asId(id, "operation ID"),
    kind,
    kindValues,
    creator: asAddress(field(value, "creator"), "operation creator"),
    status: enumParts(field(value, "status"))[0],
    createdAt:
      rawCreatedAt === null || rawCreatedAt === undefined
        ? null
        : asNumber(rawCreatedAt, "operation creation time"),
    expiresAt:
      rawExpiresAt === null || rawExpiresAt === undefined
        ? null
        : asNumber(rawExpiresAt, "operation expiry time"),
    approvals: rawApprovals.map((signer) => asAddress(signer, "approval signer")),
    threshold: asNumber(threshold, "approval threshold"),
  };
}

function getOperationId(event: {
  topic: xdr.ScVal[];
  value: xdr.ScVal;
}): string | null {
  const topics = event.topic.map((topic) => scValToNative(topic));
  if (topics[0] !== "operation_proposed") return null;
  const eventValue = scValToNative(event.value);
  const operationId = field(eventValue, "operation_id") ?? topics[1];
  return asId(operationId, "operation ID");
}

async function listOperationIds(
  server: rpc.Server,
  contractId: string,
  networkId: string,
): Promise<string[]> {
  const latest = await server.getLatestLedger();
  const ids = new Set<string>();
  const startLedgerEnv =
    networkId === "stellar"
      ? process.env.NEXT_PUBLIC_MULTISIG_START_LEDGER_MAINNET ||
        process.env.NEXT_PUBLIC_MULTISIG_START_LEDGER_STELLAR
      : networkId === "testnet"
        ? process.env.NEXT_PUBLIC_MULTISIG_START_LEDGER_TESTNET
        : process.env.NEXT_PUBLIC_MULTISIG_START_LEDGER_FUTURENET;
  const startLedger = Number(startLedgerEnv || "1");
  if (!Number.isSafeInteger(startLedger) || startLedger < 1) {
    throw new Error("The configured multisig start ledger is invalid.");
  }

  let response = await server.getEvents({
    startLedger,
    endLedger: latest.sequence,
    filters: [{ type: "contract", contractIds: [contractId] }],
    limit: 100,
  });
  for (const event of response.events) {
    const id = getOperationId(event);
    if (id) ids.add(id);
  }
  while (response.cursor) {
    const cursor = response.cursor;
    response = await server.getEvents({
      cursor,
      filters: [{ type: "contract", contractIds: [contractId] }],
      limit: 100,
    });
    for (const event of response.events) {
      const id = getOperationId(event);
      if (id) ids.add(id);
    }
    if (response.cursor === cursor) break;
  }
  return [...ids];
}

export async function loadMultisigState(
  network: Network,
): Promise<MultisigSignerState> {
  const { server, contractId, passphrase } = getServer(network);
  const [rawSigners, rawThreshold, rawOperations, rawPendingChange, rawDelay] =
    await Promise.all([
      read(server, contractId, passphrase, "get_signers"),
      read(server, contractId, passphrase, "get_effective_threshold", [
        contractEnum("DisputeResolution"),
      ]),
      listOperationIds(server, contractId, network.id),
      read(server, contractId, passphrase, "get_signer_change_proposal"),
      read(server, contractId, passphrase, "get_signer_change_delay"),
    ]);

  const signers = Array.isArray(rawSigners)
    ? rawSigners.map((signer) => asAddress(signer, "signer"))
    : [];
  const operations = await Promise.all(
    rawOperations.map(async (id) => {
      const operationId = nativeToScVal(BigInt(id), { type: "u128" });
      const value = await read(
        server,
        contractId,
        passphrase,
        "get_operation",
        [operationId],
      );
      const [kind, kindValues] = enumParts(field(value, "kind"));
      const [approvals, threshold] = await Promise.all([
        read(server, contractId, passphrase, "get_approvals", [operationId]),
        read(server, contractId, passphrase, "get_effective_threshold", [
          contractEnum(operationType(kind, kindValues)),
        ]),
      ]);
      const currentApprovals = Array.isArray(approvals)
        ? approvals
            .map((approval) => asAddress(approval, "approval signer"))
            .filter((approval) => signers.includes(approval))
        : [];
      return operationFromNative(value, currentApprovals, threshold);
    }),
  );

  const pending = Array.isArray(rawPendingChange)
    ? rawPendingChange[0] ?? null
    : rawPendingChange;
  const pendingSigners =
    pending === null ? null : field(pending, "new_signers");
  if (pendingSigners !== null && !Array.isArray(pendingSigners)) {
    throw new Error("Soroban returned an invalid proposed signer set.");
  }
  const pendingSignerChange =
    pending === null || pending === undefined
      ? null
      : {
          signers: (pendingSigners ?? []).map((signer) =>
            asAddress(signer, "proposed signer"),
          ),
          threshold: asNumber(
            field(pending, "new_threshold"),
            "proposed signer threshold",
          ),
          proposedAt:
            field(pending, "proposed_at") === null
              ? null
              : asNumber(field(pending, "proposed_at"), "proposal timestamp"),
          activationTimestamp:
            field(pending, "activation_timestamp") === null
              ? null
              : asNumber(
                  field(pending, "activation_timestamp"),
                  "activation timestamp",
                ),
        };

  return {
    contractId,
    signers,
    threshold: asNumber(rawThreshold, "signer threshold"),
    pendingSignerChange,
    signerChangeDelay:
      rawDelay === null || rawDelay === undefined
        ? null
        : asNumber(rawDelay, "signer-change delay"),
    operations: operations.filter((operation) => operation.status === "Pending"),
  };
}

export function isMultisigApprovalRequired(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /MultisigApprovalRequired|MultisigRequired|ContractError\(28\)|#28\b/i.test(
    message,
  );
}

export async function proposeDisputeResolution(
  network: Network,
  proposer: string,
  payrollContract: string,
  agreementId: string,
  payEmployee: bigint,
  refundEmployer: bigint,
): Promise<void> {
  const kind = contractKind("DisputeResolution", [
    new Address(payrollContract).toScVal(),
    nativeToScVal(BigInt(agreementId), { type: "u128" }),
    nativeToScVal(payEmployee, { type: "i128" }),
    nativeToScVal(refundEmployer, { type: "i128" }),
  ]);
  await invoke(network, proposer, "propose_operation", [
    new Address(proposer).toScVal(),
    kind,
  ]);
}

export async function approveMultisigOperation(
  network: Network,
  signer: string,
  operationId: string,
): Promise<void> {
  await invoke(network, signer, "approve_operation", [
    new Address(signer).toScVal(),
    nativeToScVal(BigInt(operationId), { type: "u128" }),
  ]);
}

export async function cancelMultisigOperation(
  network: Network,
  signer: string,
  operationId: string,
): Promise<void> {
  await invoke(network, signer, "cancel_operation", [
    new Address(signer).toScVal(),
    nativeToScVal(BigInt(operationId), { type: "u128" }),
  ]);
}
