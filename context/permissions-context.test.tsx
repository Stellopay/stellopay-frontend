import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Can,
  PermissionsProvider,
  usePermission,
} from "./permissions-context";
import { PERMISSIONS } from "@/lib/permissions";
import type { OnChainRoleResult } from "@/lib/soroban/rbac";
import { Button } from "@/components/ui/button";

const rbacMocks = vi.hoisted(() => ({
  loadCachedOnChainRole: vi.fn(),
  getCachedRbacRole: vi.fn(),
}));

vi.mock("@/lib/soroban/rbac", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/soroban/rbac")>();
  return {
    ...actual,
    loadCachedOnChainRole: rbacMocks.loadCachedOnChainRole,
    getCachedRbacRole: rbacMocks.getCachedRbacRole,
  };
});

function HookInspector() {
  const { role, setRole, can, getActionState } = usePermission();
  const inviteState = getActionState(PERMISSIONS.TEAM_INVITE);

  return (
    <div>
      <span data-testid="current-role">{role}</span>
      <span data-testid="can-invite">
        {String(can(PERMISSIONS.TEAM_INVITE))}
      </span>
      <span data-testid="invite-reason">{inviteState.reason}</span>
      <button type="button" onClick={() => setRole("Viewer")}>
        Switch to Viewer
      </button>
      <button type="button" onClick={() => setRole("Admin")}>
        Switch to Admin
      </button>
    </div>
  );
}

