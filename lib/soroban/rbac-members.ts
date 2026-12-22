/**
 * On-chain RBAC member discovery from contract events.
 *
 * The `rbac` contract publishes:
 * - `("RBAC", "init")`        value = owner address
 * - `("RBAC", "grant")`       value = (target, role)
 * - `("RBAC", "revoke")`      value = (target, role)
 * - `("RBAC", "renounce")`    value = (caller, role)
 * - `("RBAC", "propose")`     value = new_owner address
 * - `("RBAC", "owner")`       value = (previous_owner, new_owner)
 *
 * RPC retention limit
 * -------------------
 * Public Soroban RPC nodes only retain contract events for a limited window
 * (currently ~7 days of ledgers) and cap each `getEvents` query at 10,000
 * events / 1,000 events per page. We therefore scan back at most
 * `RBAC_EVENT_LOOKBACK_LEDGERS` (~7 days at 5s ledgers) and page with the RPC
 * cursor. Members granted before that window — and mutations made through
 * `bulk_grant` / `bulk_revoke`, which emit **no** events on-chain — cannot be
 * reconstructed from event history alone; after a bulk mutation the UI
 * reconciles the affected address optimistically and the ownership/current
 * role queries read live contract state.
 */

import { resolveOnChainTeamRole } from "@/lib/permissions";
import { getOwner, isContractRole, type ContractRole } from "@/lib/soroban/rbac";
import {
  getEvents,
  getLatestLedger,
  type RawSorobanEvent,
} from "@/lib/soroban/rpc";
import {
  addressFromScVal,
  decodeScValBase64,
  roleFromScVal,
  type ScVal,
} from "@/lib/soroban/scval";
import type { TeamRole } from "@/types/team";

export const SOROBAN_EVENT_RETENTION_DAYS = 7;
export const SOROBAN_LEDGER_CLOSE_SECONDS = 5;
export const RBAC_EVENT_LOOKBACK_LEDGERS = Math.floor(
  (SOROBAN_EVENT_RETENTION_DAYS * 24 * 60 * 60) / SOROBAN_LEDGER_CLOSE_SECONDS,
);
export const RBAC_EVENTS_PAGE_LIMIT = 1000;
export const RBAC_EVENT_MAX_PAGES = 20;

export interface OnChainTeamMember {
  id: string;
  address: string;
  roles: ContractRole[];
  role: TeamRole;
  isOwner: boolean;
  joinedAt: string;
}

export interface RbacMembersSnapshot {
  members: OnChainTeamMember[];
  owner: string | null;
  pendingOwner: string | null;
  scannedFromLedger: number;
  latestLedger: number;
  truncated: boolean;
}

export type RbacEventKind =
  | "init"
  | "grant"
  | "revoke"
  | "renounce"
  | "propose"
  | "owner";

export interface ParsedRbacEvent {
  kind: RbacEventKind;
  ledger: number;
  closedAt: string;
  target: string | null;
  role: ContractRole | null;
  oldOwner: string | null;
  newOwner: string | null;
}

function collectAddresses(value: ScVal, out: string[]): void {
  if (value.type === "address") {
    const address = addressFromScVal(value);
    if (address) out.push(address);
    return;
  }
  if (value.type === "vec") {
    for (const item of value.value) collectAddresses(item, out);
    return;
  }
  if (value.type === "map") {
    for (const [key, item] of value.value) {
      collectAddresses(key, out);
      collectAddresses(item, out);
    }
  }
}

function collectRoles(value: ScVal, out: ContractRole[]): void {
  const role = roleFromScVal(value);
  if (role) {
    if (isContractRole(role)) out.push(role);
    // A Role enum is Vec([Symbol]); don't recurse again after matching it.
    if (value.type === "vec" && value.value.length === 1) return;
  }
  if (value.type === "vec") {
    for (const item of value.value) collectRoles(item, out);
  }
  if (value.type === "map") {
    for (const [, item] of value.value) collectRoles(item, out);
  }
}

function decodeTopic(topic: string): ScVal | null {
  try {
    return decodeScValBase64(topic);
  } catch {
    return null;
  }
}

