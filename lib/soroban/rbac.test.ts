import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptOwnership,
  bulkGrant,
  bulkRevoke,
  clearRbacRoleCache,
  getRoles,
  grantRole,
  loadCachedOnChainRole,
  loadOnChainRole,
  RBAC_ROLE_CACHE_TTL_MS,
  RBAC_ROLES,
  revokeRole,
  transferOwnership,
  type ContractRole,
} from "./rbac";
import {
  addressFromScVal,
  decodeScVal,
  decodeScValBase64,
  encodeScValAddress,
  encodeStrKey,
  roleFromScVal,
  rolesFromScVal,
  type ScVal,
} from "./scval";

const rpcMocks = vi.hoisted(() => ({
  readContract: vi.fn(),
  invokeContract: vi.fn(),
}));

vi.mock("@/lib/soroban/rpc", () => ({
  readContract: rpcMocks.readContract,
  invokeContract: rpcMocks.invokeContract,
}));

function accountAddress(seed: number): string {
  const bytes = new Uint8Array(32).fill(seed);
  return encodeStrKey(48, bytes);
}

function contractAddress(seed: number): string {
  const bytes = new Uint8Array(32).fill(seed);
  return encodeStrKey(16, bytes);
}

function roleScVal(role: ContractRole): ScVal {
  return { type: "vec", value: [{ type: "symbol", value: role }] };
}

function rolesScVal(roles: ContractRole[]): ScVal {
  return { type: "vec", value: roles.map(roleScVal) };
}

const CALLER = accountAddress(1);
const TARGET = accountAddress(2);
const OWNER = accountAddress(3);
const CONTRACT_ID = contractAddress(9);
const OWNER_SCVAL = decodeScVal(encodeScValAddress(OWNER));

