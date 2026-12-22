/**
 * @fileoverview On-chain recipient account verification via Horizon.
 *
 * Checks whether a Stellar destination account:
 *  - exists (is funded) on the active network
 *  - requires a memo per SEP-0029 (`data_attr["config.memo_required"] === "MQ=="`)
 *  - holds trustlines for non-native assets
 *
 * Muxed `M...` addresses are resolved to their underlying `G...` base account
 * before querying Horizon `/accounts/{id}`.
 */

import type { Network } from "@/types/wallet";
import { getHorizonBaseUrl, HorizonApiError } from "@/lib/stellar/horizon";
import { isValidStellarAddress } from "@/utils/stellarAddress";

const STELLAR_BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const VERSION_BYTE_ED25519_PUBLIC_KEY = 0x30; // 6 << 3
const VERSION_BYTE_MUXED_ACCOUNT = 0x60; // 12 << 3

/** SEP-0029 account data key indicating that a memo is required. */
export const SEP0029_MEMO_REQUIRED_KEY = "config.memo_required";
/** Base64 encoding of `"1"` per SEP-0029. */
export const SEP0029_MEMO_REQUIRED_VALUE = "MQ==";

export const DEFAULT_BATCH_CONCURRENCY = 5;

export interface RecipientAccountStatus {
  /** Normalized input address (`G...` or `M...`). */
  address: string;
  /** Resolved `G...` base account queried on Horizon. */
  baseAccount: string;
  /** Whether the account exists (is funded) on the active network. */
  exists: boolean;
  /** Whether the account sets SEP-0029 `config.memo_required` to `"1"` (`"MQ=="`). */
  memoRequired: boolean;
  /** Uppercase non-native asset codes the account has trustlines for. */
  trusts: string[];
  /** ISO-8601 timestamp when this status was fetched. */
  checkedAt: string;
}

export interface RecipientPaymentEvaluation {
  blocked: boolean;
  blockReason: string | null;
  warnings: string[];
}

export interface CheckRecipientOptions {
  signal?: AbortSignal;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
  cache?: Map<string, RecipientAccountStatus>;
  now?: () => Date;
}

export type CheckRecipientFn = (
  address: string,
  network: Network,
  options?: CheckRecipientOptions,
) => Promise<RecipientAccountStatus>;

const defaultCache = new Map<string, RecipientAccountStatus>();

function decodeBase32(input: string): Uint8Array | null {
  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (const char of input) {
    const index = STELLAR_BASE32_ALPHABET.indexOf(char);
    if (index === -1) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((value >>> bits) & 0xff);
    }
  }

  if ((value & ((1 << bits) - 1)) !== 0) {
    return null;
  }

  return Uint8Array.from(output);
}

function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += STELLAR_BASE32_ALPHABET[(value >>> bits) & 0x1f];
    }
  }

  if (bits > 0) {
    output += STELLAR_BASE32_ALPHABET[(value << (5 - bits)) & 0x1f];
  }

  return output;
}

function crc16xmodem(bytes: Uint8Array): number {
  let crc = 0x0000;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000) !== 0 ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc & 0xffff;
}

/**
 * Resolves a Stellar address (`G...` or muxed `M...`) to its `G...` base
 * account address. Returns `null` if the address is not a valid Stellar strkey.
 */
export function resolveBaseAccount(address: string): string | null {
  if (!isValidStellarAddress(address)) {
    return null;
  }

  const normalized = address.trim().toUpperCase();
  if (normalized.startsWith("G")) {
    return normalized;
  }

  if (!normalized.startsWith("M")) {
    return null;
  }

  const decoded = decodeBase32(normalized);
  if (!decoded || decoded[0] !== VERSION_BYTE_MUXED_ACCOUNT || decoded.length !== 43) {
    return null;
  }

  // Layout of M...: [0x60][32-byte ed25519 key][8-byte muxed id][2-byte crc16]
  const payload = new Uint8Array(35);
  payload[0] = VERSION_BYTE_ED25519_PUBLIC_KEY;
  payload.set(decoded.subarray(1, 33), 1);

  const checksum = crc16xmodem(payload.subarray(0, 33));
  payload[33] = checksum & 0xff;
  payload[34] = (checksum >>> 8) & 0xff;

  return encodeBase32(payload);
}