export function parseRbacEvent(
  raw: RawSorobanEvent,
): ParsedRbacEvent | null {
  if (!raw || !raw.value) return null;

  const topicSymbols = (raw.topic ?? [])
    .map((topic) => decodeTopic(topic))
    .filter((value): value is ScVal => value !== null)
    .map((value) =>
      value.type === "symbol" || value.type === "string" ? value.value : null,
    )
    .filter((value): value is string => value !== null);

  const rbacIndex = topicSymbols.indexOf("RBAC");
  const kindRaw =
    rbacIndex >= 0 ? topicSymbols[rbacIndex + 1] : topicSymbols[0];
  if (!kindRaw) return null;
  const kind = kindRaw.toLowerCase();
  if (
    kind !== "init" &&
    kind !== "grant" &&
    kind !== "revoke" &&
    kind !== "renounce" &&
    kind !== "propose" &&
    kind !== "owner"
  ) {
    return null;
  }

  let value: ScVal;
  try {
    value = decodeScValBase64(raw.value);
  } catch {
    return null;
  }

  const addresses: string[] = [];
  collectAddresses(value, addresses);
  const roles: ContractRole[] = [];
  collectRoles(value, roles);

  if (kind === "owner") {
    return {
      kind,
      ledger: raw.ledger ?? 0,
      closedAt: raw.ledgerClosedAt ?? "",
      target: null,
      role: null,
      oldOwner: addresses[0] ?? null,
      newOwner: addresses[1] ?? null,
    };
  }

  return {
    kind,
    ledger: raw.ledger ?? 0,
    closedAt: raw.ledgerClosedAt ?? "",
    target: addresses[0] ?? null,
    role: roles[0] ?? null,
    oldOwner: null,
    newOwner: null,
  };
}

function sortRawEvents(events: readonly RawSorobanEvent[]): RawSorobanEvent[] {
  return [...events].sort((a, b) => {
    const ledgerDiff = (a.ledger ?? 0) - (b.ledger ?? 0);
    if (ledgerDiff !== 0) return ledgerDiff;
    return (a.pagingToken ?? a.id ?? "").localeCompare(
      b.pagingToken ?? b.id ?? "",
    );
  });
}

function toMember(
  address: string,
  roles: Set<ContractRole>,
  owner: string | null,
  joinedAt: string,
): OnChainTeamMember {
  const sortedRoles = [...roles].sort();
  return {
    id: address,
    address,
    roles: sortedRoles,
    role: resolveOnChainTeamRole({ roles: sortedRoles, owner, address }),
    isOwner: owner === address,
    joinedAt,
  };
}

export function parseRbacEvents(
  rawEvents: readonly RawSorobanEvent[],
  options: { owner?: string | null } = {},
): {
  members: OnChainTeamMember[];
  owner: string | null;
  pendingOwner: string | null;
} {
  const rolesByAddress = new Map<string, Set<ContractRole>>();
  const joinedAt = new Map<string, string>();
  let owner: string | null = options.owner ?? null;
  let pendingOwner: string | null = null;

  const ensure = (address: string): Set<ContractRole> => {
    let set = rolesByAddress.get(address);
    if (!set) {
      set = new Set<ContractRole>();
      rolesByAddress.set(address, set);
    }
    return set;
  };
  const addRole = (address: string, role: ContractRole) => {
    ensure(address).add(role);
  };
  const removeRole = (address: string, role: ContractRole) => {
    ensure(address).delete(role);
  };

  for (const raw of sortRawEvents(rawEvents)) {
    const event = parseRbacEvent(raw);
    if (!event) continue;
    const closedAt = event.closedAt || "Unknown";

    switch (event.kind) {
      case "init": {
        if (event.target) {
          owner = event.target;
          addRole(owner, "Admin");
          joinedAt.set(owner, closedAt);
        }
        break;
      }
      case "grant": {
        if (event.target && event.role) {
          addRole(event.target, event.role);
          if (!joinedAt.has(event.target)) {
            joinedAt.set(event.target, closedAt);
          }
        }
        break;
      }
      case "revoke":
      case "renounce": {
        if (event.target && event.role) {
          removeRole(event.target, event.role);
        }
        break;
      }
      case "propose": {
        pendingOwner = event.target;
        break;
      }
      case "owner": {
        if (event.oldOwner) removeRole(event.oldOwner, "Admin");
        if (event.newOwner) {
          owner = event.newOwner;
          addRole(event.newOwner, "Admin");
          if (!joinedAt.has(event.newOwner)) {
            joinedAt.set(event.newOwner, closedAt);
          }
        }
        pendingOwner = null;
        break;
      }
    }
  }

  // owner() is the authoritative current owner; make sure they appear with
  // Admin even if the initial event predates the RPC retention window.
  if (owner) {
    addRole(owner, "Admin");
    if (!joinedAt.has(owner)) joinedAt.set(owner, "Unknown");
  }

  const members: OnChainTeamMember[] = [];
  for (const [address, roles] of rolesByAddress.entries()) {
    if (roles.size === 0 && address !== owner) continue;
    members.push(
      toMember(address, roles, owner, joinedAt.get(address) ?? "Unknown"),
    );
  }

  members.sort((a, b) => {
    if (a.isOwner && !b.isOwner) return -1;
    if (!a.isOwner && b.isOwner) return 1;
    return a.address.localeCompare(b.address);
  });

  return { members, owner, pendingOwner };
}