describe("lib/soroban/rbac bindings", () => {
  beforeEach(() => {
    rpcMocks.readContract.mockReset();
    rpcMocks.invokeContract.mockReset();
    rpcMocks.invokeContract.mockResolvedValue({
      hash: "abc123",
      status: "SUCCESS",
    });
  });

  afterEach(() => {
    clearRbacRoleCache();
    vi.clearAllTimers();
  });

  it("exposes all four contract Role enum variants", () => {
    expect([...RBAC_ROLES]).toEqual([
      "Admin",
      "Employer",
      "Employee",
      "Arbiter",
    ]);
  });

  it("getRoles encodes the address and decodes every contract Role value", async () => {
    for (const role of RBAC_ROLES) {
      rpcMocks.readContract.mockResolvedValueOnce(rolesScVal([role]));
      const result = await getRoles(TARGET, {
        contractId: CONTRACT_ID,
        networkId: "testnet",
      });
      expect(result).toEqual([role]);

      const call = rpcMocks.readContract.mock.calls.at(-1)?.[0] as {
        functionName: string;
        args: string[];
        contractId: string;
        networkId: string;
      };
      expect(call.functionName).toBe("get_roles");
      expect(call.contractId).toBe(CONTRACT_ID);
      expect(call.networkId).toBe("testnet");
      expect(call.args).toHaveLength(1);
      expect(addressFromScVal(decodeScValBase64(call.args[0]))).toBe(TARGET);
    }
  });

  it("loadOnChainRole resolves Owner for owner() and maps every Role enum", async () => {
    rpcMocks.readContract.mockImplementation(async (params: {
      functionName: string;
    }) => {
      if (params.functionName === "owner") {
        return OWNER_SCVAL;
      }
      if (params.functionName === "get_roles") {
        return rolesScVal(["Employee"]);
      }
      throw new Error(`Unexpected method ${params.functionName}`);
    });

    const ownerResult = await loadOnChainRole({
      address: OWNER,
      networkId: "testnet",
      contractId: CONTRACT_ID,
    });
    expect(ownerResult.role).toBe("Owner");
    expect(ownerResult.isOwner).toBe(true);
    expect(ownerResult.owner).toBe(OWNER);

    const expectedByRole: Record<ContractRole, string> = {
      Admin: "Admin",
      Employer: "Finance",
      Employee: "Viewer",
      Arbiter: "Viewer",
    };
    for (const role of RBAC_ROLES) {
      rpcMocks.readContract.mockImplementation(async (params: {
        functionName: string;
      }) => {
        if (params.functionName === "owner") {
          return OWNER_SCVAL;
        }
        if (params.functionName === "get_roles") {
          return rolesScVal([role]);
        }
        throw new Error(`Unexpected method ${params.functionName}`);
      });

      const result = await loadOnChainRole({
        address: TARGET,
        networkId: "testnet",
        contractId: CONTRACT_ID,
      });
      expect(result.role).toBe(expectedByRole[role]);
      expect(result.isOwner).toBe(false);
    }
  });

  it("loadOnChainRole falls back to Viewer when no roles are assigned", async () => {
    rpcMocks.readContract.mockImplementation(async (params: {
      functionName: string;
    }) => {
      if (params.functionName === "owner") {
        return OWNER_SCVAL;
      }
      if (params.functionName === "get_roles") {
        return rolesScVal([]);
      }
      throw new Error(`Unexpected method ${params.functionName}`);
    });

    const result = await loadOnChainRole({
      address: TARGET,
      networkId: "testnet",
      contractId: CONTRACT_ID,
    });
    expect(result).toMatchObject({
      role: "Viewer",
      contractRoles: [],
      owner: OWNER,
      isOwner: false,
    });
  });

  it("grantRole and revokeRole call the contract with encoded args", async () => {
    await grantRole(CALLER, TARGET, "Admin", {
      contractId: CONTRACT_ID,
      networkId: "testnet",
      rpcUrl: "https://rpc.example",
    });
    let call = rpcMocks.invokeContract.mock.calls.at(-1)?.[0] as {
      functionName: string;
      args: string[];
      caller: string;
      contractId: string;
      networkId: string;
      rpcUrl: string;
    };
    expect(call.functionName).toBe("grant_role");
    expect(call.caller).toBe(CALLER);
    expect(call.contractId).toBe(CONTRACT_ID);
    expect(call.networkId).toBe("testnet");
    expect(call.rpcUrl).toBe("https://rpc.example");
    expect(call.args).toHaveLength(3);
    expect(addressFromScVal(decodeScValBase64(call.args[0]))).toBe(CALLER);
    expect(addressFromScVal(decodeScValBase64(call.args[1]))).toBe(TARGET);
    expect(roleFromScVal(decodeScValBase64(call.args[2]))).toBe("Admin");

    await revokeRole(CALLER, TARGET, "Employer", {
      contractId: CONTRACT_ID,
      networkId: "testnet",
    });
    call = rpcMocks.invokeContract.mock.calls.at(-1)?.[0] as typeof call;
    expect(call.functionName).toBe("revoke_role");
    expect(call.args).toHaveLength(3);
    expect(addressFromScVal(decodeScValBase64(call.args[1]))).toBe(TARGET);
    expect(roleFromScVal(decodeScValBase64(call.args[2]))).toBe("Employer");
  });

  it("bulkGrant and bulkRevoke encode Vec<Role> args", async () => {
    await bulkGrant(CALLER, TARGET, ["Admin", "Employer"], {
      contractId: CONTRACT_ID,
      networkId: "testnet",
    });
    let call = rpcMocks.invokeContract.mock.calls.at(-1)?.[0] as {
      functionName: string;
      args: string[];
      caller: string;
    };
    expect(call.functionName).toBe("bulk_grant");
    expect(call.caller).toBe(CALLER);
    expect(addressFromScVal(decodeScValBase64(call.args[0]))).toBe(CALLER);
    expect(addressFromScVal(decodeScValBase64(call.args[1]))).toBe(TARGET);
    expect(rolesFromScVal(decodeScValBase64(call.args[2]))).toEqual([
      "Admin",
      "Employer",
    ]);

    await bulkRevoke(CALLER, TARGET, ["Employee", "Arbiter"], {
      contractId: CONTRACT_ID,
      networkId: "testnet",
    });
    call = rpcMocks.invokeContract.mock.calls.at(-1)?.[0] as typeof call;
    expect(call.functionName).toBe("bulk_revoke");
    expect(rolesFromScVal(decodeScValBase64(call.args[2]))).toEqual([
      "Employee",
      "Arbiter",
    ]);
  });

  it("transferOwnership and acceptOwnership call the contract with expected args", async () => {
    await transferOwnership(CALLER, OWNER, {
      contractId: CONTRACT_ID,
      networkId: "testnet",
    });
    let call = rpcMocks.invokeContract.mock.calls.at(-1)?.[0] as {
      functionName: string;
      args: string[];
      caller: string;
    };
    expect(call.functionName).toBe("transfer_ownership");
    expect(call.caller).toBe(CALLER);
    expect(call.args).toHaveLength(2);
    expect(addressFromScVal(decodeScValBase64(call.args[0]))).toBe(CALLER);
    expect(addressFromScVal(decodeScValBase64(call.args[1]))).toBe(OWNER);

    await acceptOwnership(OWNER, {
      contractId: CONTRACT_ID,
      networkId: "testnet",
    });
    call = rpcMocks.invokeContract.mock.calls.at(-1)?.[0] as typeof call;
    expect(call.functionName).toBe("accept_ownership");
    expect(call.caller).toBe(OWNER);
    expect(call.args).toHaveLength(1);
    expect(addressFromScVal(decodeScValBase64(call.args[0]))).toBe(OWNER);
  });

  it("caches roles per account scope with a short TTL", async () => {
    rpcMocks.readContract.mockImplementation(async (params: {
      functionName: string;
    }) => {
      if (params.functionName === "owner") {
        return OWNER_SCVAL;
      }
      return rolesScVal(["Employer"]);
    });

    const first = await loadCachedOnChainRole({
      address: TARGET,
      networkId: "testnet",
      contractId: CONTRACT_ID,
      now: 1_000,
    });
    expect(first.role).toBe("Finance");
    const callsAfterFirst = rpcMocks.readContract.mock.calls.length;

    const cached = await loadCachedOnChainRole({
      address: TARGET,
      networkId: "testnet",
      contractId: CONTRACT_ID,
      now: 1_000 + RBAC_ROLE_CACHE_TTL_MS - 1,
    });
    expect(cached).toEqual(first);
    expect(rpcMocks.readContract.mock.calls.length).toBe(callsAfterFirst);

    // Expired entry refetches.
    await loadCachedOnChainRole({
      address: TARGET,
      networkId: "testnet",
      contractId: CONTRACT_ID,
      now: 1_000 + RBAC_ROLE_CACHE_TTL_MS,
    });
    expect(rpcMocks.readContract.mock.calls.length).toBeGreaterThan(
      callsAfterFirst,
    );

    // A different account scope does not reuse the first account's entry.
    const callsBeforeOtherScope = rpcMocks.readContract.mock.calls.length;
    await loadCachedOnChainRole({
      address: CALLER,
      networkId: "testnet",
      contractId: CONTRACT_ID,
      now: 1_000,
    });
    expect(rpcMocks.readContract.mock.calls.length).toBeGreaterThan(
      callsBeforeOtherScope,
    );
  });
});
