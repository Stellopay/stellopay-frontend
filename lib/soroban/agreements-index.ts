/**
 * On-chain agreement index for the connected wallet.
 *
 * Discoverability: Soroban RPC events only cover a rolling retention window, so
 * we page `getEvents` for `agreement_created_event` / `employee_added_event`
 * (schema `event_schema_v1`), keep the ids that involve the connected address,
 * and remember the ids plus the last processed ledger per wallet scope. Each
 * sync only fetches events newer than the cached ledger, and agreement state is
 * read with batched `get_agreement` simulations (bounded concurrency).
 */

import { safeStorage } from "@/utils/safeStorage";
import type {
  GetEventsResponse,
  SorobanClient,
  SorobanEvent,
  SorobanNetworkId,
} from "./client";

export const AGREEMENT_CREATED_TOPIC = "agreement_created_event";
export const EMPLOYEE_ADDED_TOPIC = "employee_added_event";
export const EVENT_SCHEMA_TOPIC = "event_schema_v1";

/** Approximate Soroban RPC event retention (~24h of 5s ledgers). */
export const DEFAULT_RETENTION_LEDGERS = 17_280;
const DEFAULT_PAGE_LIMIT = 100;
const DEFAULT_CONCURRENCY = 5;
const MAX_EVENT_PAGES = 100;
const INDEX_CACHE_VERSION = 1 as const;
const INDEX_CACHE_PREFIX = "stellopay.agreements-index";

export type AgreementMode = "Escrow" | "Payroll";
export type AgreementStatus =
  | "Created"
  | "Active"
  | "Paused"
  | "Cancelled"
  | "Completed";
export type AgreementRole = "employer" | "contributor" | "employee";

export const AGREEMENT_STATUSES: readonly AgreementStatus[] = [
  "Created",
  "Active",
  "Paused",
  "Cancelled",
  "Completed",
];
export const AGREEMENT_ROLES: readonly AgreementRole[] = [
  "employer",
  "contributor",
  "employee",
];

export interface OnChainAgreement {
  id: string;
  employer: string;
  token: string;
  mode: AgreementMode;
  status: AgreementStatus;
  totalAmount: bigint;
  paidAmount: bigint;
  createdAt?: number;
  contributor?: string;
}

export interface IndexedAgreement extends OnChainAgreement {
  role: AgreementRole;
  tokenSymbol: string;
  employees: string[];
}

export type DecodedAgreementEvent =
  | {
      type: "agreement_created";
      agreementId: string;
      ledger: number;
      employer: string;
      mode: AgreementMode;
    }
  | {
      type: "employee_added";
      agreementId: string;
      ledger: number;
      employee: string;
    };

export interface AgreementsIndexCache {
  version: typeof INDEX_CACHE_VERSION;
  ids: string[];
  lastLedger: number;
  retentionLimited: boolean;
}

export interface SyncAgreementsIndexOptions {
  client: SorobanClient;
  networkId: string;
  contractId: string;
  address: string;
  scope: string;
  concurrency?: number;
  retentionLedgers?: number;
  pageLimit?: number;
}

export interface AgreementsIndexResult {
  agreements: IndexedAgreement[];
  lastLedger: number;
  retentionLimited: boolean;
}

export interface AddAgreementByIdOptions {
  client: SorobanClient;
  networkId: string;
  contractId: string;
  address: string;
  scope: string;
  agreementId: string;
}

// ── Normalisation / decoding ─────────────────────────────────────────────────

function toNetworkId(networkId: string): SorobanNetworkId {
  return networkId === "stellar" ||
    networkId === "testnet" ||
    networkId === "futurenet"
    ? networkId
    : "testnet";
}

function normalizeU128(value: unknown): string | null {
  try {
    if (typeof value === "bigint") return value > BigInt(0) ? value.toString() : null;
    if (typeof value === "number") {
      return Number.isInteger(value) && value > 0 ? String(value) : null;
    }
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      const parsed = BigInt(value.trim());
      return parsed > BigInt(0) ? parsed.toString() : null;
    }
  } catch {
    return null;
  }
  return null;
}

function toBigIntAmount(value: unknown): bigint | null {
  try {
    if (typeof value === "bigint") return value >= BigInt(0) ? value : null;
    if (typeof value === "number") {
      return Number.isSafeInteger(value) && value >= 0
        ? BigInt(value)
        : null;
    }
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      return BigInt(value.trim());
    }
  } catch {
    return null;
  }
  return null;
}

function asAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeMode(value: unknown): AgreementMode | null {
  if (typeof value !== "string") return null;
  const lower = value.toLowerCase();
  if (lower === "escrow") return "Escrow";
  if (lower === "payroll") return "Payroll";
  return null;
}

function normalizeStatus(value: unknown): AgreementStatus | null {
  if (typeof value !== "string") return null;
  const lower = value.toLowerCase();
  return (
    AGREEMENT_STATUSES.find((status) => status.toLowerCase() === lower) ?? null
  );
}

/**
 * Decodes a single RPC event into one of the agreement membership events we
 * index. Events without the `event_schema_v1` topic, with unknown names, or
 * with malformed payloads are ignored.
 */
export function decodeAgreementEvent(
  event: SorobanEvent,
): DecodedAgreementEvent | null {
  const topic = Array.isArray(event.topic) ? event.topic : [];
  const name = typeof topic[0] === "string" ? topic[0] : null;
  if (!name || topic[1] !== EVENT_SCHEMA_TOPIC) return null;
  if (!event.value || typeof event.value !== "object") return null;

  const record = event.value as Record<string, unknown>;
  const agreementId = normalizeU128(
    record.agreement_id ?? record.agreementId,
  );
  if (!agreementId) return null;

  if (name === AGREEMENT_CREATED_TOPIC) {
    const employer = asAddress(record.employer);
    if (!employer) return null;
    return {
      type: "agreement_created",
      agreementId,
      ledger: event.ledger,
      employer,
      mode: normalizeMode(record.mode) ?? "Escrow",
    };
  }

  if (name === EMPLOYEE_ADDED_TOPIC) {
    const employee = asAddress(record.employee);
    if (!employee) return null;
    return {
      type: "employee_added",
      agreementId,
      ledger: event.ledger,
      employee,
    };
  }

  return null;
}

/**
 * Resolves the connected address's role on an agreement. Payroll agreements
 * list employees via `get_agreement_employees`; escrow/milestone agreements
 * call the non-employer party a "contributor".
 */
export function detectRole(
  agreement: Pick<OnChainAgreement, "employer" | "mode" | "contributor">,
  address: string,
  employees: readonly string[] = [],
): AgreementRole | null {
  if (agreement.employer === address) return "employer";
  if (agreement.contributor === address) return "contributor";
  if (employees.includes(address)) {
    return agreement.mode === "Payroll" ? "employee" : "contributor";
  }
  return null;
}

export function normalizeAgreement(raw: unknown): OnChainAgreement | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = normalizeU128(
    record.id ?? record.agreement_id ?? record.agreementId,
  );
  const employer = asAddress(record.employer);
  const token = asAddress(record.token);
  const mode = normalizeMode(record.mode);
  const status = normalizeStatus(record.status);
  const totalAmount = toBigIntAmount(
    record.total_amount ?? record.totalAmount,
  );
  const paidAmount =
    toBigIntAmount(record.paid_amount ?? record.paidAmount) ?? BigInt(0);
  if (!id || !employer || !token || !mode || !status || totalAmount === null) {
    return null;
  }

  const createdAtRaw = record.created_at ?? record.createdAt;
  const createdAt =
    typeof createdAtRaw === "number" && Number.isFinite(createdAtRaw)
      ? createdAtRaw
      : undefined;
  const contributor =
    asAddress(record.contributor ?? record.employee) ?? undefined;

  return {
    id,
    employer,
    token,
    mode,
    status,
    totalAmount,
    paidAmount,
    createdAt,
    contributor,
  };
}

// ── Cache ────────────────────────────────────────────────────────────────────

export function getAgreementsIndexCacheKey(scope: string): string {
  return `${INDEX_CACHE_PREFIX}.${scope}`;
}

export function loadAgreementsIndexCache(
  scope: string,
): AgreementsIndexCache | null {
  const raw = safeStorage.getItem(getAgreementsIndexCacheKey(scope));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AgreementsIndexCache>;
    if (
      parsed.version !== INDEX_CACHE_VERSION ||
      !Array.isArray(parsed.ids) ||
      typeof parsed.lastLedger !== "number"
    ) {
      return null;
    }
    const ids = Array.from(
      new Set(
        parsed.ids
          .map((id) => normalizeU128(id))
          .filter((id): id is string => id !== null),
      ),
    );
    return {
      version: INDEX_CACHE_VERSION,
      ids,
      lastLedger: parsed.lastLedger,
      retentionLimited: parsed.retentionLimited === true,
    };
  } catch {
    return null;
  }
}

