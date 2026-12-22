"use client";

// WalletProvider is the single source of truth for the connected wallet and
// the active network. The navbar, NetworkSwitcher, dashboard address, and
// future transaction surfaces all read from this provider via useWallet.
//
// Security: only the public Stellar G-address and the network id are ever
// held in state or written to localStorage. Secret keys are never accepted
// by connect() and never logged.

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  Network,
  WalletActionName,
  WalletActionState,
  WalletCapabilities,
  WalletConnectionResult,
  WalletContextValue,
  WalletProviderProps,
} from "@/types/wallet";
import { isWalletAddress, isWalletConnectionResult } from "@/types/wallet";
import { createAccountScope, realtimeRegistry } from "@/lib/realtime-registry";
import {
  isFreighterInstalled,
  requestFreighterAccess,
  watchFreighterChanges,
  FreighterNotInstalledError,
  FreighterUserRejectedError,
} from "@/lib/stellar/freighter";
import { recordAuditEvent } from "@/lib/audit-log";
import { truncateStellarAddress } from "@/utils/stellarAddress";
import {
  DirtyGuardProvider,
  useDirtyGuard as useDirtyGuardContext,
} from "@/context/dirty-guard-context";
import { useDirtyGuard as useDirtyGuardHook } from "@/hooks/useDirtyGuard";

export const SUPPORTED_NETWORKS: Network[] = [
  { id: "stellar", name: "Stellar", passphrase: "Public Global Stellar Network ; September 2015" },
  { id: "testnet", name: "Testnet", passphrase: "Test SDF Network ; September 2015" },
  { id: "futurenet", name: "Futurenet", passphrase: "Test SDF Future Network ; October 2022" },
];

export const DEFAULT_NETWORK: Network = SUPPORTED_NETWORKS[0];

// Legacy storage key kept for backward compatibility with older tests and
// any call sites that imported it from this module before the rename.
export const WALLET_NETWORK_STORAGE_KEY = "stellopay.wallet.network";

const STORAGE_KEY_NETWORK = WALLET_NETWORK_STORAGE_KEY;

const DEFAULT_CAPABILITIES: WalletCapabilities = {
  canSignTransaction: false,
  canSignMessage: false,
  canSwitchNetwork: false,
};

const WalletContext = createContext<WalletContextValue | undefined>(undefined);

// Synthetic Stellar-style address used by the demo connect flow. Real wallet
// integrations will replace this with the address returned by the signer.
const SYNTHETIC_ADDRESS =
  "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

// Best-effort, SSR-safe localStorage read. Mirrors the pattern in
// context/theme-context.tsx and context/sidebar-context.tsx: never assume
// window or storage exists, and swallow any access error so the provider
// still renders in restricted environments (private mode, iframes).
function readNetworkFromStorage(): Network | null {
  if (typeof window === "undefined") return null;
  try {
    const storage = window.localStorage;
    if (!storage || typeof storage.getItem !== "function") return null;
    const id = storage.getItem(STORAGE_KEY_NETWORK);
    if (!id) return null;
    return SUPPORTED_NETWORKS.find((n) => n.id === id) ?? null;
  } catch {
    return null;
  }
}

function writeNetworkToStorage(network: Network): void {
  if (typeof window === "undefined") return;
  try {
    const storage = window.localStorage;
    if (!storage || typeof storage.setItem !== "function") return;
    storage.setItem(STORAGE_KEY_NETWORK, network.id);
  } catch {
    // Storage may be unavailable in restricted contexts. The provider
    // still functions in memory, just without persistence.
  }
}

