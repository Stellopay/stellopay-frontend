/**
 * Minimal stello_pay_contract bindings for the dispute resolution flow.
 * Minimal Soroban bindings for the StelloPay payroll contract.
 *
 * Contract methods referenced from Stellopay/stellopay-core:
 * - raise_dispute(caller, agreement_id)
 * - resolve_dispute(caller, agreement_id, pay_employee, refund_employer)
 * - get_dispute_status(agreement_id)
 * - get_arbiter()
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

import {
  createSorobanClient,
  getStelloPayContractId,
  parseSorobanContractError,
  SorobanContractError,
  type SorobanClient,
  type SorobanNetworkId,
} from "./client";
import {
  getRemainingEscrowBalance,
  validateDisputeSplit,
} from "./dispute-split";

export type AgreementStatus =
  | "Created"
  | "Active"
  | "Paused"
  | "Completed"
  | "Cancelled"
  | "Disputed";

export type DisputeStatus = "None" | "Raised" | "Resolved";

export interface Agreement {
  id: string;
  title?: string;
  employer: string;
  contributor: string;
  token: string;
  tokenDecimals?: number;
  total_amount: bigint;
  paid_amount: bigint;
  status: AgreementStatus;
  dispute_status: DisputeStatus;
  /** Unix timestamp in seconds when dispute was raised, or null. */
  dispute_raised_at: number | null;
  dispute_resolved_at?: number | null;
  dispute_raised_by?: string | null;
export interface SorobanCallContext {
  network: Pick<Network, "id" | "passphrase">;
  sourceAddress: string;
  signTransaction: (transactionXdr: string, networkPassphrase: string) => Promise<string>;
}