export function saveAgreementsIndexCache(
  scope: string,
  cache: AgreementsIndexCache,
): void {
  safeStorage.setItem(getAgreementsIndexCacheKey(scope), JSON.stringify(cache));
}

// ── Simulation helpers ───────────────────────────────────────────────────────

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const current = nextIndex;
        nextIndex += 1;
        results[current] = await worker(items[current]);
      }
    }),
  );
  return results;
}

function abbreviateAddress(address: string): string {
  return address.length > 10
    ? `${address.slice(0, 4)}…${address.slice(-4)}`
    : address;
}

async function fetchEmployees(
  client: SorobanClient,
  networkId: SorobanNetworkId,
  contractId: string,
  agreementId: string,
): Promise<string[]> {
  try {
    const response = await client.simulate<unknown>({
      contractId,
      method: "get_agreement_employees",
      args: [agreementId],
      networkId,
    });
    return Array.isArray(response.result)
      ? response.result.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
  } catch {
    return [];
  }
}

async function fetchAgreement(
  client: SorobanClient,
  networkId: SorobanNetworkId,
  contractId: string,
  agreementId: string,
): Promise<OnChainAgreement | null> {
  const response = await client.simulate<unknown>({
    contractId,
    method: "get_agreement",
    args: [agreementId],
    networkId,
  });
  return normalizeAgreement(response.result);
}

async function fetchTokenSymbol(
  client: SorobanClient,
  networkId: SorobanNetworkId,
  token: string,
  cache: Map<string, string>,
): Promise<string> {
  const cached = cache.get(token);
  if (cached) return cached;
  let symbol = abbreviateAddress(token);
  try {
    const response = await client.simulate<unknown>({
      contractId: token,
      method: "symbol",
      args: [],
      networkId,
    });
    if (typeof response.result === "string" && response.result.length > 0) {
      symbol = response.result;
    }
  } catch {
    // Fall back to the abbreviated token address.
  }
  cache.set(token, symbol);
  return symbol;
}

async function hydrateAgreements(
  client: SorobanClient,
  networkId: SorobanNetworkId,
  contractId: string,
  address: string,
  ids: readonly string[],
  concurrency: number,
): Promise<IndexedAgreement[]> {
  const tokenSymbols = new Map<string, string>();
  const hydrated = await mapWithConcurrency(ids, concurrency, async (id) => {
    try {
      const agreement = await fetchAgreement(client, networkId, contractId, id);
      if (!agreement) return null;
      const employees = await fetchEmployees(
        client,
        networkId,
        contractId,
        id,
      );
      const role = detectRole(agreement, address, employees);
      if (!role) return null;
      const tokenSymbol = await fetchTokenSymbol(
        client,
        networkId,
        agreement.token,
        tokenSymbols,
      );
      return { ...agreement, role, tokenSymbol, employees };
    } catch {
      return null;
    }
  });

  return hydrated
    .filter((agreement): agreement is IndexedAgreement => agreement !== null)
    .sort((a, b) => {
      const left = BigInt(a.id);
      const right = BigInt(b.id);
      return left === right ? 0 : left > right ? -1 : 1;
    });
}

async function fetchEventsSince(
  client: SorobanClient,
  networkId: SorobanNetworkId,
  contractId: string,
  startLedger: number,
  pageLimit: number,
): Promise<{ events: SorobanEvent[]; latestLedger: number; oldestLedger?: number }> {
  const events: SorobanEvent[] = [];
  let cursor: string | undefined;
  let latestLedger = 0;
  let oldestLedger: number | undefined;

  for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
    const response: GetEventsResponse = await client.getEvents({
      networkId,
      contractId,
      topics: [
        [AGREEMENT_CREATED_TOPIC, EMPLOYEE_ADDED_TOPIC],
        [EVENT_SCHEMA_TOPIC],
      ],
      ...(cursor ? { cursor } : { startLedger }),
      limit: pageLimit,
    });

    if (Array.isArray(response.events)) events.push(...response.events);
    latestLedger = Math.max(latestLedger, response.latestLedger ?? 0);
    if (typeof response.oldestLedger === "number") {
      oldestLedger =
        oldestLedger === undefined
          ? response.oldestLedger
          : Math.min(oldestLedger, response.oldestLedger);
    }
    for (const event of response.events ?? []) {
      if (typeof event.ledger === "number") {
        latestLedger = Math.max(latestLedger, event.ledger);
      }
    }

    const nextCursor = response.cursor;
    if (!nextCursor || nextCursor === cursor) break;
    if ((response.events ?? []).length < pageLimit) break;
    cursor = nextCursor;
  }

  return { events, latestLedger, oldestLedger };
}

