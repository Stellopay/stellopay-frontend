/**
 * Minimal Soroban bindings for the StelloPay payroll contract.
 *
 * Only the methods needed by the payroll agreements console are wrapped:
 * `create_payroll_agreement`, `add_employee_to_agreement`,
 * `activate_agreement`, and `get_agreement_employees`.
 *
 * Writes are simulated, assembled with Soroban resource data/auth, signed by
 * the connected wallet (one signed invocation per call), submitted, and
 * polled until a final ledger result is available.
 */
import {
  Address,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import { Api, Server as SorobanServer, assembleTransaction } from "@stellar/stellar-sdk/rpc";
import type { Network } from "@/types/wallet";
import { isValidStellarAddress } from "@/utils/stellarAddress";
import { getNetworkPassphrase, getSorobanRpcUrl } from "./network";

export interface SorobanCallContext {
  network: Pick<Network, "id" | "passphrase">;
  sourceAddress: string;
  signTransaction: (transactionXdr: string, networkPassphrase: string) => Promise<string>;
}

export interface EmployeeInfo {
  address: string;
  salaryPerPeriod: bigint;
  addedAt: number;
}

export interface CreatePayrollAgreementInput {
  token: string;
  gracePeriodSeconds: number;
}

export interface AddEmployeeInput {
  agreementId: string;
  employee: string;
  salaryPerPeriod: bigint;
}

export class SorobanContractError extends Error {
  readonly code: "config" | "simulation" | "signing" | "submission" | "decode";

  constructor(message: string, code: SorobanContractError["code"]) {
    super(message);
    this.name = "SorobanContractError";
    this.code = code;
  }
}

const POLL_ATTEMPTS = 20;
const POLL_INTERVAL_MS = 1_000;

/** Reads the configured contract id live so tests can stub the env var. */
export function getStelloPayContractId(): string {
  const id = process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID?.trim();
  if (!id) {
    throw new SorobanContractError(
      "NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID is not configured.",
      "config",
    );
  }
  return id;
}

function getRpcServer(network: Pick<Network, "id">): SorobanServer {
  const url = getSorobanRpcUrl(network.id);
  return new SorobanServer(url, { allowHttp: url.startsWith("http://") });
}

/** Encodes an agreement id as u64 when numeric, otherwise as a string. */
export function encodeAgreementId(agreementId: string): xdr.ScVal {
  const trimmed = agreementId.trim();
  if (/^\d+$/.test(trimmed)) {
    return nativeToScVal(BigInt(trimmed), { type: "u64" });
  }
  return nativeToScVal(trimmed, { type: "string" });
}

/** Decodes an agreement id returned by the contract into a route-safe string. */
export function decodeAgreementId(value: unknown): string {
  const native = scValToNative(value as xdr.ScVal);
  if (typeof native === "bigint" || typeof native === "number") {
    return native.toString();
  }
  if (typeof native === "string" && native.trim().length > 0) {
    return native.trim();
  }
  throw new SorobanContractError(
    "Contract did not return a valid payroll agreement id.",
    "decode",
  );
}

function toBigInt(value: unknown, field: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new SorobanContractError(
    `Invalid ${field} in EmployeeInfo returned by contract.`,
    "decode",
  );
}

function toNumber(value: unknown, field: string): number {
  const big = toBigInt(value, field);
  const num = Number(big);
  if (!Number.isSafeInteger(num)) {
    throw new SorobanContractError(
      `Invalid ${field} in EmployeeInfo returned by contract.`,
      "decode",
    );
  }
  return num;
}

/** Normalizes the native representation of an EmployeeInfo struct. */
export function parseEmployeeInfoNative(value: unknown): EmployeeInfo {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SorobanContractError(
      "EmployeeInfo must be a contract struct (map).",
      "decode",
    );
  }
  const record = value as Record<string, unknown>;
  const address = record.address;
  const salary = record.salary_per_period ?? record.salaryPerPeriod;
  const addedAt = record.added_at ?? record.addedAt;

  if (typeof address !== "string" || !isValidStellarAddress(address)) {
    throw new SorobanContractError(
      "Invalid address in EmployeeInfo returned by contract.",
      "decode",
    );
  }

  return {
    address: address.trim().toUpperCase(),
    salaryPerPeriod: toBigInt(salary, "salary_per_period"),
    addedAt: toNumber(addedAt, "added_at"),
  };
}

/** Decodes one ScVal-encoded EmployeeInfo struct. */
export function decodeEmployeeInfo(value: xdr.ScVal): EmployeeInfo {
  let native: unknown;
  try {
    native = scValToNative(value);
  } catch {
    throw new SorobanContractError(
      "Unable to decode EmployeeInfo from contract ScVal.",
      "decode",
    );
  }
  return parseEmployeeInfoNative(native);
}

/** Decodes the Vec<EmployeeInfo> returned by `get_agreement_employees`. */
export function decodeAgreementEmployees(value: xdr.ScVal): EmployeeInfo[] {
  let native: unknown;
  try {
    native = scValToNative(value);
  } catch {
    throw new SorobanContractError(
      "Unable to decode employee roster from contract ScVal.",
      "decode",
    );
  }
  return parseAgreementEmployeesNative(native);
}

export function parseAgreementEmployeesNative(native: unknown): EmployeeInfo[] {
  if (!Array.isArray(native)) {
    throw new SorobanContractError(
      "Employee roster must be a contract vector.",
      "decode",
    );
  }
  return native.map((entry) => parseEmployeeInfoNative(entry));
}