export interface ScanRbacMembersParams {
  contractId: string;
  networkId?: string;
  rpcUrl?: string;
  startLedger?: number;
  sourceAddress?: string;
}

export async function scanRbacMembers(
  params: ScanRbacMembersParams,
): Promise<RbacMembersSnapshot> {
  const networkId = params.networkId ?? "stellar";

  const [owner, latestLedger] = await Promise.all([
    getOwner({
      contractId: params.contractId,
      networkId,
      rpcUrl: params.rpcUrl,
      sourceAddress: params.sourceAddress,
    }),
    getLatestLedger(params.rpcUrl, networkId),
  ]);

  const startLedger =
    params.startLedger ??
    Math.max(1, latestLedger - RBAC_EVENT_LOOKBACK_LEDGERS);

  const rawEvents: RawSorobanEvent[] = [];
  let cursor: string | undefined;
  let truncated = false;

  for (let page = 0; page < RBAC_EVENT_MAX_PAGES; page += 1) {
    const response = await getEvents({
      contractId: params.contractId,
      startLedger: cursor ? undefined : startLedger,
      cursor,
      limit: RBAC_EVENTS_PAGE_LIMIT,
      networkId,
      rpcUrl: params.rpcUrl,
    });
    rawEvents.push(...response.events);

    if (response.events.length === 0) break;
    if (!response.cursor || response.cursor === cursor) break;
    cursor = response.cursor;

    if (page === RBAC_EVENT_MAX_PAGES - 1) {
      truncated = true;
      break;
    }
    if (response.events.length < RBAC_EVENTS_PAGE_LIMIT) break;
  }

  const parsed = parseRbacEvents(rawEvents, { owner });
  return {
    ...parsed,
    scannedFromLedger: startLedger,
    latestLedger,
    truncated,
  };
}

export interface ApplyRoleMutationParams {
  members: readonly OnChainTeamMember[];
  owner: string | null;
  address: string;
  grant?: readonly ContractRole[];
  revoke?: readonly ContractRole[];
  joinedAt?: string;
}

/**
 * Reconciles a member's roles after a `bulk_grant` / `bulk_revoke` call (those
 * contract entrypoints emit no events, so the event scan cannot see them until
 * a later manual role query).
 */
export function applyRoleMutation({
  members,
  owner,
  address,
  grant = [],
  revoke = [],
  joinedAt = "Just now",
}: ApplyRoleMutationParams): OnChainTeamMember[] {
  const existing = members.find((member) => member.address === address);
  const roles = new Set<ContractRole>(existing?.roles ?? []);
  for (const role of grant) roles.add(role);
  for (const role of revoke) roles.delete(role);

  // The contract owner always retains Admin.
  if (owner && address === owner) roles.add("Admin");

  const nextMembers = members.filter((member) => member.address !== address);
  if (roles.size > 0 || address === owner) {
    nextMembers.push(
      toMember(
        address,
        roles,
        owner,
        existing?.joinedAt ?? joinedAt,
      ),
    );
  }

  nextMembers.sort((a, b) => {
    if (a.isOwner && !b.isOwner) return -1;
    if (!a.isOwner && b.isOwner) return 1;
    return a.address.localeCompare(b.address);
  });
  return nextMembers;
}