// ── Public API ───────────────────────────────────────────────────────────────

export async function syncAgreementsIndex(
  options: SyncAgreementsIndexOptions,
): Promise<AgreementsIndexResult> {
  const {
    client,
    networkId,
    contractId,
    address,
    scope,
    concurrency = DEFAULT_CONCURRENCY,
    retentionLedgers = DEFAULT_RETENTION_LEDGERS,
    pageLimit = DEFAULT_PAGE_LIMIT,
  } = options;

  const netId = toNetworkId(networkId);
  const cache = loadAgreementsIndexCache(scope);
  const hasCursor = cache !== null && cache.lastLedger > 0;

  let startLedger: number;
  let retentionLimited = false;

  if (hasCursor) {
    startLedger = cache.lastLedger + 1;
  } else {
    const latestLedger = await client.getLatestLedger(netId);
    startLedger = Math.max(1, latestLedger - retentionLedgers + 1);
    retentionLimited = true;
  }

  const { events, latestLedger: headLedger, oldestLedger } =
    await fetchEventsSince(client, netId, contractId, startLedger, pageLimit);

  if (
    cache !== null &&
    cache.lastLedger > 0 &&
    typeof oldestLedger === "number" &&
    cache.lastLedger + 1 < oldestLedger
  ) {
    // The cursor fell out of the RPC retention window; history has a gap.
    retentionLimited = true;
  }

  const idSet = new Set<string>(cache?.ids ?? []);
  for (const event of events) {
    const decoded = decodeAgreementEvent(event);
    if (!decoded) continue;
    if (
      decoded.type === "agreement_created" &&
      decoded.employer === address
    ) {
      idSet.add(decoded.agreementId);
    } else if (
      decoded.type === "employee_added" &&
      decoded.employee === address
    ) {
      idSet.add(decoded.agreementId);
    }
  }

  const ids = Array.from(idSet);
  const agreements = await hydrateAgreements(
    client,
    netId,
    contractId,
    address,
    ids,
    concurrency,
  );
  const lastLedger = Math.max(
    cache?.lastLedger ?? 0,
    startLedger,
    headLedger,
  );

  saveAgreementsIndexCache(scope, {
    version: INDEX_CACHE_VERSION,
    ids,
    lastLedger,
    retentionLimited,
  });

  return { agreements, lastLedger, retentionLimited };
}

/**
 * Validates an agreement id against the contract and, when the connected
 * address is a party, records it in the wallet's cached index.
 */
export async function addAgreementById(
  options: AddAgreementByIdOptions,
): Promise<IndexedAgreement> {
  const { client, networkId, contractId, address, scope } = options;
  const agreementId = normalizeU128(options.agreementId);
  if (!agreementId) {
    throw new Error("Agreement ID must be a positive whole number.");
  }

  const netId = toNetworkId(networkId);
  let agreement: OnChainAgreement | null;
  try {
    agreement = await fetchAgreement(client, netId, contractId, agreementId);
  } catch (error) {
    throw new Error(
      error instanceof Error
        ? error.message
        : "Could not load the agreement from the contract.",
    );
  }
  if (!agreement) {
    throw new Error("Agreement not found on chain.");
  }

  const employees = await fetchEmployees(client, netId, contractId, agreementId);
  const role = detectRole(agreement, address, employees);
  if (!role) {
    throw new Error("The connected account is not a party to this agreement.");
  }

  const tokenSymbol = await fetchTokenSymbol(
    client,
    netId,
    agreement.token,
    new Map(),
  );

  const cache = loadAgreementsIndexCache(scope);
  const idSet = new Set<string>(cache?.ids ?? []);
  idSet.add(agreementId);
  saveAgreementsIndexCache(scope, {
    version: INDEX_CACHE_VERSION,
    ids: Array.from(idSet),
    lastLedger: cache?.lastLedger ?? 0,
    retentionLimited: cache?.retentionLimited ?? true,
  });

  return { ...agreement, role, tokenSymbol, employees };
}
