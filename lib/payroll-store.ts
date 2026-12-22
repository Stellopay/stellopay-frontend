/**
 * Browser-local index of payroll agreements created from this device.
 *
 * On-chain payroll agreements can be read directly by id, but Soroban has no
 * "list agreements for employer" view in the contract surface, so we remember
 * the ids returned by `create_payroll_agreement` per wallet account.
 */
import { safeStorage } from "@/utils/safeStorage";

export const PAYROLL_AGREEMENTS_STORAGE_PREFIX = "stellopay.payroll.agreements";
export const PAYROLL_AGREEMENTS_STORAGE_VERSION = 1;

export interface PayrollAgreementRecord {
  id: string;
  employer: string;
  token: string;
  gracePeriodSeconds: number;
  networkId: string;
  createdAt: string;
  activatedAt?: string;
}

interface Envelope {
  version: number;
  agreements: PayrollAgreementRecord[];
}

export function getPayrollAgreementsStorageKey(
  accountKey: string | null | undefined,
): string {
  const scope = typeof accountKey === "string" ? accountKey.trim() : "";
  return scope
    ? `${PAYROLL_AGREEMENTS_STORAGE_PREFIX}.${scope}`
    : `${PAYROLL_AGREEMENTS_STORAGE_PREFIX}.default`;
}

function isRecord(value: unknown): value is PayrollAgreementRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    record.id.length > 0 &&
    typeof record.employer === "string" &&
    typeof record.token === "string" &&
    typeof record.gracePeriodSeconds === "number" &&
    Number.isFinite(record.gracePeriodSeconds) &&
    typeof record.networkId === "string" &&
    typeof record.createdAt === "string"
  );
}

export function loadPayrollAgreements(
  accountKey: string | null | undefined,
): PayrollAgreementRecord[] {
  const raw = safeStorage.getItem(getPayrollAgreementsStorageKey(accountKey));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as Envelope).version !== PAYROLL_AGREEMENTS_STORAGE_VERSION ||
      !Array.isArray((parsed as Envelope).agreements)
    ) {
      return [];
    }
    return (parsed as Envelope).agreements.filter(isRecord);
  } catch {
    return [];
  }
}

export function savePayrollAgreements(
  accountKey: string | null | undefined,
  agreements: readonly PayrollAgreementRecord[],
): boolean {
  const envelope: Envelope = {
    version: PAYROLL_AGREEMENTS_STORAGE_VERSION,
    agreements: [...agreements],
  };
  return safeStorage.setItem(
    getPayrollAgreementsStorageKey(accountKey),
    JSON.stringify(envelope),
  );
}

export function addPayrollAgreement(
  accountKey: string | null | undefined,
  record: PayrollAgreementRecord,
): PayrollAgreementRecord[] {
  const existing = loadPayrollAgreements(accountKey);
  const next = [
    ...existing.filter((item) => item.id !== record.id),
    record,
  ];
  savePayrollAgreements(accountKey, next);
  return next;
}

export function markPayrollAgreementActivated(
  accountKey: string | null | undefined,
  id: string,
  activatedAt: string = new Date().toISOString(),
): PayrollAgreementRecord[] {
  const next = loadPayrollAgreements(accountKey).map((item) =>
    item.id === id ? { ...item, activatedAt } : item,
  );
  savePayrollAgreements(accountKey, next);
  return next;
}