describe("PermissionsContext and usePermission()", () => {
  beforeEach(() => {
    rbacMocks.loadCachedOnChainRole.mockReset();
    rbacMocks.getCachedRbacRole.mockReset();
    rbacMocks.getCachedRbacRole.mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
  });

  it("provides the initial role and updates permissions when setRole is called", () => {
    render(
      <PermissionsProvider initialRole="Owner">
        <HookInspector />
      </PermissionsProvider>,
    );

    expect(screen.getByTestId("current-role")).toHaveTextContent("Owner");
    expect(screen.getByTestId("can-invite")).toHaveTextContent("true");

    fireEvent.click(screen.getByRole("button", { name: "Switch to Viewer" }));
    expect(screen.getByTestId("current-role")).toHaveTextContent("Viewer");
    expect(screen.getByTestId("can-invite")).toHaveTextContent("false");
    expect(screen.getByTestId("invite-reason")).toHaveTextContent(
      /cannot invite team members/i,
    );

    fireEvent.click(screen.getByRole("button", { name: "Switch to Admin" }));
    expect(screen.getByTestId("current-role")).toHaveTextContent("Admin");
    expect(screen.getByTestId("can-invite")).toHaveTextContent("true");
  });

  it("falls back to the local role only when no RBAC contract is configured", () => {
    render(
      <PermissionsProvider
        initialRole="Finance"
        rbacContractId={null}
        address="GTESTADDRESS"
      >
        <HookInspector />
      </PermissionsProvider>,
    );

    expect(screen.getByTestId("current-role")).toHaveTextContent("Finance");
    expect(rbacMocks.loadCachedOnChainRole).not.toHaveBeenCalled();
  });

  it("loads the role from chain and keeps <Can mode='disable'> disabled while loading", async () => {
    let resolveRole!: (value: OnChainRoleResult) => void;
    rbacMocks.loadCachedOnChainRole.mockImplementation(
      () =>
        new Promise<OnChainRoleResult>((resolve) => {
          resolveRole = resolve;
        }),
    );

    render(
      <PermissionsProvider
        initialRole="Owner"
        rbacContractId="CTESTRBAC"
        address="GTESTADDRESS"
        networkId="testnet"
      >
        <HookInspector />
        <Can permission={PERMISSIONS.TEAM_INVITE} mode="disable">
          <Button>Invite member</Button>
        </Can>
      </PermissionsProvider>,
    );

    // Never momentarily enabled while unresolved (even though initialRole=Owner).
    expect(screen.getByTestId("current-role")).toHaveTextContent("Viewer");
    expect(screen.getByRole("button", { name: "Invite member" })).toBeDisabled();
    expect(screen.getByTestId("permission-denied-reason")).toHaveTextContent(
      /loading your role from the on-chain rbac contract/i,
    );

    await act(async () => {
      resolveRole({
        role: "Admin",
        contractRoles: ["Admin"],
        owner: "GOWNERADDRESS",
        isOwner: false,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("current-role")).toHaveTextContent("Admin");
      expect(
        screen.getByRole("button", { name: "Invite member" }),
      ).toBeEnabled();
    });
    expect(rbacMocks.loadCachedOnChainRole).toHaveBeenCalledWith(
      expect.objectContaining({
        address: "GTESTADDRESS",
        networkId: "testnet",
        contractId: "CTESTRBAC",
      }),
    );
  });

  it("refetches the on-chain role when wallet or network changes", async () => {
    rbacMocks.loadCachedOnChainRole.mockResolvedValue({
      role: "Admin",
      contractRoles: ["Admin"],
      owner: "GOWNERADDRESS",
      isOwner: false,
    });

    const { rerender } = render(
      <PermissionsProvider
        rbacContractId="CTESTRBAC"
        address="GADDRESSONE"
        networkId="testnet"
      >
        <HookInspector />
      </PermissionsProvider>,
    );

    await waitFor(() =>
      expect(rbacMocks.loadCachedOnChainRole).toHaveBeenCalledTimes(1),
    );

    rerender(
      <PermissionsProvider
        rbacContractId="CTESTRBAC"
        address="GADDRESSTWO"
        networkId="testnet"
      >
        <HookInspector />
      </PermissionsProvider>,
    );
    await waitFor(() =>
      expect(rbacMocks.loadCachedOnChainRole).toHaveBeenCalledTimes(2),
    );

    rerender(
      <PermissionsProvider
        rbacContractId="CTESTRBAC"
        address="GADDRESSTWO"
        networkId="futurenet"
      >
        <HookInspector />
      </PermissionsProvider>,
    );
    await waitFor(() =>
      expect(rbacMocks.loadCachedOnChainRole).toHaveBeenCalledTimes(3),
    );
  });

  it("denies permissions with a connect-wallet reason when RBAC is configured but no wallet is connected", () => {
    render(
      <PermissionsProvider
        initialRole="Owner"
        rbacContractId="CTESTRBAC"
        address={null}
        networkId="testnet"
      >
        <Can permission={PERMISSIONS.TEAM_INVITE} mode="disable">
          <Button>Invite member</Button>
        </Can>
      </PermissionsProvider>,
    );

    expect(screen.getByRole("button", { name: "Invite member" })).toBeDisabled();
    expect(screen.getByTestId("permission-denied-reason")).toHaveTextContent(
      /connect a wallet/i,
    );
    expect(rbacMocks.loadCachedOnChainRole).not.toHaveBeenCalled();
  });
});

describe("<Can permission=...>", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders children when the current role has the required permission", () => {
    render(
      <PermissionsProvider initialRole="Admin">
        <Can permission={PERMISSIONS.TEAM_INVITE}>
          <Button>Invite member</Button>
        </Can>
      </PermissionsProvider>,
    );

    const btn = screen.getByRole("button", { name: "Invite member" });
    expect(btn).toBeInTheDocument();
    expect(btn).toBeEnabled();
  });

  it("hides children by default (mode='hide') when the role lacks permission", () => {
    render(
      <PermissionsProvider initialRole="Viewer">
        <Can
          permission={PERMISSIONS.TEAM_INVITE}
          fallback={<span data-testid="fallback">Read only</span>}
        >
          <Button>Invite member</Button>
        </Can>
      </PermissionsProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "Invite member" }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("fallback")).toHaveTextContent("Read only");
  });

  it("disables the control and renders an explanatory reason when mode='disable'", () => {
    render(
      <PermissionsProvider initialRole="Finance">
        <Can permission={PERMISSIONS.TEAM_INVITE} mode="disable">
          <Button>Invite member</Button>
        </Can>
      </PermissionsProvider>,
    );

    const btn = screen.getByRole("button", { name: "Invite member" });
    expect(btn).toBeInTheDocument();
    expect(btn).toBeDisabled();
    expect(screen.getByTestId("permission-denied-reason")).toHaveTextContent(
      /Your current role \(Finance\) cannot invite team members/i,
    );
  });

  it("supports a render-prop child receiving { allowed, disabled, reason }", () => {
    render(
      <PermissionsProvider initialRole="Viewer">
        <Can permission={PERMISSIONS.PAYROLL_RUN}>
          {({ allowed, disabled, reason }) => (
            <button type="button" disabled={disabled} title={reason}>
              {allowed ? "Run payroll" : `Locked: ${reason}`}
            </button>
          )}
        </Can>
      </PermissionsProvider>,
    );

    const btn = screen.getByRole("button");
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent(/cannot run payroll/i);
  });
});
