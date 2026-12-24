import {
  Address,
  nativeToScVal,
} from "@stellar/stellar-sdk";
import type { Network } from "@/types/wallet";
import {
  calculateClaimPeriods,
  type ClaimPeriodSummary,
} from "@/lib/soroban/claim-math";
import {
  createSorobanServer,
  decodeScVal,
  getSorobanConfig,
  scAddress,
  scU32,
  scU32Vector,
  scU128,
  simulateContractCall,
  simulateSignAndSend,
  type SorobanConfig,
} from "@/lib/soroban/client";

export interface ClaimAgreement extends ClaimPeriodSummary {
  id: string;
  mode: "Payroll" | "Escrow";
  status: string;
  tokenAddress: string;
  tokenDecimals: number;
  periodSeconds: number;
  totalPeriods: number | null;
  claimedPeriods: number;
  activatedAt: number | null;
  blockedReason: string | null;
}

export interface ClaimHistoryEntry {
  id: string;
  agreementId: string;
  amount: bigint;
  timestamp: string;
  ledger: number;
  transactionHash: string;
}

export interface ClaimsData {
  agreements: ClaimAgreement[];
  history: ClaimHistoryEntry[];
  historyStartLedger: number;
  oldestAvailableLedger: number;
}

interface AddedEmployee {
  agreementId: string;
  salaryPerPeriod: bigint;
}

const PAYROLL_ERROR_MESSAGES: Record<number, string> = {
  1: "A dispute has already been raised for this agreement.",
  2: "The agreement is no longer within its claim grace period.",
  3: "This wallet is not a party to the agreement.",
  4: "This wallet is not the agreement's arbiter.",
  5: "The requested payout is invalid.",
  6: "This agreement has an active dispute. Claims are disabled until it is resolved.",
  7: "The agreement could not be found.",
  8: "There is no dispute to resolve.",
  9: "This wallet is not an employee or contributor on the agreement.",
  10: "This agreement has not been activated yet.",
  11: "This wallet is not authorized to claim from this agreement.",
  12: "The employee index is no longer valid. Refresh the agreement and try again.",
  13: "The agreement contains invalid claim data.",
  14: "The token transfer failed. The claim was not completed.",
  15: "The agreement does not have enough escrow balance to cover this claim.",
  16: "No payment periods are available to claim yet.",
  17: "This agreement has not been activated yet.",
  18: "This agreement does not support this type of claim.",
  19: "This agreement is paused. Claims are disabled until it is resumed.",
  20: "All payment periods for this agreement have already been claimed.",
  21: "This agreement has no valid payment amount per period.",
  22: "This agreement has no valid period duration.",
  23: "This agreement has no payable periods configured.",
  24: "Payroll claims are temporarily paused by the contract administrator.",
  25: "This wallet is not an emergency guardian.",
  26: "The required contract timelock is still active.",
  27: "The requested timelock configuration is invalid.",
  28: "This payout requires multisig approval before it can be claimed.",
  29: "A required currency conversion rate is not configured.",
  30: "The currency conversion amount exceeded the supported range.",
  31: "The configured currency conversion rate is invalid or expired.",
  32: "The requested grace-period extension is invalid.",
  33: "The requested grace-period extension exceeds the allowed limit.",
  34: "This claim was rate limited. Wait a moment and try again.",
  35: "This claim includes more items than the contract allows.",
  36: "The milestone amount is invalid.",
  37: "The milestone agreement is not in a state that allows this action.",
  38: "The requested milestone could not be found.",
  39: "This milestone has already been approved.",
  40: "This milestone has not been approved for payment yet.",
  41: "This milestone has already been claimed.",
  42: "This employee is already part of the agreement.",
  43: "A duplicate claim was blocked while another claim is being processed.",
  44: "The requested arbiter assignment is invalid.",
  45: "This milestone has already been rejected.",
  46: "An approved milestone cannot be rejected.",
  47: "A claimed milestone cannot be rejected.",
  48: "This milestone has already expired.",
  49: "A non-empty reason is required to reject a milestone.",
  50: "This milestone agreement has no milestones to claim.",
};