const WalletProviderContent: React.FC<WalletProviderProps> = ({
  children,
  initialAddress = null,
  initialNetwork,
  subscribeToNetworkChanges,
  subscribeToAccountChanges,
  providerCapabilities = {},
}) => {
  const { confirmNavigation } = useDirtyGuardContext();
  const confirmDiscard = confirmNavigation;
  const [address, setAddress] = useState<string | null>(initialAddress);
  const [network, setNetworkState] = useState<Network>(
    initialNetwork ?? DEFAULT_NETWORK,
  );
  const [isUnsupportedNetwork, setIsUnsupportedNetwork] = useState(false);
  const [freighterStatus, setFreighterStatus] =
    useState<import("@/types/wallet").FreighterConnectionStatus>("idle");
  const [freighterError, setFreighterError] = useState<string | null>(null);

  // Account scope of the currently active wallet context. All realtime
  // subscriptions opened by views are owned by this scope, so the provider
  // can tear them down when the account (or network) is replaced.
  const scope = createAccountScope(network.id, address);

  // Tear down realtime channels owned by the *previous* account scope before
  // the new account context takes over. React runs this cleanup (which closes
  // over the old scope) whenever the scope changes — account switch, logout,
  // network switch — and on provider unmount. Combined with the registry's
  // ownership guard, this guarantees no previous-account event can ever reach
  // a listener opened for the current account (issue #1179).
  useEffect(() => {
    return () => {
      if (scope) {
        realtimeRegistry.unsubscribeScope(scope);
      }
    };
  }, [scope]);

  const capabilities = useMemo<WalletCapabilities>(() => {
    const base = {
      ...DEFAULT_CAPABILITIES,
      ...providerCapabilities,
    };

    if (!address || address.trim().length === 0) {
      return DEFAULT_CAPABILITIES;
    }

    if (isUnsupportedNetwork) {
      return {
        canSignTransaction: false,
        canSignMessage: false,
        canSwitchNetwork: false,
      };
    }

    return {
      canSignTransaction: Boolean(base.canSignTransaction),
      canSignMessage: Boolean(base.canSignMessage),
      canSwitchNetwork: Boolean(base.canSwitchNetwork),
    };
  }, [address, isUnsupportedNetwork, providerCapabilities]);

  const getActionState = useCallback(
    (action: WalletActionName): WalletActionState => {
      if (!address) {
        return {
          enabled: false,
          reason: "Connect a compatible wallet before trying this action.",
          alternative:
            "Use a supported, compatible wallet or reconnect to a wallet that supports Stellar signing.",
        };
      }

      if (isUnsupportedNetwork) {
        const unsupportedText =
          "This wallet is on an unsupported network. Switch back to a supported Stellar network before continuing.";
        return {
          enabled: false,
          reason:
            action === "switchNetwork"
              ? unsupportedText
              : `${unsupportedText} ${action === "signTransaction" ? "Transactions cannot be signed until the network is corrected." : "Signing is unavailable until the wallet is on Stellar."}`,
          alternative:
            "Switch to Stellar or reconnect with a wallet that supports the required network configuration.",
        };
      }

      const capabilityLookup: Record<WalletActionName, boolean> = {
        signTransaction: capabilities.canSignTransaction,
        signMessage: capabilities.canSignMessage,
        switchNetwork: capabilities.canSwitchNetwork,
      };

      const enabled = capabilityLookup[action];
      const actionLabels: Record<WalletActionName, string> = {
        signTransaction: "sign transactions",
        signMessage: "sign messages",
        switchNetwork: "switch networks",
      };

      if (enabled) {
        return {
          enabled: true,
          reason: "This action is available for the connected wallet.",
          alternative: "No recovery step is required.",
        };
      }

      return {
        enabled: false,
        reason: `This wallet does not currently support ${actionLabels[action]}.`,
        alternative:
          "Try a different compatible wallet or reconnect with a provider that exposes the required capability.",
      };
    },
    [address, capabilities, isUnsupportedNetwork],
  );

  // Hydrate the network on the client. Running this in an effect (rather than
  // in useState's initializer) keeps server and first client render in sync,
  // avoiding the React hydration mismatch warning.
  useEffect(() => {
    if (initialNetwork) return;
    const stored = readNetworkFromStorage();
    if (stored && stored.id !== network.id) {
      setNetworkState(stored);
    }
  }, [initialNetwork, network.id]);

  // Subscribe to external provider network-change events (e.g. Freighter,
  // WalletConnect).  When the wallet SDK reports a new network id we:
  //   1. Look it up in SUPPORTED_NETWORKS.
  //   2a. If found — update context state and persist, clear any prior
  //       unsupported-network warning.
  //   2b. If not found — set isUnsupportedNetwork=true so the UI can warn
  //       the user without silently continuing on the wrong chain.
  //
  // Security note: this closes the gap where a user could be mid-transaction
  // on the wrong network because the app didn't detect the provider switch.
  useEffect(() => {
    if (!subscribeToNetworkChanges) return;

    const cleanup = subscribeToNetworkChanges((networkId: string) => {
      if (!confirmNavigation()) return;
      const matched = SUPPORTED_NETWORKS.find((n) => n.id === networkId);
      if (matched) {
        setNetworkState(matched);
        writeNetworkToStorage(matched);
        setIsUnsupportedNetwork(false);
      } else {
        // Surface an unsupported-network warning without clearing the last
        // known-good network — components can still read the previous value
        // as context for an error message.
        setIsUnsupportedNetwork(true);
      }
    });

    return () => {
      cleanup?.();
    };
  }, [subscribeToNetworkChanges, confirmNavigation]);

  useEffect(() => {
    if (!subscribeToAccountChanges) return;

    const cleanup = subscribeToAccountChanges((nextAddress: string | null) => {
      if (!confirmNavigation()) return;
      setAddress(nextAddress);
    });

    return () => {
      cleanup?.();
    };
  }, [subscribeToAccountChanges, confirmNavigation]);

  const applyNetwork = useCallback((next: Network) => {
    const supported = SUPPORTED_NETWORKS.some((n) => n.id === next.id);
    setNetworkState(next);
    setIsUnsupportedNetwork(!supported);
    if (supported) {
      writeNetworkToStorage(next);
    }
  }, []);

  const setNetwork = useCallback(
    (next: Network) => {
      if (!confirmNavigation()) return;
      applyNetwork(next);
    },
    [applyNetwork, confirmNavigation],
  );

  const connect = useCallback((next?: string | WalletConnectionResult) => {
    if (next === undefined) {
      if (!confirmNavigation()) return;
      setAddress(SYNTHETIC_ADDRESS);
      recordAuditEvent({
        type: "wallet_connected",
        summary: `Connected demo wallet ${truncateStellarAddress(SYNTHETIC_ADDRESS)}`,
        details: {
          address: truncateStellarAddress(SYNTHETIC_ADDRESS),
          network: network.id,
        },
      });
      return;
    }

    // Refuse anything that looks like a Stellar secret key. Secrets start
    // with S followed by 55 base32 characters. This is defense in depth in
    // case a caller misuses the public API.
    if (typeof next === "string" && /^S[A-Z2-7]+$/.test(next.trim())) {
      throw new Error(
        "WalletProvider.connect rejected a value that looks like a Stellar secret key. Pass a public G-address instead.",
      );
    }

    if (typeof next === "string") {
      if (!isWalletAddress(next)) {
        throw new Error(
          "WalletProvider.connect rejected an invalid Stellar public address.",
        );
      }
      if (!confirmDiscard()) return;
      const targetAddress = next.trim();
      setAddress(targetAddress);
      recordAuditEvent({
        type: "wallet_connected",
        summary: `Connected wallet ${truncateStellarAddress(targetAddress)}`,
        details: {
          address: truncateStellarAddress(targetAddress),
          network: network.id,
        },
      });
      if (!confirmNavigation()) return;
      setAddress(next.trim());
      return;
    }

    if (!isWalletConnectionResult(next)) {
      throw new Error(
        "WalletProvider.connect rejected an invalid wallet connection payload.",
      );
    }

    if (!confirmDiscard()) return;
    const targetAddress = next.address.trim();
    setAddress(targetAddress);
    if (next.network) {
      applyNetwork(next.network);
    }
    recordAuditEvent({
      type: "wallet_connected",
      summary: `Connected wallet ${truncateStellarAddress(targetAddress)}`,
      details: {
        address: truncateStellarAddress(targetAddress),
        network: next.network ? next.network.id : network.id,
      },
    });
  }, [applyNetwork, confirmDiscard, network.id]);

  const disconnect = useCallback(() => {
    if (!confirmDiscard()) return;
    const previousAddress = address;
    setAddress(null);
    setFreighterStatus("idle");
    setFreighterError(null);
    recordAuditEvent({
      type: "wallet_disconnected",
      summary: previousAddress
        ? `Disconnected wallet ${truncateStellarAddress(previousAddress)}`
        : "Disconnected wallet",
      details: {
        address: previousAddress ? truncateStellarAddress(previousAddress) : undefined,
      },
    });
  }, [address, confirmDiscard]);

  /**
   * Initiate a real Freighter wallet connection.
   *
   * Flow:
   * 1. Set status to 'connecting' so the UI can show a spinner.
   * 2. Call requestFreighterAccess() which opens the Freighter popup.
   * 3a. On success: validate the returned address (reuses the same guards as
   *     connect()), store it, and set capabilities.
   * 3b. On FreighterNotInstalledError: set status 'not_installed'; do not throw.
   * 3c. On FreighterUserRejectedError: set status 'rejected'; do not throw.
   * 3d. On any other error: set status 'error' and store the message.
   *
   * Returns true when the connection succeeded, false otherwise.
   */
  const connectFreighter = useCallback(async (): Promise<boolean> => {
    if (!confirmDiscard()) return false;

    setFreighterStatus("connecting");
    setFreighterError(null);

    try {
      const rawAddress = await requestFreighterAccess();

      // Reuse the same secret-key guard that connect() applies.
      if (/^S[A-Z2-7]+$/.test(rawAddress.trim())) {
        // Should never happen with a real Freighter extension, but guard
        // against a spoofed extension or a test misconfiguration.
        setFreighterStatus("error");
        setFreighterError("Freighter returned a value that looks like a secret key.");
        return false;
      }

      if (!isWalletAddress(rawAddress)) {
        setFreighterStatus("error");
        setFreighterError("Freighter returned an invalid public address.");
        return false;
      }

      setAddress(rawAddress.trim());
      setFreighterStatus("idle");
      return true;
    } catch (err) {
      if (err instanceof FreighterNotInstalledError) {
        setFreighterStatus("not_installed");
        return false;
      }
      if (err instanceof FreighterUserRejectedError) {
        setFreighterStatus("rejected");
        return false;
      }
      const msg =
        err instanceof Error ? err.message : "An unexpected error occurred.";
      setFreighterStatus("error");
      setFreighterError(msg);
      return false;
    }
  }, [confirmDiscard]);

  // ── Freighter change watcher ─────────────────────────────────────────────
  //
  // When no external subscribeToNetworkChanges / subscribeToAccountChanges
  // props are supplied, we set up Freighter's built-in WatchWalletChanges
  // poller.  It fires on every address or network change inside the extension
  // so the app tracks the user's active account without requiring a manual
  // reconnect.
  //
  // If the caller passes subscribeToNetworkChanges (e.g. in tests), that takes
  // precedence and we do not start the Freighter watcher at all — the separate
  // effects above handle those callbacks.
  useEffect(() => {
    // Skip in SSR and when the caller has provided their own subscriptions.
    if (typeof window === "undefined") return;
    if (subscribeToNetworkChanges || subscribeToAccountChanges) return;

    // isFreighterInstalled is async; run it and start watching only when the
    // extension is present.  Failure is non-fatal — the app works without it.
    let stopped = false;
    let stopWatcher: (() => void) | undefined;

    isFreighterInstalled()
      .then((installed) => {
        if (stopped || !installed) return;

        stopWatcher = watchFreighterChanges(({ address: newAddress, network: newNetwork }) => {
          // Ignore empty / unchanged address — Freighter emits on startup
          // even before the user has authorised the dApp.
          if (newAddress && isWalletAddress(newAddress)) {
            setAddress((prev) => (prev === newAddress ? prev : newAddress));
          }

          if (newNetwork) {
            setNetworkState((prev) =>
              prev.id === newNetwork.id ? prev : newNetwork,
            );
            writeNetworkToStorage(newNetwork);
            setIsUnsupportedNetwork(false);
          }
        });
      })
      .catch(() => {
        // Extension not reachable — silently ignore.
      });

    return () => {
      stopped = true;
      stopWatcher?.();
    };
    // confirmDiscard is intentionally excluded: address/network callbacks
    // should not check dirty state — only user-initiated actions do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subscribeToNetworkChanges, subscribeToAccountChanges]);

  const value = useMemo<WalletContextValue>(
    () => ({
      address,
      isConnected: address !== null,
      network,
      isUnsupportedNetwork,
      capabilities,
      walletCapabilities: capabilities,
      getActionState,
      setNetwork,
      connect,
      disconnect,
      connectFreighter,
      freighterStatus,
      freighterError,
    }),
    [address, network, isUnsupportedNetwork, capabilities, getActionState, setNetwork, connect, disconnect, connectFreighter, freighterStatus, freighterError],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
};

export const WalletProvider: React.FC<WalletProviderProps> = (props) => (
  <DirtyGuardProvider>
    <WalletProviderContent {...props} />
  </DirtyGuardProvider>
);

// Backward-compatible dirty-guard API for consumers that still import it
// from this module (components/common/app-layout.tsx, nav-link.tsx). The
// guard itself now lives in context/dirty-guard-context.tsx.
export function useDirtyGuard() {
  const ctx = useDirtyGuardContext();
  return {
    isDirty: () => ctx.isDirty,
    confirmDiscard: ctx.confirmNavigation,
    confirmNavigation: ctx.confirmNavigation,
    registerDirtySource: ctx.registerDirtySource,
  };
}

// Register a form's dirty state with the shared guard (used by
// app/payments/new/page.tsx).
export function useDirtyForm(isDirty: boolean): void {
  useDirtyGuardHook(isDirty);
}

/** Like `useWallet`, but returns `null` outside a provider (optional consumers). */
export function useOptionalWallet(): WalletContextValue | null {
  return useContext(WalletContext) ?? null;
}

// Read the wallet context. Throws a clear error when called outside of a
// WalletProvider, which is the contract the issue calls out explicitly.
export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error(
      "useWallet must be used within a WalletProvider. Wrap the tree in <WalletProvider> (see app/layout.tsx).",
    );
  }
  return ctx;
}

/**
 * Non-throwing wallet context accessor for providers/components that must
 * remain renderable outside a WalletProvider (standalone settings tests,
 * Server/Storybook-style previews). Returns `null` when no provider exists.
 */
// Optional wallet context read for components that are also rendered standalone
// (e.g. settings panels in unit tests) and should degrade gracefully when no
// WalletProvider is mounted.
export function useOptionalWallet(): WalletContextValue | null {
  return useContext(WalletContext) ?? null;
}

// Truncate a Stellar address for display: GABC...F123. Kept here so every
// consumer formats it the same way without sprinkling slicing logic across
// the tree.
export function formatAddress(address: string | null): string {
  if (!address) return "";
  if (address.length <= 9) return address;
  return `${address.slice(0, 4)}...${address.slice(-4)}`;
}
