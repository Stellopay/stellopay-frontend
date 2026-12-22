import type { Network } from "@/types/wallet";

export interface EmergencyPauseState {
  isPaused: boolean;
  pausedAt: number | null;
  pausedBy: string | null;
  timelockEnd: number | null;
  approvals: number | null;
  approvalThreshold: number | null;
}

export type EmergencyPauseStatus =
  | { status: "paused"; state: EmergencyPauseState }
  | { status: "not_paused"; state: EmergencyPauseState }
  | { status: "unknown"; state: null };

export type EmergencyPauseAction =
  | "propose"
  | "approve"
  | "pause"
  | "unpause";

function contractIdFor(network: Network): string | null {
  const byNetwork: Record<string, string | undefined> = {
    stellar:
      process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_STELLAR ??
      process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID,
    testnet:
      process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_TESTNET ??
      process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID,
    futurenet:
      process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID_FUTURENET ??
      process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_ID,
  };
  return byNetwork[network.id]?.trim() || null;
}

export function getEmergencyPauseContractId(
  network: Network,
): string | null {
  return contractIdFor(network);
}

function parseOptionalNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function normalizeState(value: unknown): EmergencyPauseState | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const paused =
    raw.isPaused ??
    raw.is_paused ??
    raw.paused ??
    raw.isEmergencyPaused ??
    false;
  if (typeof paused !== "boolean") return null;

  return {
    isPaused: paused,
    pausedAt:
      parseOptionalNumber(raw.pausedAt ?? raw.paused_at),
    pausedBy:
      typeof (raw.pausedBy ?? raw.paused_by) === "string"
        ? String(raw.pausedBy ?? raw.paused_by)
        : null,
    timelockEnd:
      parseOptionalNumber(raw.timelockEnd ?? raw.timelock_end),
    approvals:
      parseOptionalNumber(raw.approvals ?? raw.approvalCount),
    approvalThreshold:
      parseOptionalNumber(raw.approvalThreshold ?? raw.threshold),
  };
}

export async function getEmergencyPauseState(
  network: Network,
  signal?: AbortSignal,
): Promise<EmergencyPauseStatus> {
  const contractId = contractIdFor(network);
  if (!contractId) return { status: "unknown", state: null };

  const rpcUrl =
    process.env.NEXT_PUBLIC_SOROBAN_RPC_URL?.trim() ||
    (network.id === "stellar"
      ? "https://soroban-mainnet.stellar.org"
      : network.id === "testnet"
        ? "https://soroban-testnet.stellar.org"
        : "https://soroban-futurenet.stellar.org");

  try {
    const response = await fetch(`${rpcUrl}/contracts/${encodeURIComponent(contractId)}/emergency-pause`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    });
    if (!response.ok) return { status: "unknown", state: null };
    const body: unknown = await response.json();
    const state =
      normalizeState(body) ??
      normalizeState(
        typeof body === "object" && body !== null
          ? (body as Record<string, unknown>).result
          : null,
      );
    if (!state) return { status: "unknown", state: null };
    return {
      status: state.isPaused ? "paused" : "not_paused",
      state,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    return { status: "unknown", state: null };
  }
}

export async function getEmergencyGuardians(
  network: Network,
  signal?: AbortSignal,
): Promise<string[]> {
  const contractId = contractIdFor(network);
  if (!contractId) return [];
  const rpcUrl =
    process.env.NEXT_PUBLIC_SOROBAN_RPC_URL?.trim() ||
    (network.id === "stellar"
      ? "https://soroban-mainnet.stellar.org"
      : network.id === "testnet"
        ? "https://soroban-testnet.stellar.org"
        : "https://soroban-futurenet.stellar.org");
  try {
    const response = await fetch(`${rpcUrl}/contracts/${encodeURIComponent(contractId)}/emergency-guardians`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal,
    });
    if (!response.ok) return [];
    const body: unknown = await response.json();
    const raw =
      typeof body === "object" && body !== null
        ? ((body as Record<string, unknown>).guardians ??
          (body as Record<string, unknown>).result)
        : body;
    return Array.isArray(raw)
      ? raw.filter((address): address is string => typeof address === "string")
      : [];
  } catch {
    return [];
  }
}

export async function submitEmergencyPauseAction(
  action: EmergencyPauseAction,
  _network: Network,
  _address: string,
  _timelockSeconds = 0,
): Promise<void> {
  throw new Error(
    `The ${action} emergency-pause transaction is not available until the Soroban contract binding is configured.`,
  );
}
