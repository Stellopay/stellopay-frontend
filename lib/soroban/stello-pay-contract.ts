/**
 * Minimal stello_pay_contract bindings for the dispute resolution flow.
 *
 * Contract methods referenced from Stellopay/stellopay-core:
 * - raise_dispute(caller, agreement_id)
 * - resolve_dispute(caller, agreement_id, pay_employee, refund_employer)
 * - get_dispute_status(agreement_id)
 * - get_arbiter()
 */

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
}

export interface DisputeRaisedEvent {
  agreement_id: string;
  caller: string;
  timestamp: number;
}

export interface DisputeResolvedEvent {
  agreement_id: string;
  arbiter: string;
  pay_employee: bigint;
  refund_employer: bigint;
  timestamp: number;
}

export interface RaiseDisputeParams {
  caller: string;
  agreementId: string;
  networkId?: SorobanNetworkId;
  contractId?: string;
  client?: SorobanClient;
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
      throw new SorobanContractError(
        "InvalidPayout",
        validation.error ?? "InvalidPayout: split does not match remaining escrow balance.",
      );
    }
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
  }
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
}

export { getRemainingEscrowBalance };
