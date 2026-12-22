"use client";

import React, {
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  can as checkCan,
  getPermissionActionState,
} from "@/lib/permissions";
import { getRbacContractId } from "@/lib/soroban/config";
import {
  getCachedRbacRole,
  loadCachedOnChainRole,
  resolveNoWalletRole,
  type OnChainRoleResult,
} from "@/lib/soroban/rbac";
import { useOptionalWallet } from "@/context/wallet-context";
import type {
  Permission,
  PermissionActionState,
  TeamRole,
} from "@/types/team";

export type RoleSource = "local" | "onchain";

export interface PermissionsContextValue {
  role: TeamRole;
  setRole: (nextRole: TeamRole) => void;
  can: (permission: Permission) => boolean;
  getActionState: (permission: Permission) => PermissionActionState;
  /** True while on-chain role resolution is in flight. */
  isLoading: boolean;
  /** Whether permissions are backed by a configured on-chain RBAC contract. */
  isOnChain: boolean;
  roleSource: RoleSource;
  roleError: string | null;
  address: string | null;
  networkId: string;
  rbacContractId: string | null;
  refreshRole: () => void;
}

const DEFAULT_ROLE: TeamRole = "Owner";

const PermissionsContext = createContext<PermissionsContextValue | undefined>(
  undefined,
);

export interface PermissionsProviderProps {
  children: ReactNode;
  initialRole?: TeamRole;
  role?: TeamRole;
  onRoleChange?: (nextRole: TeamRole) => void;
  /**
   * Optional wallet/network overrides (primarily for tests and server-rendered
   * previews). When omitted the provider reads the active wallet context.
   */
  address?: string | null;
  networkId?: string;
  /**
   * Explicit RBAC contract id override. `undefined` resolves from network env
   * config; `null` forces local-role mode.
   */
  rbacContractId?: string | null;
}

type OnChainRoleState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; result: OnChainRoleResult }
  | { status: "error"; error: string };