async function simulateInvocation(
  context: SorobanCallContext,
  method: string,
  args: xdr.ScVal[],
) {
  const passphrase = getNetworkPassphrase(context.network);
  const rpc = getRpcServer(context.network);
  const account = await rpc.getAccount(context.sourceAddress);
  const contract = new Contract(getStelloPayContractId());
  const transaction = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();

  const simulation = await rpc.simulateTransaction(transaction);
  if (Api.isSimulationError(simulation)) {
    throw new SorobanContractError(
      simulation.error || `${method} simulation failed.`,
      "simulation",
    );
  }
  if (!Api.isSimulationSuccess(simulation) || !simulation.result) {
    throw new SorobanContractError(
      `${method} simulation returned no result.`,
      "simulation",
    );
  }
  return { rpc, passphrase, transaction, simulation };
}

async function submitInvocation(
  context: SorobanCallContext,
  method: string,
  args: xdr.ScVal[],
): Promise<{ returnValue?: xdr.ScVal; simulatedReturnValue?: xdr.ScVal }> {
  const { rpc, passphrase, transaction, simulation } =
    await simulateInvocation(context, method, args);
  const simulatedReturnValue = simulation.result?.retval;

  const prepared = assembleTransaction(transaction, simulation).build();
  let signedXdr: string;
  try {
    signedXdr = await context.signTransaction(prepared.toXDR(), passphrase);
  } catch (error) {
    throw new SorobanContractError(
      error instanceof Error ? error.message : "Wallet signing failed.",
      "signing",
    );
  }

  const signedTransaction = TransactionBuilder.fromXDR(
    signedXdr,
    passphrase,
  ) as Transaction;
  const sendResponse = await rpc.sendTransaction(signedTransaction);
  if (sendResponse.status === "ERROR") {
    throw new SorobanContractError(
      `${method} was rejected by the network.`,
      "submission",
    );
  }

  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
    const result = await rpc.getTransaction(sendResponse.hash);
    if (result.status === Api.GetTransactionStatus.SUCCESS) {
      return {
        returnValue: (result as { returnValue?: xdr.ScVal }).returnValue,
        simulatedReturnValue,
      };
    }
    if (result.status === Api.GetTransactionStatus.FAILED) {
      throw new SorobanContractError(
        `${method} failed on-chain.`,
        "submission",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  throw new SorobanContractError(
    `${method} was submitted but not confirmed in time. Transaction hash: ${sendResponse.hash}`,
    "submission",
  );
}

async function readInvocation(
  context: SorobanCallContext,
  method: string,
  args: xdr.ScVal[],
): Promise<xdr.ScVal> {
  const { simulation } = await simulateInvocation(context, method, args);
  const retval = simulation.result?.retval;
  if (!retval) {
    throw new SorobanContractError(
      `${method} returned no value.`,
      "simulation",
    );
  }
  return retval;
}

export async function createPayrollAgreement(
  context: SorobanCallContext,
  input: CreatePayrollAgreementInput,
): Promise<string> {
  if (!isValidStellarAddress(context.sourceAddress)) {
    throw new SorobanContractError("Invalid employer address.", "config");
  }
  if (!/^C[A-Z2-7]{55}$/.test(input.token.trim().toUpperCase())) {
    throw new SorobanContractError(
      "Token must be a valid Stellar contract address (C...).",
      "config",
    );
  }
  if (
    !Number.isSafeInteger(input.gracePeriodSeconds) ||
    input.gracePeriodSeconds < 0
  ) {
    throw new SorobanContractError(
      "Grace period must be a non-negative whole number of seconds.",
      "config",
    );
  }

  const { returnValue, simulatedReturnValue } = await submitInvocation(
    context,
    "create_payroll_agreement",
    [
      new Address(context.sourceAddress).toScVal(),
      new Address(input.token.trim().toUpperCase()).toScVal(),
      nativeToScVal(BigInt(input.gracePeriodSeconds), { type: "u64" }),
    ],
  );

  return decodeAgreementId(returnValue ?? simulatedReturnValue);
}

export async function addEmployeeToAgreement(
  context: SorobanCallContext,
  input: AddEmployeeInput,
): Promise<void> {
  if (!isValidStellarAddress(input.employee)) {
    throw new SorobanContractError("Invalid employee address.", "config");
  }
  if (input.salaryPerPeriod <= BigInt(0)) {
    throw new SorobanContractError(
      "Salary per period must be greater than zero.",
      "config",
    );
  }

  await submitInvocation(context, "add_employee_to_agreement", [
    encodeAgreementId(input.agreementId),
    new Address(input.employee.trim().toUpperCase()).toScVal(),
    nativeToScVal(input.salaryPerPeriod, { type: "i128" }),
  ]);
}

export async function activateAgreement(
  context: SorobanCallContext,
  agreementId: string,
): Promise<void> {
  await submitInvocation(context, "activate_agreement", [
    encodeAgreementId(agreementId),
  ]);
}

export async function getAgreementEmployees(
  context: SorobanCallContext,
  agreementId: string,
): Promise<EmployeeInfo[]> {
  const retval = await readInvocation(context, "get_agreement_employees", [
    encodeAgreementId(agreementId),
  ]);
  return decodeAgreementEmployees(retval);
}