const PAYROLL_ERROR_NAMES = new Map(
  [
    "DisputeAlreadyRaised",
    "NotInGracePeriod",
    "NotParty",
    "NotArbiter",
    "InvalidPayout",
    "ActiveDispute",
    "AgreementNotFound",
    "NoDispute",
    "NoEmployee",
    "NotActivated",
    "Unauthorized",
    "InvalidEmployeeIndex",
    "InvalidData",
    "TransferFailed",
    "InsufficientEscrowBalance",
    "NoPeriodsToClaim",
    "AgreementNotActivated",
    "InvalidAgreementMode",
    "AgreementPaused",
    "AllPeriodsClaimed",
    "ZeroAmountPerPeriod",
    "ZeroPeriodDuration",
    "ZeroNumPeriods",
    "EmergencyPaused",
    "NotGuardian",
    "TimelockActive",
    "InvalidTimelock",
    "MultisigApprovalRequired",
    "ExchangeRateNotFound",
    "ExchangeRateOverflow",
    "ExchangeRateInvalid",
    "GraceExtensionInvalid",
    "GraceExtensionCapExceeded",
    "RateLimited",
    "BatchTooLarge",
    "MilestoneAmountInvalid",
    "MilestoneAgreementInvalidStatus",
    "MilestoneNotFound",
    "MilestoneAlreadyApproved",
    "MilestoneNotApproved",
    "MilestoneAlreadyClaimed",
    "EmployeeAlreadyExists",
    "ReentrancyDetected",
    "InvalidArbiter",
    "MilestoneAlreadyRejected",
    "MilestoneApprovedCannotReject",
    "MilestoneClaimedCannotReject",
    "MilestoneAlreadyExpired",
    "MilestoneRejectionReasonEmpty",
    "EmptyMilestoneList",
  ].map((name, index) => [name, index + 1]),
);

function getField(value: unknown, key: string): unknown {
  if (value instanceof Map) return value.get(key);
  if (typeof value === "object" && value !== null) {
    return (value as Record<string, unknown>)[key];
  }
  return undefined;
}

function unwrapOption(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    if (value.length === 1) return value[0];
  }
  return value;
}

function asString(value: unknown, label: string): string {
  if (typeof value === "string") return value;
  if (value instanceof Address) return value.toString();
  throw new Error(`Soroban returned an invalid ${label}.`);
}

function asEnum(value: unknown, label: string): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0) {
    return asEnum(value[0], label);
  }
  if (value instanceof Map && value.size > 0) {
    return asEnum(value.keys().next().value, label);
  }
  if (typeof value === "object" && value !== null) {
    const firstKey = Object.keys(value)[0];
    if (firstKey) return firstKey;
  }
  throw new Error(`Soroban returned an invalid ${label}.`);
}

function asBigInt(value: unknown, label: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    return BigInt(value);
  }
  throw new Error(`Soroban returned an invalid ${label}.`);
}

