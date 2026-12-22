# On-chain RBAC (issue #1416)

When an RBAC contract id is configured for the active network, the app derives
the connected address's role from the Soroban `rbac` contract instead of the
static local role matrix (`context/permissions-context.tsx`).

## Configuration

Set a network-specific contract id (takes precedence) or a generic fallback:

- `NEXT_PUBLIC_RBAC_CONTRACT_ID_STELLAR`
- `NEXT_PUBLIC_RBAC_CONTRACT_ID_TESTNET`
- `NEXT_PUBLIC_RBAC_CONTRACT_ID_FUTURENET`
- `NEXT_PUBLIC_RBAC_CONTRACT_ID` (fallback)

Optional RPC/passphrase overrides:

- `NEXT_PUBLIC_SOROBAN_RPC_URL`
- `NEXT_PUBLIC_SOROBAN_NETWORK_PASSPHRASE`

When no RBAC contract is configured, `PermissionsProvider` falls back to the
local `initialRole`/`setRole` behavior. When one is configured, permissions
never fall back to the local Owner default: while `get_roles(address)` is
loading, `<Can mode="disable">` renders children disabled, and unresolved/error
states deny permissions.

## Role mapping

Documented in detail in `lib/permissions.ts`:

| Contract `Role` / state | App `TeamRole` |
| --- | --- |
| `owner()` address | `Owner` |
| `Admin` | `Admin` |
| `Employer` | `Finance` |
| `Employee` | `Viewer` |
| `Arbiter` | `Viewer` |
| no direct roles | `Viewer` |

Highest precedence wins when an address holds multiple roles. The inverse map
used for grants is `Owner/Admin -> Admin`, `Finance -> Employer`,
`Viewer -> Employee`.

## Cache

Resolved roles are cached per `createAccountScope(networkId, address)` for
`RBAC_ROLE_CACHE_TTL_MS` (30 seconds). Changing wallet or network changes the
scope key, so the provider refetches instead of serving the previous account's
role.

## Team members, events, and RPC retention

`lib/soroban/rbac-members.ts` reconstructs members from the contract's
`init`/`grant`/`revoke`/`renounce`/`propose`/`owner` events and `owner()`.

Public Soroban RPC nodes only retain contract events for a limited window
(currently about **7 days** of ledgers), cap a single `getEvents` query at
10,000 events, and paginate at 1,000 events per page. The scanner therefore
looks back at most `RBAC_EVENT_LOOKBACK_LEDGERS` (~7 days at 5s ledgers) and
pages with the RPC cursor. Consequences:

- Grants/revokes older than the retention window are not discoverable from
  events; only the current address's role (`get_roles`) and `owner()` are
  authoritative.
- `bulk_grant` and `bulk_revoke` emit **no contract events** on-chain. After a
  successful bulk mutation the UI reconciles the affected address locally; the
  member list is a best-effort view, not a complete on-chain index.

## Last-owner protection and ownership transfer

The team UI reuses `isLastOwner` from `lib/permissions.ts` to block revoking the
sole Owner client-side (the contract also protects the owner's `Admin` role).

Ownership transfer is two-step: the current owner calls `transfer_ownership`,
then the proposed owner connects and calls `accept_ownership`. The pending
owner is derived from the most recent `propose` event.
