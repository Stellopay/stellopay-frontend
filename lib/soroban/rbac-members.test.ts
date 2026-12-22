import { describe, expect, it } from "vitest";
import { parseRbacEvents } from "./rbac-members";
import {
  encodeRoleScVal,
  encodeScValAddress,
  encodeScValAddressBase64,
  encodeScValSymbolBase64,
  encodeScValVecBase64,
  encodeStrKey,
} from "./scval";
import type { RawSorobanEvent } from "./rpc";

function account(seed: number): string {
  return encodeStrKey(48, new Uint8Array(32).fill(seed));
}

function topic(kind: string): string[] {
  return [
    encodeScValSymbolBase64("RBAC"),
    encodeScValSymbolBase64(kind),
  ];
}

function roleAndAddressValue(address: string, role: string): string {
  return encodeScValVecBase64([
    encodeScValAddress(address),
    encodeRoleScVal(role),
  ]);
}

const OWNER = account(1);
const ALICE = account(2);
const BOB = account(3);

describe("lib/soroban/rbac-members parseRbacEvents", () => {
  it("reconstructs members from init/grant/revoke events and owner()", () => {
    const events: RawSorobanEvent[] = [
      {
        ledger: 1,
        ledgerClosedAt: "2026-01-01T00:00:00Z",
        topic: topic("init"),
        value: encodeScValAddressBase64(OWNER),
      },
      {
        ledger: 2,
        ledgerClosedAt: "2026-01-02T00:00:00Z",
        topic: topic("grant"),
        value: roleAndAddressValue(ALICE, "Employer"),
      },
      {
        ledger: 3,
        ledgerClosedAt: "2026-01-03T00:00:00Z",
        topic: topic("grant"),
        value: roleAndAddressValue(ALICE, "Employee"),
      },
      {
        ledger: 4,
        ledgerClosedAt: "2026-01-04T00:00:00Z",
        topic: topic("revoke"),
        value: roleAndAddressValue(ALICE, "Employee"),
      },
    ];

    const parsed = parseRbacEvents(events, { owner: OWNER });
    expect(parsed.owner).toBe(OWNER);
    expect(parsed.pendingOwner).toBeNull();

    const owner = parsed.members.find((m) => m.address === OWNER);
    expect(owner).toMatchObject({
      role: "Owner",
      isOwner: true,
      roles: ["Admin"],
    });

    const alice = parsed.members.find((m) => m.address === ALICE);
    expect(alice).toMatchObject({
      role: "Finance",
      isOwner: false,
      roles: ["Employer"],
    });
  });

  it("tracks pending owner and two-step ownership acceptance events", () => {
    const events: RawSorobanEvent[] = [
      {
        ledger: 1,
        topic: topic("init"),
        value: encodeScValAddressBase64(OWNER),
      },
      {
        ledger: 2,
        topic: topic("propose"),
        value: encodeScValAddressBase64(BOB),
      },
    ];

    const proposed = parseRbacEvents(events, { owner: OWNER });
    expect(proposed.pendingOwner).toBe(BOB);

    const accepted = parseRbacEvents(
      [
        ...events,
        {
          ledger: 3,
          ledgerClosedAt: "2026-01-05T00:00:00Z",
          topic: topic("owner"),
          value: encodeScValVecBase64([
            encodeScValAddress(OWNER),
            encodeScValAddress(BOB),
          ]),
        },
      ],
      { owner: OWNER },
    );
    expect(accepted.owner).toBe(BOB);
    expect(accepted.pendingOwner).toBeNull();
    const newOwner = accepted.members.find((m) => m.address === BOB);
    expect(newOwner).toMatchObject({ role: "Owner", isOwner: true });
    expect(newOwner?.roles).toContain("Admin");
    expect(
      accepted.members.find((m) => m.address === OWNER)?.roles,
    ).not.toContain("Admin");
  });
});
