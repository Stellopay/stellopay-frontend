/**
 * On-chain RBAC contract bindings.
 *
 * Mirrors `onchain/contracts/rbac/src/lib.rs` (`Role::Admin`, `Employer`,
 * `Employee`, `Arbiter`) and exposes:
 *
 * - read helpers: `getOwner`, `getRoles`, `hasRole`
 * - write helpers: `grantRole`, `revokeRole`, `bulkGrant`, `bulkRevoke`,
 *   `transferOwnership`, `acceptOwnership`
 * - a short-TTL role cache keyed by `createAccountScope(networkId, address)`
 *
 * The cache is intentionally scoped to the active wallet + network so switching
 * accounts or chains cannot surface a previous account's role.
 */

import { createAccountScope } from "@/lib/realtime-registry";
import { getRbacContractId, getSorobanRpcUrl } from "@/lib/soroban/config";
import { invokeContract, readContract } from "@/lib/soroban/rpc";
import {
  addressFromScVal,
  boolFromScVal,
  encodeRolesScValBase64,
  encodeScValAddressBase64,
  encodeRoleScValBase64,
  rolesFromScVal,
} from "@/lib/soroban/scval";
import { resolveOnChainTeamRole } from "@/lib/permissions";
import type { TeamRole } from "@/types/team";

export const RBAC_ROLES = ["Admin", "Employer", "Employee", "Arbiter"] as const;

export type ContractRole = (typeof RBAC_ROLES)[number];
/** Alias matching the contract's `Role` enum name. */
export type Role = ContractRole;

export function isContractRole(value: unknown): value is ContractRole {
  return (
    typeof value === "string" &&
    (RBAC_ROLES as readonly string[]).includes(value)
  );
}

export class RbacNotConfiguredError extends Error {
  readonly code = "RBAC_NOT_CONFIGURED";

  constructor(networkId: string) {
    super(`No RBAC contract is configured for network "${networkId}".`);
    this.name = "RbacNotConfiguredError";
  }
}

export interface RbacQueryOptions {
  /** Explicit contract id; `undefined` resolves from network env config. */
  contractId?: string | null;
  networkId?: string;
  rpcUrl?: string;
  sourceAddress?: string;
}

export interface RbacInvokeOptions extends RbacQueryOptions {
  caller: string;
  signTransaction?: (
    transactionXdr: string,
    networkPassphrase: string,
    address?: string,
  ) => Promise<string>;
}

interface ResolvedRbacContract {
  contractId: string;
  networkId: string;
  rpcUrl: string;
}

export function resolveRbacContract(
  options: RbacQueryOptions = {},
): ResolvedRbacContract {
  const networkId = options.networkId ?? "stellar";
  const contractId =
    options.contractId === undefined
      ? getRbacContractId(networkId)
      : options.contractId;
  if (!contractId) {
    throw new RbacNotConfiguredError(networkId);
  }
  return {
    contractId,
    networkId,
    rpcUrl: options.rpcUrl ?? getSorobanRpcUrl(networkId),
  };
}

export async function getOwner(
  options: RbacQueryOptions = {},
): Promise<string> {
  const resolved = resolveRbacContract(options);
  const retval = await readContract({
    contractId: resolved.contractId,
    functionName: "owner",
    args: [],
    sourceAddress: options.sourceAddress,
    networkId: resolved.networkId,
    rpcUrl: resolved.rpcUrl,
  });
  const owner = addressFromScVal(retval);
  if (!owner) {
    throw new Error("RBAC owner() returned a non-address value.");
  }
  return owner;
}

export async function getRoles(
  address: string,
  options: RbacQueryOptions = {},
): Promise<ContractRole[]> {
  const resolved = resolveRbacContract(options);
  const retval = await readContract({
    contractId: resolved.contractId,
    functionName: "get_roles",
    args: [encodeScValAddressBase64(address)],
    sourceAddress: options.sourceAddress ?? address,
    networkId: resolved.networkId,
    rpcUrl: resolved.rpcUrl,
  });
  return rolesFromScVal(retval).filter(isContractRole);
}

export async function hasRole(
  address: string,
  role: ContractRole,
  options: RbacQueryOptions = {},
): Promise<boolean> {
  const resolved = resolveRbacContract(options);
  const retval = await readContract({
    contractId: resolved.contractId,
    functionName: "has_role",
    args: [
      encodeScValAddressBase64(address),
      encodeRoleScValBase64(role),
    ],
    sourceAddress: options.sourceAddress ?? address,
    networkId: resolved.networkId,
    rpcUrl: resolved.rpcUrl,
  });
  return boolFromScVal(retval);
}

async function invokeRbac(
  functionName: string,
  args: string[],
  options: RbacInvokeOptions,
) {
  const resolved = resolveRbacContract(options);
  return invokeContract({
    contractId: resolved.contractId,
    functionName,
    args,
    sourceAddress: options.sourceAddress ?? options.caller,
    networkId: resolved.networkId,
    rpcUrl: resolved.rpcUrl,
    caller: options.caller,
    signTransaction: options.signTransaction,
  });
}

export async function grantRole(
  caller: string,
  target: string,
  role: ContractRole,
  options: Omit<RbacInvokeOptions, "caller"> = {},
) {
  return invokeRbac(
    "grant_role",
    [
      encodeScValAddressBase64(caller),
      encodeScValAddressBase64(target),
      encodeRoleScValBase64(role),
    ],
    { ...options, caller },
  );
}