interface RawHorizonAccountForCheck {
  balances?: Array<{
    asset_type?: string;
    asset_code?: string;
  }>;
  data_attr?: Record<string, string>;
}

/**
 * Parses a raw Horizon `/accounts/{id}` JSON payload into a
 * `RecipientAccountStatus`.
 */
export function parseRecipientAccountResponse(
  raw: unknown,
  address: string,
  baseAccount: string,
  checkedAt: string,
): RecipientAccountStatus {
  const record = (raw && typeof raw === "object" ? raw : {}) as RawHorizonAccountForCheck;

  const dataAttr =
    record.data_attr && typeof record.data_attr === "object"
      ? record.data_attr
      : undefined;
  const memoRequired =
    dataAttr?.[SEP0029_MEMO_REQUIRED_KEY] === SEP0029_MEMO_REQUIRED_VALUE;

  const trustSet = new Set<string>();
  if (Array.isArray(record.balances)) {
    for (const balance of record.balances) {
      if (
        balance &&
        balance.asset_type !== "native" &&
        typeof balance.asset_code === "string" &&
        balance.asset_code.trim().length > 0
      ) {
        trustSet.add(balance.asset_code.trim().toUpperCase());
      }
    }
  }

  return {
    address,
    baseAccount,
    exists: true,
    memoRequired,
    trusts: Array.from(trustSet),
    checkedAt,
  };
}

function getCacheKey(networkId: string, baseAccount: string): string {
  return `${networkId}:${baseAccount}`;
}