export interface DisputeRaisedEvent {
  agreement_id: string;
  caller: string;
  timestamp: number;
export interface EmployeeInfo {
  address: string;
  salaryPerPeriod: bigint;
  addedAt: number;
}

export interface DisputeResolvedEvent {
  agreement_id: string;
  arbiter: string;
  pay_employee: bigint;
  refund_employer: bigint;
  timestamp: number;
export interface CreatePayrollAgreementInput {
  token: string;
  gracePeriodSeconds: number;
}

export interface RaiseDisputeParams {
  caller: string;
export interface AddEmployeeInput {
  agreementId: string;
  networkId?: SorobanNetworkId;
  contractId?: string;
  client?: SorobanClient;
  employee: string;
  salaryPerPeriod: bigint;
}

export interface ResolveDisputeParams {
  caller: string;
  agreementId: string;
  payEmployee: bigint;
  refundEmployer: bigint;
  remainingBalance?: bigint;
  networkId?: SorobanNetworkId;
  contractId?: string;
  client?: SorobanClient;
}
export class SorobanContractError extends Error {
  readonly code: "config" | "simulation" | "signing" | "submission" | "decode";

export interface GetDisputeStatusParams {
  agreementId: string;
  networkId?: SorobanNetworkId;
  contractId?: string;
  client?: SorobanClient;
}

export interface GetArbiterParams {
  networkId?: SorobanNetworkId;
  contractId?: string;
  client?: SorobanClient;
}

/**
 * Returns true if `callerAddress` is an employer or contributor on `agreement`
 * and the agreement is in Active or Paused status with no active dispute.
 */
export function canRaiseDispute(
  agreement: Pick<
    Agreement,
    "employer" | "contributor" | "status" | "dispute_status"
  >,
  callerAddress: string | null | undefined,
): boolean {
  if (!callerAddress) return false;
  const normalizedCaller = callerAddress.trim();
  const isParty =
    normalizedCaller === agreement.employer.trim() ||
    normalizedCaller === agreement.contributor.trim();
  const isEligibleStatus =
    agreement.status === "Active" || agreement.status === "Paused";
  return isParty && isEligibleStatus && agreement.dispute_status === "None";
}

/**
 * Returns true when the connected address matches the configured arbiter.
 */
export function isArbiterAddress(
  callerAddress: string | null | undefined,
  arbiterAddress: string | null | undefined,
): boolean {
  if (!callerAddress || !arbiterAddress) return false;
  return callerAddress.trim() === arbiterAddress.trim();
}

/**
 * Filters agreements to those with dispute_status === "Raised" that involve
 * the connected address (employer/contributor) or where the address is the arbiter.
 */
export function filterRaisedDisputesForAddress(
  agreements: readonly Agreement[],
  address: string | null | undefined,
  arbiterAddress: string | null | undefined,
): Agreement[] {
  if (!address) return [];
  const normalized = address.trim();
  const callerIsArbiter = isArbiterAddress(normalized, arbiterAddress);

  return agreements.filter((agreement) => {
    if (agreement.dispute_status !== "Raised") return false;
    if (callerIsArbiter) return true;
    return (
      agreement.employer.trim() === normalized ||
      agreement.contributor.trim() === normalized
    );
  });
}

/**
 * Invokes `raise_dispute(caller, agreement_id)` on stello_pay_contract.
 */
export async function raiseDispute(
  params: RaiseDisputeParams,
): Promise<{ txHash?: string }> {
  const networkId = params.networkId ?? "testnet";
  const contractId = params.contractId ?? getStelloPayContractId(networkId);
  const client = params.client ?? createSorobanClient();

  try {
    const request = {
      contractId,
      method: "raise_dispute",
      args: [params.caller, params.agreementId] as const,
      caller: params.caller,
      networkId,
    };
    await client.simulate(request);
    const response = await client.invoke(request);
    return { txHash: response.txHash };
  } catch (error) {
    throw parseSorobanContractError(error);
  constructor(message: string, code: SorobanContractError["code"]) {
    super(message);
    this.name = "SorobanContractError";
    this.code = code;
  }
}

/**
 * Validates the payout split with bigint math, simulates, and invokes
 * `resolve_dispute(caller, agreement_id, pay_employee, refund_employer)`.
 */
export async function resolveDispute(
  params: ResolveDisputeParams,
): Promise<{ txHash?: string }> {
  if (params.remainingBalance !== undefined) {
    const validation = validateDisputeSplit({
      payEmployee: params.payEmployee,
      refundEmployer: params.refundEmployer,
      remainingBalance: params.remainingBalance,
    });
    if (!validation.valid) {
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
        "InvalidPayout",
        validation.error ?? "InvalidPayout: split does not match remaining escrow balance.",
        `${method} failed on-chain.`,
        "submission",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  const networkId = params.networkId ?? "testnet";
  const contractId = params.contractId ?? getStelloPayContractId(networkId);
  const client = params.client ?? createSorobanClient();

  try {
    const request = {
      contractId,
      method: "resolve_dispute",
      args: [
        params.caller,
        params.agreementId,
        params.payEmployee,
        params.refundEmployer,
      ] as const,
      caller: params.caller,
      networkId,
    };
    await client.simulate(request);
    const response = await client.invoke(request);
    return { txHash: response.txHash };
  } catch (error) {
    throw parseSorobanContractError(error);
  }
  throw new SorobanContractError(
    `${method} was submitted but not confirmed in time. Transaction hash: ${sendResponse.hash}`,
    "submission",
  );
}

/**
 * Reads `get_dispute_status(agreement_id)` from stello_pay_contract.
 */
export async function getDisputeStatus(
  params: GetDisputeStatusParams,
): Promise<DisputeStatus> {
  const networkId = params.networkId ?? "testnet";
  const contractId = params.contractId ?? getStelloPayContractId(networkId);
  const client = params.client ?? createSorobanClient();

  try {
    const response = await client.simulate<DisputeStatus>({
      contractId,
      method: "get_dispute_status",
      args: [params.agreementId],
      networkId,
    });
    return response.result ?? "None";
  } catch (error) {
    throw parseSorobanContractError(error);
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

/**
 * Reads `get_arbiter()` from stello_pay_contract.
 */
export async function getArbiter(
  params: GetArbiterParams = {},
): Promise<string | null> {
  const networkId = params.networkId ?? "testnet";
  const contractId = params.contractId ?? getStelloPayContractId(networkId);
  const client = params.client ?? createSorobanClient();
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

  try {
    const response = await client.simulate<string | null>({
      contractId,
      method: "get_arbiter",
      args: [],
      networkId,
    });
    return response.result ?? null;
  } catch (error) {
    throw parseSorobanContractError(error);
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

export { getRemainingEscrowBalance };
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