export async function revokeRole(
  caller: string,
  target: string,
  role: ContractRole,
  options: Omit<RbacInvokeOptions, "caller"> = {},
) {
  return invokeRbac(
    "revoke_role",
    [
      encodeScValAddressBase64(caller),
      encodeScValAddressBase64(target),
      encodeRoleScValBase64(role),
    ],
    { ...options, caller },
  );
}

export async function bulkGrant(
  caller: string,
  target: string,
  roles: readonly ContractRole[],
  options: Omit<RbacInvokeOptions, "caller"> = {},
) {
  return invokeRbac(
    "bulk_grant",
    [
      encodeScValAddressBase64(caller),
      encodeScValAddressBase64(target),
      encodeRolesScValBase64(roles),
    ],
    { ...options, caller },
  );
}

export async function bulkRevoke(
  caller: string,
  target: string,
  roles: readonly ContractRole[],
  options: Omit<RbacInvokeOptions, "caller"> = {},
) {
  return invokeRbac(
    "bulk_revoke",
    [
      encodeScValAddressBase64(caller),
      encodeScValAddressBase64(target),
      encodeRolesScValBase64(roles),
    ],
    { ...options, caller },
  );
}

export async function transferOwnership(
  caller: string,
  newOwner: string,
  options: Omit<RbacInvokeOptions, "caller"> = {},
) {
  return invokeRbac(
    "transfer_ownership",
    [encodeScValAddressBase64(caller), encodeScValAddressBase64(newOwner)],
    { ...options, caller },
  );
}

export async function acceptOwnership(
  caller: string,
  options: Omit<RbacInvokeOptions, "caller"> = {},
) {
  return invokeRbac("accept_ownership", [encodeScValAddressBase64(caller)], {
    ...options,
    caller,
  });
}

export interface OnChainRoleResult {
  role: TeamRole;
  contractRoles: ContractRole[];
  owner: string | null;
  isOwner: boolean;
}

export interface LoadOnChainRoleParams {
  address: string;
  networkId: string;
  contractId?: string | null;
  rpcUrl?: string;
  sourceAddress?: string;
}

/**
 * Resolves the connected address's app role from the chain: loads `owner()`
 * and `get_roles(address)`, then applies the mapping documented in
 * `lib/permissions.ts`.
 */
export async function loadOnChainRole(
  params: LoadOnChainRoleParams,
): Promise<OnChainRoleResult> {
  const contractId =
    params.contractId === undefined
      ? getRbacContractId(params.networkId)
      : params.contractId;
  if (!contractId) {
    throw new RbacNotConfiguredError(params.networkId);
  }

  const queryOptions: RbacQueryOptions = {
    contractId,
    networkId: params.networkId,
    rpcUrl: params.rpcUrl,
    sourceAddress: params.sourceAddress ?? params.address,
  };

  const [contractRoles, owner] = await Promise.all([
    getRoles(params.address, queryOptions),
    getOwner(queryOptions),
  ]);

  return {
    role: resolveOnChainTeamRole({
      roles: contractRoles,
      owner,
      address: params.address,
    }),
    contractRoles,
    owner,
    isOwner: owner === params.address,
  };
}

// ---------------------------------------------------------------------------
// Short-TTL role cache keyed by createAccountScope(networkId, address)
// ---------------------------------------------------------------------------

export const RBAC_ROLE_CACHE_TTL_MS = 30_000;

interface RbacCacheEntry {
  contractId: string;
  result: OnChainRoleResult;
  fetchedAt: number;
}

const roleCache = new Map<string, RbacCacheEntry>();

export function getCachedRbacRole(
  networkId: string,
  address: string | null,
  contractId?: string | null,
  now: number = Date.now(),
): OnChainRoleResult | null {
  const key = createAccountScope(networkId, address);
  if (!key) return null;
  const entry = roleCache.get(key);
  if (!entry) return null;
  if (contractId && entry.contractId !== contractId) return null;
  if (now - entry.fetchedAt >= RBAC_ROLE_CACHE_TTL_MS) return null;
  return entry.result;
}

export function setCachedRbacRole(
  networkId: string,
  address: string | null,
  contractId: string,
  result: OnChainRoleResult,
  now: number = Date.now(),
): void {
  const key = createAccountScope(networkId, address);
  if (!key) return;
  roleCache.set(key, { contractId, result, fetchedAt: now });
}

export function clearRbacRoleCache(): void {
  roleCache.clear();
}

export interface LoadCachedOnChainRoleParams extends LoadOnChainRoleParams {
  contractId: string;
  force?: boolean;
  now?: number;
}

export async function loadCachedOnChainRole(
  params: LoadCachedOnChainRoleParams,
): Promise<OnChainRoleResult> {
  if (!params.force) {
    const cached = getCachedRbacRole(
      params.networkId,
      params.address,
      params.contractId,
      params.now,
    );
    if (cached) return cached;
  }

  const result = await loadOnChainRole(params);
  setCachedRbacRole(
    params.networkId,
    params.address,
    params.contractId,
    result,
    params.now ?? Date.now(),
  );
  return result;
}

/**
 * Role for a configured RBAC contract when no wallet is connected: least
 * privilege (Viewer), never the local Owner fallback.
 */
export function resolveNoWalletRole(): OnChainRoleResult {
  return {
    role: resolveOnChainTeamRole({ roles: [], owner: null, address: null }),
    contractRoles: [],
    owner: null,
    isOwner: false,
  };
}