export function clearRecipientCheckCache(networkId?: string): void {
  if (!networkId) {
    defaultCache.clear();
    return;
  }
  const prefix = `${networkId}:`;
  for (const key of defaultCache.keys()) {
    if (key.startsWith(prefix)) {
      defaultCache.delete(key);
    }
  }
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

/**
 * Fetches on-chain recipient status from Horizon `GET /accounts/{baseAccount}`
 * with per-network caching and `AbortSignal` support.
 */
export async function checkRecipientAccount(
  address: string,
  network: Network,
  options: CheckRecipientOptions = {},
): Promise<RecipientAccountStatus> {
  const {
    signal,
    forceRefresh = false,
    fetchImpl = fetch,
    cache = defaultCache,
    now = () => new Date(),
  } = options;

  if (signal?.aborted) {
    throw abortError();
  }

  const normalized = address.trim().toUpperCase();
  const baseAccount = resolveBaseAccount(normalized);
  if (!baseAccount) {
    throw new Error(`Invalid Stellar address: ${address}`);
  }

  const cacheKey = getCacheKey(network.id, baseAccount);
  if (!forceRefresh) {
    const cached = cache.get(cacheKey);
    if (cached) {
      return cached.address === normalized
        ? cached
        : { ...cached, address: normalized };
    }
  }

  const baseUrl = getHorizonBaseUrl(network);
  const url = `${baseUrl}/accounts/${encodeURIComponent(baseAccount)}`;

  const response = await fetchImpl(url, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal,
  });

  if (signal?.aborted) {
    throw abortError();
  }

  const checkedAt = now().toISOString();

  if (response.status === 404) {
    const status: RecipientAccountStatus = {
      address: normalized,
      baseAccount,
      exists: false,
      memoRequired: false,
      trusts: [],
      checkedAt,
    };
    cache.set(cacheKey, status);
    return status;
  }

  if (!response.ok) {
    throw new HorizonApiError(
      `Horizon request failed (${response.status}).`,
      "http",
      response.status,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new HorizonApiError(
      "Horizon returned invalid JSON.",
      "invalid_response",
    );
  }

  const status = parseRecipientAccountResponse(
    body,
    normalized,
    baseAccount,
    checkedAt,
  );
  cache.set(cacheKey, status);
  return status;
}

/**
 * Evaluates a payment against a recipient's on-chain status:
 * - Blocks memo-less sends when `memoRequired` is true (SEP-0029).
 * - Warns when sending a non-XLM asset to an unfunded account.
 * - Warns when sending a non-XLM asset to an account without a matching trustline.
 */
export function evaluateRecipientPayment(
  status: RecipientAccountStatus | null | undefined,
  assetCode: string,
  memo?: string,
): RecipientPaymentEvaluation {
  if (!status) {
    return { blocked: false, blockReason: null, warnings: [] };
  }

  const normalizedAsset = assetCode.trim().toUpperCase();
  const hasMemo = Boolean(memo && memo.trim().length > 0);
  const warnings: string[] = [];

  let blocked = false;
  let blockReason: string | null = null;

  if (status.memoRequired && !hasMemo) {
    blocked = true;
    blockReason =
      "This recipient requires a memo (SEP-0029). Sending without a memo may result in lost funds.";
  }

  if (!status.exists && normalizedAsset && normalizedAsset !== "XLM") {
    warnings.push(
      `Recipient account is not funded on-chain. Unfunded accounts can only receive XLM (create-account), not ${normalizedAsset}.`,
    );
  } else if (
    status.exists &&
    normalizedAsset &&
    normalizedAsset !== "XLM" &&
    !status.trusts.includes(normalizedAsset)
  ) {
    warnings.push(
      `Recipient account does not have a trustline for ${normalizedAsset}. This payment will fail unless the recipient adds a trustline.`,
    );
  }

  return { blocked, blockReason, warnings };
}

export interface BatchRecipientCheckOptions {
  concurrency?: number;
  signal?: AbortSignal;
  checkFn?: CheckRecipientFn;
  forceRefresh?: boolean;
  onProgress?: (completed: number, total: number) => void;
}

/**
 * Checks a list of recipient addresses with bounded concurrency and a per-run
 * deduplication cache keyed by resolved base account.
 */
export async function checkRecipientsBatch(
  addresses: string[],
  network: Network,
  options: BatchRecipientCheckOptions = {},
): Promise<Map<string, RecipientAccountStatus | Error>> {
  const {
    concurrency = DEFAULT_BATCH_CONCURRENCY,
    signal,
    checkFn = checkRecipientAccount,
    forceRefresh = false,
    onProgress,
  } = options;

  const limit = Math.max(1, Math.floor(concurrency));
  const results = new Map<string, RecipientAccountStatus | Error>();

  // Deduplicate by resolved base account for this run
  const baseToAddresses = new Map<string, string[]>();
  const uniqueTargets: Array<{ baseAccount: string; representative: string }> = [];

  for (const raw of addresses) {
    const normalized = raw.trim().toUpperCase();
    const baseAccount = resolveBaseAccount(normalized);
    if (!baseAccount) continue;
    const existing = baseToAddresses.get(baseAccount);
    if (existing) {
      if (!existing.includes(normalized)) {
        existing.push(normalized);
      }
    } else {
      baseToAddresses.set(baseAccount, [normalized]);
      uniqueTargets.push({ baseAccount, representative: normalized });
    }
  }

  const total = uniqueTargets.length;
  if (total === 0) {
    return results;
  }

  let nextIndex = 0;
  let completed = 0;

  async function worker() {
    while (nextIndex < total) {
      if (signal?.aborted) {
        return;
      }
      const current = uniqueTargets[nextIndex++];
      const mappedAddresses = baseToAddresses.get(current.baseAccount) ?? [
        current.representative,
      ];

      try {
        const status = await checkFn(current.representative, network, {
          signal,
          forceRefresh,
        });
        for (const addr of mappedAddresses) {
          results.set(addr, addr === status.address ? status : { ...status, address: addr });
        }
      } catch (err) {
        if (signal?.aborted) {
          return;
        }
        const error = err instanceof Error ? err : new Error("Recipient check failed");
        for (const addr of mappedAddresses) {
          results.set(addr, error);
        }
      } finally {
        completed += 1;
        onProgress?.(completed, total);
      }
    }
  }

  const workerCount = Math.min(limit, total);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results;
}