export function PermissionsProvider({
  children,
  initialRole = DEFAULT_ROLE,
  role: controlledRole,
  onRoleChange,
  address: addressProp,
  networkId: networkIdProp,
  rbacContractId: rbacContractIdProp,
}: PermissionsProviderProps) {
  const wallet = useOptionalWallet();
  const [internalRole, setInternalRole] = useState<TeamRole>(
    controlledRole ?? initialRole,
  );
  const [refreshTick, setRefreshTick] = useState(0);

  const resolvedAddress =
    addressProp !== undefined ? addressProp : (wallet?.address ?? null);
  const resolvedNetworkId =
    networkIdProp ?? wallet?.network?.id ?? "stellar";
  const resolvedContractId = (() => {
    if (rbacContractIdProp !== undefined) {
      const trimmed = rbacContractIdProp?.trim();
      return trimmed ? trimmed : null;
    }
    return getRbacContractId(resolvedNetworkId);
  })();
  const isOnChain = Boolean(resolvedContractId);

  const buildInitialState = useCallback(
    (): OnChainRoleState => {
      if (!isOnChain) return { status: "idle" };
      if (!resolvedAddress) {
        return { status: "ready", result: resolveNoWalletRole() };
      }
      const cached = getCachedRbacRole(
        resolvedNetworkId,
        resolvedAddress,
        resolvedContractId,
      );
      return cached
        ? { status: "ready", result: cached }
        : { status: "loading" };
    },
    [
      isOnChain,
      resolvedAddress,
      resolvedNetworkId,
      resolvedContractId,
    ],
  );

  const [onChainState, setOnChainState] =
    useState<OnChainRoleState>(buildInitialState);

  // Reset synchronously when the account/network/contract scope changes so the
  // UI never flashes the previous account's role while the new fetch starts.
  const requestKey = isOnChain
    ? `${resolvedNetworkId}:${resolvedAddress ?? ""}:${resolvedContractId ?? ""}`
    : null;
  const previousRequestKey = useRef(requestKey);
  if (previousRequestKey.current !== requestKey) {
    previousRequestKey.current = requestKey;
    setOnChainState(buildInitialState());
    setRefreshTick(0);
  }

  const lastEffectiveScope = useRef<string | null>(null);

  useEffect(() => {
    if (!isOnChain || !resolvedContractId) return;
    if (!resolvedAddress) {
      lastEffectiveScope.current = requestKey;
      setOnChainState({ status: "ready", result: resolveNoWalletRole() });
      return;
    }

    // Wallet/network switches always refetch even if an older cache entry for
    // the new scope is still within its TTL; a fresh mount of the same scope
    // can hydrate from the cache synchronously.
    const scopeChanged =
      lastEffectiveScope.current !== null &&
      lastEffectiveScope.current !== requestKey;
    lastEffectiveScope.current = requestKey;

    const force = refreshTick > 0 || scopeChanged;
    if (!force) {
      const cached = getCachedRbacRole(
        resolvedNetworkId,
        resolvedAddress,
        resolvedContractId,
      );
      if (cached) {
        setOnChainState({ status: "ready", result: cached });
        return;
      }
    }

    let cancelled = false;
    setOnChainState({ status: "loading" });

    loadCachedOnChainRole({
      address: resolvedAddress,
      networkId: resolvedNetworkId,
      contractId: resolvedContractId,
      force,
    })
      .then((result) => {
        if (!cancelled) {
          setOnChainState({ status: "ready", result });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setOnChainState({
            status: "error",
            error:
              error instanceof Error
                ? error.message
                : "Failed to load on-chain role.",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    isOnChain,
    resolvedContractId,
    resolvedAddress,
    resolvedNetworkId,
    refreshTick,
    requestKey,
  ]);

  const refreshRole = useCallback(() => {
    setRefreshTick((tick) => tick + 1);
  }, []);

  const localRole = controlledRole ?? internalRole;
  const effectiveRole: TeamRole = isOnChain
    ? onChainState.status === "ready"
      ? onChainState.result.role
      : "Viewer"
    : localRole;

  const isLoading =
    isOnChain &&
    Boolean(resolvedAddress) &&
    (onChainState.status === "loading" || onChainState.status === "idle");
  const roleError =
    isOnChain && onChainState.status === "error"
      ? onChainState.error
      : null;

  const setRole = useCallback(
    (nextRole: TeamRole) => {
      if (controlledRole === undefined) {
        setInternalRole(nextRole);
      }
      onRoleChange?.(nextRole);
    },
    [controlledRole, onRoleChange],
  );

  const can = useCallback(
    (permission: Permission) => {
      if (isOnChain) {
        if (onChainState.status !== "ready") return false;
        return checkCan(onChainState.result.role, permission);
      }
      return checkCan(effectiveRole, permission);
    },
    [isOnChain, onChainState, effectiveRole],
  );

  const getActionState = useCallback(
    (permission: Permission): PermissionActionState => {
      if (isOnChain) {
        if (
          onChainState.status === "loading" ||
          (onChainState.status === "idle" && resolvedAddress)
        ) {
          return {
            enabled: false,
            reason:
              "Loading your role from the on-chain RBAC contract. Permissions are disabled until role resolution completes.",
          };
        }
        if (onChainState.status === "error") {
          return {
            enabled: false,
            reason: `Unable to load your on-chain role (${onChainState.error}). Permissions are disabled until role resolution succeeds.`,
          };
        }
        if (!resolvedAddress) {
          return {
            enabled: false,
            reason:
              "Connect a wallet to resolve your on-chain RBAC role and permissions.",
          };
        }
        return getPermissionActionState(onChainState.result.role, permission);
      }
      return getPermissionActionState(effectiveRole, permission);
    },
    [isOnChain, onChainState, resolvedAddress, effectiveRole],
  );

  const value = useMemo<PermissionsContextValue>(
    () => ({
      role: effectiveRole,
      setRole,
      can,
      getActionState,
      isLoading,
      isOnChain,
      roleSource: isOnChain ? "onchain" : "local",
      roleError,
      address: resolvedAddress,
      networkId: resolvedNetworkId,
      rbacContractId: resolvedContractId,
      refreshRole,
    }),
    [
      effectiveRole,
      setRole,
      can,
      getActionState,
      isLoading,
      isOnChain,
      roleError,
      resolvedAddress,
      resolvedNetworkId,
      resolvedContractId,
      refreshRole,
    ],
  );

  return (
    <PermissionsContext.Provider value={value}>
      {children}
    </PermissionsContext.Provider>
  );
}

/**
 * Access the current user's role and permission helpers.
 * Can optionally take a `permission` argument to also return `allowed` and `actionState`
 * for that specific permission, while always returning `{ role, setRole, can, getActionState }`.
 *
 * When rendered outside an explicit `<PermissionsProvider>`, falls back to a safe
 * default context (Owner role) so standalone section tests work seamlessly.
 */
export function usePermission(permission?: Permission): PermissionsContextValue & {
  allowed: boolean;
  reason: string;
  actionState: PermissionActionState;
} {
  const ctx = useContext(PermissionsContext);

  const fallbackRole: TeamRole = DEFAULT_ROLE;
  const activeRole = ctx?.role ?? fallbackRole;

  const fallbackSetRole = useCallback(() => {
    // no-op when outside provider
  }, []);

  const fallbackRefreshRole = useCallback(() => {
    // no-op when outside provider
  }, []);

  const can = useCallback(
    (perm: Permission) => (ctx ? ctx.can(perm) : checkCan(activeRole, perm)),
    [ctx, activeRole],
  );

  const getActionState = useCallback(
    (perm: Permission) =>
      ctx
        ? ctx.getActionState(perm)
        : getPermissionActionState(activeRole, perm),
    [ctx, activeRole],
  );

  const specificState = useMemo<PermissionActionState>(() => {
    if (!permission) {
      return { enabled: true, reason: "" };
    }
    return getActionState(permission);
  }, [permission, getActionState]);

  return {
    role: activeRole,
    setRole: ctx?.setRole ?? fallbackSetRole,
    can,
    getActionState,
    allowed: specificState.enabled,
    reason: specificState.reason,
    actionState: specificState,
    isLoading: ctx?.isLoading ?? false,
    isOnChain: ctx?.isOnChain ?? false,
    roleSource: ctx?.roleSource ?? "local",
    roleError: ctx?.roleError ?? null,
    address: ctx?.address ?? null,
    networkId: ctx?.networkId ?? "stellar",
    rbacContractId: ctx?.rbacContractId ?? null,
    refreshRole: ctx?.refreshRole ?? fallbackRefreshRole,
  };
}

export type CanMode = "hide" | "disable";

export interface CanProps {
  /** The required permission from `PERMISSIONS`. */
  permission: Permission;
  /**
   * How to handle unauthorized access:
   * - `"hide"` (default unless `disable` is true): renders `fallback` (or `null`)
   * - `"disable"`: disables child control(s) and displays an explanatory reason
   */
  mode?: CanMode;
  /** Shorthand for `mode="disable"`. */
  disable?: boolean;
  /** Optional override for the explanatory reason shown when disabled. */
  reason?: string;
  /** Whether to render the explanatory message inline below a disabled control. Defaults to true when disabled. */
  showReason?: boolean;
  /** Fallback content rendered when `mode="hide"` and permission is denied. */
  fallback?: ReactNode;
  /**
   * Either React nodes or a render-prop receiving `{ allowed, disabled, reason }`.
   */
  children:
    | ReactNode
    | ((state: {
        allowed: boolean;
        disabled: boolean;
        reason: string;
      }) => ReactNode);
}

/**
 * `<Can permission=...>` declarative helper for role-based UI affordances.
 *
 * - In `"hide"` mode (default), hides `children` and renders `fallback` (default `null`)
 *   when the current role lacks `permission`.
 * - In `"disable"` mode (or when `disable` prop is set), keeps primary actions visible
 *   but disables them with an explanatory message (`reason`), consistent with
 *   `WalletActionState.reason`.
 * - While an on-chain role is still loading, `can()` is `false` so `"disable"`
 *   controls render disabled (never momentarily enabled).
 */
export function Can({
  permission,
  mode,
  disable = false,
  reason: customReason,
  showReason = true,
  fallback = null,
  children,
}: CanProps) {
  const { getActionState } = usePermission();
  const reasonId = useId();
  const actionState = getActionState(permission);
  const allowed = actionState.enabled;
  const resolvedMode: CanMode = disable ? "disable" : (mode ?? "hide");
  const explanation = customReason ?? actionState.reason;

  if (typeof children === "function") {
    return (
      <>
        {children({
          allowed,
          disabled: !allowed,
          reason: explanation,
        })}
      </>
    );
  }

  if (allowed) {
    return <>{children}</>;
  }

  if (resolvedMode === "hide") {
    return <>{fallback}</>;
  }

  // resolvedMode === "disable"
  const disabledChild = isValidElement(children)
    ? cloneElement(
        children as ReactElement<{
          disabled?: boolean;
          "aria-disabled"?: boolean;
          "aria-describedby"?: string;
          title?: string;
        }>,
        {
          disabled: true,
          "aria-disabled": true,
          "aria-describedby": showReason ? reasonId : undefined,
          title: explanation,
        },
      )
    : children;

  return (
    <div
      className="inline-flex flex-col items-start gap-1"
      data-testid={`can-disabled-${permission}`}
    >
      {disabledChild}
      {showReason && explanation ? (
        <p
          id={reasonId}
          data-testid="permission-denied-reason"
          className="text-xs text-zinc-500 dark:text-zinc-400"
        >
          {explanation}
        </p>
      ) : null}
    </div>
  );
}