function asNumber(value: unknown, label: string): number {
  const parsed = Number(asBigInt(value, label));
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Soroban returned an out-of-range ${label}.`);
  }
  return parsed;
}

function asOptionalNumber(value: unknown, label: string): number | null {
  const unwrapped = unwrapOption(value);
  return unwrapped === null ? null : asNumber(unwrapped, label);
}

function eventValue(event: {
  topic: Parameters<typeof decodeScVal>[0][];
  value: Parameters<typeof decodeScVal>[0];
}): { name: string; data: unknown } {
  return {
    name: asString(decodeScVal(event.topic[0]), "event name"),
    data: decodeScVal(event.value),
  };
}

async function loadContractEvents(
  config: SorobanConfig,
): Promise<{
  events: Awaited<ReturnType<ReturnType<typeof createSorobanServer>["getEvents"]>>["events"];
  startLedger: number;
  oldestAvailableLedger: number;
}> {
  const server = createSorobanServer(config);
  const latestLedger = await server.getLatestLedger();
  const startLedger = config.startLedger;
  const eventTopics = [
    nativeToScVal("employee_added_event", { type: "symbol" }).toXDR("base64"),
    nativeToScVal("payroll_claimed_event", { type: "symbol" }).toXDR("base64"),
  ];
  const filters = [
    {
      type: "contract" as const,
      contractIds: [config.contractId],
      topics: eventTopics.map((topic) => [topic]),
    },
  ];

  const events: Awaited<
    ReturnType<ReturnType<typeof createSorobanServer>["getEvents"]>
  >["events"] = [];
  let response: Awaited<ReturnType<typeof server.getEvents>>;
  try {
    response = await server.getEvents({
      startLedger,
      endLedger: latestLedger.sequence,
      filters,
      limit: 100,
    });
  } catch (error) {
    const detail = error instanceof Error ? ` ${error.message}` : "";
    throw new Error(
      `Could not read claim events from ledger ${startLedger}. Configure an archival Soroban RPC endpoint if older history is required.${detail}`,
    );
  }
  events.push(...response.events);

  while (response.events.length === 100) {
    const cursor = response.cursor;
    response = await server.getEvents({ cursor, filters, limit: 100 });
    if (response.cursor === cursor && response.events.length === 0) break;
    events.push(...response.events);
  }

  return {
    events,
    startLedger,
    oldestAvailableLedger: response.oldestLedger,
  };
}

function parseAddedEmployee(event: {
  topic: Parameters<typeof decodeScVal>[0][];
  value: Parameters<typeof decodeScVal>[0];
}, address: string): AddedEmployee | null {
  const decoded = eventValue(event);
  if (decoded.name !== "employee_added_event") return null;
  const employee = getField(decoded.data, "employee");
  if (employee === undefined || asString(employee, "employee address") !== address) {
    return null;
  }
  const agreementId = getField(decoded.data, "agreement_id");
  const salary = getField(decoded.data, "salary_per_period");
  if (agreementId === undefined || salary === undefined) return null;
  return {
    agreementId: asBigInt(agreementId, "agreement ID").toString(),
    salaryPerPeriod: asBigInt(salary, "salary per period"),
  };
}

function parseClaimHistory(
  event: {
    id: string;
    ledger: number;
    ledgerClosedAt: string;
    txHash: string;
    topic: Parameters<typeof decodeScVal>[0][];
    value: Parameters<typeof decodeScVal>[0];
  },
  address: string,
): ClaimHistoryEntry | null {
  const decoded = eventValue(event);
  if (decoded.name !== "payroll_claimed_event") return null;
  const employee = getField(decoded.data, "employee");
  if (employee === undefined || asString(employee, "employee address") !== address) {
    return null;
  }
  const agreementId = getField(decoded.data, "agreement_id");
  const amount = getField(decoded.data, "amount");
  if (agreementId === undefined || amount === undefined) return null;

  return {
    id: event.id,
    agreementId: asBigInt(agreementId, "agreement ID").toString(),
    amount: asBigInt(amount, "claim amount"),
    timestamp: event.ledgerClosedAt,
    ledger: event.ledger,
    transactionHash: event.txHash,
  };
}

function blockedReason(
  status: string,
  disputeStatus: string,
  activatedAt: number | null,
  gracePeriodActive: boolean,
): string | null {
  if (status === "Disputed" || disputeStatus === "Raised") {
    return PAYROLL_ERROR_MESSAGES[6];
  }
  if (status === "Paused") return PAYROLL_ERROR_MESSAGES[19];
  if (status === "Created" || activatedAt === null) {
    return PAYROLL_ERROR_MESSAGES[10];
  }
  if (status === "Cancelled" && !gracePeriodActive) {
    return PAYROLL_ERROR_MESSAGES[2];
  }
  if (status === "Completed") {
    return "This agreement is complete and no longer accepts claims.";
  }
  return null;
}

export async function loadClaims(
  address: string,
  network: Network,
): Promise<ClaimsData> {
  const config = getSorobanConfig(network);
  const server = createSorobanServer(config);
  const { events, oldestAvailableLedger } = await loadContractEvents(config);
  const now = Math.floor(Date.now() / 1_000);

  const employeeAgreements = new Map<string, AddedEmployee>();
  const history: ClaimHistoryEntry[] = [];
  for (const event of events) {
    const added = parseAddedEmployee(event, address);
    if (added) employeeAgreements.set(added.agreementId, added);
    const claim = parseClaimHistory(event, address);
    if (claim) history.push(claim);
  }

  const agreements: ClaimAgreement[] = [];
  for (const [agreementId, addedEmployee] of employeeAgreements) {
    const [agreementResult, employeesResult] = await Promise.all([
      simulateContractCall(
        server,
        address,
        config.networkPassphrase,
        config.contractId,
        "get_agreement",
        [scU128(agreementId)],
      ),
      simulateContractCall(
        server,
        address,
        config.networkPassphrase,
        config.contractId,
        "get_agreement_employees",
        [scU128(agreementId)],
      ),
    ]);
    const agreement = unwrapOption(agreementResult);
    if (agreement === null) continue;

    const employees = Array.isArray(employeesResult)
      ? employeesResult.map((employee) => asString(employee, "employee address"))
      : [];
    if (!employees.includes(address)) continue;
    const employeeIndex = employees.indexOf(address);

    const mode = asEnum(getField(agreement, "mode"), "agreement mode");
    if (mode !== "Payroll" && mode !== "Escrow") continue;
    const status = asEnum(getField(agreement, "status"), "agreement status");
    const disputeStatus = asEnum(
      getField(agreement, "dispute_status"),
      "dispute status",
    );
    const activatedAt = asOptionalNumber(
      getField(agreement, "activated_at"),
      "activation timestamp",
    );
    const periodSeconds = asOptionalNumber(
      getField(agreement, "period_seconds"),
      "period duration",
    );
    const totalPeriods = asOptionalNumber(
      getField(agreement, "num_periods"),
      "total period count",
    );
    const tokenAddress = asString(getField(agreement, "token"), "token address");
    if (!periodSeconds || periodSeconds <= 0) {
      throw new Error(`Agreement ${agreementId} has no valid period duration.`);
    }

    const amountPerPeriod =
      mode === "Payroll"
        ? addedEmployee.salaryPerPeriod
        : asBigInt(
            unwrapOption(getField(agreement, "amount_per_period")),
            "amount per period",
          );
    const claimedResult = await simulateContractCall(
      server,
      address,
      config.networkPassphrase,
      config.contractId,
      mode === "Payroll"
        ? "get_employee_claimed_periods"
        : "get_claimed_periods",
      mode === "Payroll"
        ? [scU128(agreementId), scU32(employeeIndex)]
        : [scU128(agreementId)],
    );
    const claimedPeriods = asNumber(claimedResult, "claimed period count");
    const tokenDecimalsValue = await simulateContractCall(
      server,
      address,
      config.networkPassphrase,
      tokenAddress,
      "decimals",
      [],
    );
    const tokenDecimals = asNumber(tokenDecimalsValue, "token decimals");
    if (tokenDecimals > 18) {
      throw new Error(`Token for agreement ${agreementId} has unsupported decimals.`);
    }

    const gracePeriodActive =
      status === "Cancelled"
        ? Boolean(
            await simulateContractCall(
              server,
              address,
              config.networkPassphrase,
              config.contractId,
              "is_grace_period_active",
              [scU128(agreementId)],
            ),
          )
        : false;
    const periods = calculateClaimPeriods({
      activatedAt,
      periodSeconds,
      claimedPeriods,
      totalPeriods,
      amountPerPeriod,
      now,
    });

    agreements.push({
      id: agreementId,
      mode,
      status,
      tokenAddress,
      tokenDecimals,
      periodSeconds,
      totalPeriods,
      claimedPeriods,
      activatedAt,
      blockedReason: blockedReason(
        status,
        disputeStatus,
        activatedAt,
        gracePeriodActive,
      ),
      ...periods,
    });
  }

  return {
    agreements,
    history: history.sort((a, b) => b.ledger - a.ledger),
    historyStartLedger: config.startLedger,
    oldestAvailableLedger,
  };
}

export async function submitClaim({
  address,
  network,
  agreementId,
  batchPayroll = false,
}: {
  address: string;
  network: Network;
  agreementId: string;
  batchPayroll?: boolean;
}): Promise<string> {
  const config = getSorobanConfig(network);
  const server = createSorobanServer(config);
  const [agreementResult, employeesResult] = await Promise.all([
    simulateContractCall(
      server,
      address,
      config.networkPassphrase,
      config.contractId,
      "get_agreement",
      [scU128(agreementId)],
    ),
    simulateContractCall(
      server,
      address,
      config.networkPassphrase,
      config.contractId,
      "get_agreement_employees",
      [scU128(agreementId)],
    ),
  ]);
  const agreement = unwrapOption(agreementResult);
  if (agreement === null) throw new Error(PAYROLL_ERROR_MESSAGES[7]);
  const employees = Array.isArray(employeesResult)
    ? employeesResult.map((employee) => asString(employee, "employee address"))
    : [];
  const employeeIndex = employees.indexOf(address);
  if (employeeIndex < 0) throw new Error(PAYROLL_ERROR_MESSAGES[9]);

  const mode = asEnum(getField(agreement, "mode"), "agreement mode");
  if (mode === "Payroll") {
    return simulateSignAndSend(
      server,
      address,
      config.networkPassphrase,
      config.contractId,
      batchPayroll ? "batch_claim_payroll" : "claim_payroll",
      batchPayroll
        ? [scAddress(address), scU128(agreementId), scU32Vector([employeeIndex])]
        : [scAddress(address), scU128(agreementId), scU32(employeeIndex)],
    );
  }
  if (mode === "Escrow") {
    return simulateSignAndSend(
      server,
      address,
      config.networkPassphrase,
      config.contractId,
      "claim_time_based",
      [scU128(agreementId)],
    );
  }
  throw new Error(PAYROLL_ERROR_MESSAGES[18]);
}

export async function proposePayrollClaim({
  address,
  network,
  agreementId,
}: {
  address: string;
  network: Network;
  agreementId: string;
}): Promise<string> {
  const config = getSorobanConfig(network);
  const server = createSorobanServer(config);
  const [agreementResult, employeesResult] = await Promise.all([
    simulateContractCall(
      server,
      address,
      config.networkPassphrase,
      config.contractId,
      "get_agreement",
      [scU128(agreementId)],
    ),
    simulateContractCall(
      server,
      address,
      config.networkPassphrase,
      config.contractId,
      "get_agreement_employees",
      [scU128(agreementId)],
    ),
  ]);
  const agreement = unwrapOption(agreementResult);
  if (agreement === null) throw new Error(PAYROLL_ERROR_MESSAGES[7]);
  if (asEnum(getField(agreement, "mode"), "agreement mode") !== "Payroll") {
    throw new Error("Multisig claim proposals are only supported for payroll agreements.");
  }
  const employees = Array.isArray(employeesResult)
    ? employeesResult.map((employee) => asString(employee, "employee address"))
    : [];
  const employeeIndex = employees.indexOf(address);
  if (employeeIndex < 0) throw new Error(PAYROLL_ERROR_MESSAGES[9]);

  return simulateSignAndSend(
    server,
    address,
    config.networkPassphrase,
    config.contractId,
    "claim_payroll_multisig",
    [scAddress(address), scU128(agreementId), scU32(employeeIndex)],
  );
}

export function getPayrollErrorMessage(error: unknown): string {
  const message =
    error instanceof Error ? error.message : "The claim could not be completed.";
  for (const [name, code] of PAYROLL_ERROR_NAMES) {
    if (message.includes(name)) return PAYROLL_ERROR_MESSAGES[code];
  }
  const codeMatch =
    message.match(/ContractError\((\d+)\)/i) ??
    message.match(/#(\d+)/);
  if (codeMatch) {
    const reason = PAYROLL_ERROR_MESSAGES[Number(codeMatch[1])];
    if (reason) return reason;
  }
  return message;
}
