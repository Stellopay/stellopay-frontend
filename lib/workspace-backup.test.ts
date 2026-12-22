/**
 * Tests for lib/workspace-backup.ts
 *
 * Covers:
 *  - Round-trip export → import restores identical data
 *  - Merge vs replace semantics
 *  - Invalid / oversized / mismatched files are rejected with clear reasons
 *  - No secrets are included in the backup
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  exportWorkspace,
  importWorkspaceObject,
  importWorkspace,
  backupContainsNoSecrets,
  BACKUP_FORMAT,
  BACKUP_VERSION,
  WorkspaceImportError,
  type WorkspaceBackup,
} from "./workspace-backup";
import { saveRecipients, loadRecipients, type Recipient } from "./recipients-store";
import { saveInvoices, loadInvoices, type Invoice } from "./invoices-store";
import { saveRequests, loadRequests, type PaymentRequest } from "./requests-store";
import { saveContracts, loadContracts, type Contract } from "./contracts-store";
import { saveApprovals, loadApprovals, type ApprovalThreshold } from "./approvals-store";
import { MAX_FILE_SIZE_BYTES } from "@/utils/file-validation";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SCOPE = "GABC1234TEST";
const NETWORK = "testnet";

function makeRecipient(id: string): Recipient {
  return { id, name: `Recipient ${id}`, address: `G${id.padEnd(55, "A")}`, createdAt: "2024-01-01T00:00:00Z" };
}

function makeInvoice(id: string): Invoice {
  return {
    id,
    recipientId: "r1",
    amount: 100,
    currency: "USD",
    dueDate: "2024-02-01",
    status: "draft",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
}

function makeRequest(id: string): PaymentRequest {
  return {
    id,
    recipientId: "r1",
    amount: 50,
    currency: "USD",
    status: "pending",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
}

function makeContract(id: string): Contract {
  return {
    id,
    title: `Contract ${id}`,
    status: "draft",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
}

function makeApproval(id: string): ApprovalThreshold {
  return {
    id,
    name: `Rule ${id}`,
    thresholdAmount: 1000,
    currency: "USD",
    requiredApprovals: 2,
    enabled: true,
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
}

function makeMockFile(content: string, name = "backup.json", type = "application/json"): File {
  return new File([content], name, { type });
}

function makeValidBackup(overrides?: Partial<WorkspaceBackup>): WorkspaceBackup {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    network: NETWORK,
    account: SCOPE,
    exportedAt: new Date().toISOString(),
    data: {
      recipients: [makeRecipient("r1")],
      invoices: [makeInvoice("i1")],
      requests: [makeRequest("q1")],
      contracts: [makeContract("c1")],
      approvals: [makeApproval("a1")],
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  // Reset localStorage before each test via the safeStorage mock/jsdom
  if (typeof localStorage !== "undefined") {
    localStorage.clear();
  }
});

// ---------------------------------------------------------------------------
// exportWorkspace
// ---------------------------------------------------------------------------

describe("exportWorkspace", () => {
  it("produces an envelope with the correct format and version", () => {
    const backup = exportWorkspace(SCOPE, NETWORK);
    expect(backup.format).toBe(BACKUP_FORMAT);
    expect(backup.version).toBe(BACKUP_VERSION);
  });

  it("includes the scope and network in the envelope", () => {
    const backup = exportWorkspace(SCOPE, NETWORK);
    expect(backup.account).toBe(SCOPE);
    expect(backup.network).toBe(NETWORK);
  });

  it("includes a valid ISO 8601 exportedAt timestamp", () => {
    const before = Date.now();
    const backup = exportWorkspace(SCOPE, NETWORK);
    const after = Date.now();
    const ts = Date.parse(backup.exportedAt);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });

  it("exports recipients that were saved in the store", () => {
    saveRecipients(SCOPE, [makeRecipient("r1"), makeRecipient("r2")]);
    const backup = exportWorkspace(SCOPE, NETWORK);
    expect(backup.data.recipients).toHaveLength(2);
    expect(backup.data.recipients[0].id).toBe("r1");
  });

  it("exports invoices that were saved in the store", () => {
    saveInvoices(SCOPE, [makeInvoice("i1")]);
    const backup = exportWorkspace(SCOPE, NETWORK);
    expect(backup.data.invoices).toHaveLength(1);
  });

  it("exports an empty backup when stores are empty", () => {
    const backup = exportWorkspace(SCOPE, NETWORK);
    expect(backup.data.recipients).toHaveLength(0);
    expect(backup.data.invoices).toHaveLength(0);
    expect(backup.data.requests).toHaveLength(0);
    expect(backup.data.contracts).toHaveLength(0);
    expect(backup.data.approvals).toHaveLength(0);
  });

  it("contains no secrets", () => {
    saveRecipients(SCOPE, [makeRecipient("r1")]);
    const backup = exportWorkspace(SCOPE, NETWORK);
    expect(backupContainsNoSecrets(backup)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Round-trip: export then import
// ---------------------------------------------------------------------------

describe("round-trip", () => {
  it("restores identical recipients after export → replace import", () => {
    const original = [makeRecipient("r1"), makeRecipient("r2")];
    saveRecipients(SCOPE, original);
    saveInvoices(SCOPE, [makeInvoice("i1")]);
    saveRequests(SCOPE, [makeRequest("q1")]);
    saveContracts(SCOPE, [makeContract("c1")]);
    saveApprovals(SCOPE, [makeApproval("a1")]);

    const backup = exportWorkspace(SCOPE, NETWORK);

    // Clear the store before import
    localStorage.clear();

    importWorkspaceObject(backup, SCOPE, "replace");

    const restored = loadRecipients(SCOPE);
    expect(restored).toHaveLength(2);
    expect(restored.map((r) => r.id).sort()).toEqual(["r1", "r2"]);
  });

  it("restores identical invoices after round-trip", () => {
    saveInvoices(SCOPE, [makeInvoice("i1"), makeInvoice("i2")]);
    const backup = exportWorkspace(SCOPE, NETWORK);
    localStorage.clear();

    importWorkspaceObject(backup, SCOPE, "replace");

    const restored = loadInvoices(SCOPE);
    expect(restored).toHaveLength(2);
    expect(restored.map((i) => i.id).sort()).toEqual(["i1", "i2"]);
  });

  it("restores contracts after round-trip", () => {
    saveContracts(SCOPE, [makeContract("c1")]);
    const backup = exportWorkspace(SCOPE, NETWORK);
    localStorage.clear();

    importWorkspaceObject(backup, SCOPE, "replace");
    expect(loadContracts(SCOPE)).toHaveLength(1);
  });

  it("restores requests after round-trip", () => {
    saveRequests(SCOPE, [makeRequest("q1")]);
    const backup = exportWorkspace(SCOPE, NETWORK);
    localStorage.clear();

    importWorkspaceObject(backup, SCOPE, "replace");
    expect(loadRequests(SCOPE)).toHaveLength(1);
  });

  it("restores approvals after round-trip", () => {
    saveApprovals(SCOPE, [makeApproval("a1")]);
    const backup = exportWorkspace(SCOPE, NETWORK);
    localStorage.clear();

    importWorkspaceObject(backup, SCOPE, "replace");
    expect(loadApprovals(SCOPE)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// importWorkspaceObject – replace mode
// ---------------------------------------------------------------------------

describe("importWorkspaceObject – replace mode", () => {
  it("overwrites existing data with backup data", () => {
    saveRecipients(SCOPE, [makeRecipient("old-r")]);
    const backup = makeValidBackup();

    importWorkspaceObject(backup, SCOPE, "replace");

    const result = loadRecipients(SCOPE);
    expect(result.map((r) => r.id)).not.toContain("old-r");
    expect(result.map((r) => r.id)).toContain("r1");
  });

  it("reports correct import counts for replace", () => {
    const backup = makeValidBackup({
      data: {
        recipients: [makeRecipient("r1"), makeRecipient("r2")],
        invoices: [makeInvoice("i1")],
        requests: [],
        contracts: [makeContract("c1")],
        approvals: [],
      },
    });
    const stats = importWorkspaceObject(backup, SCOPE, "replace");
    expect(stats.recipients.imported).toBe(2);
    expect(stats.recipients.skipped).toBe(0);
    expect(stats.invoices.imported).toBe(1);
    expect(stats.requests.imported).toBe(0);
    expect(stats.contracts.imported).toBe(1);
    expect(stats.approvals.imported).toBe(0);
  });

  it("skips and counts invalid records in replace mode", () => {
    const backup = makeValidBackup({
      data: {
        // "bad" is missing required fields
        recipients: [makeRecipient("r1"), { id: "bad", notAField: true } as unknown as Recipient],
        invoices: [],
        requests: [],
        contracts: [],
        approvals: [],
      },
    });
    const stats = importWorkspaceObject(backup, SCOPE, "replace");
    expect(stats.recipients.imported).toBe(1);
    expect(stats.recipients.skipped).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// importWorkspaceObject – merge mode
// ---------------------------------------------------------------------------

describe("importWorkspaceObject – merge mode", () => {
  it("adds new records without touching existing ones", () => {
    saveRecipients(SCOPE, [makeRecipient("existing-r")]);
    const backup = makeValidBackup({
      data: {
        recipients: [makeRecipient("r1")],
        invoices: [],
        requests: [],
        contracts: [],
        approvals: [],
      },
    });

    importWorkspaceObject(backup, SCOPE, "merge");

    const result = loadRecipients(SCOPE);
    const ids = result.map((r) => r.id);
    expect(ids).toContain("existing-r");
    expect(ids).toContain("r1");
  });

  it("de-duplicates by id in merge mode", () => {
    const original = makeRecipient("r1");
    saveRecipients(SCOPE, [original]);

    const backup = makeValidBackup({
      data: {
        recipients: [makeRecipient("r1")], // same id
        invoices: [],
        requests: [],
        contracts: [],
        approvals: [],
      },
    });

    const stats = importWorkspaceObject(backup, SCOPE, "merge");

    // The duplicate should be counted as skipped
    expect(stats.recipients.skipped).toBeGreaterThanOrEqual(1);
    // Only one record with that id should exist
    const result = loadRecipients(SCOPE);
    const matchingIds = result.filter((r) => r.id === "r1");
    expect(matchingIds).toHaveLength(1);
  });

  it("reports correct counts for merge", () => {
    saveRecipients(SCOPE, [makeRecipient("r-existing")]);
    const backup = makeValidBackup({
      data: {
        recipients: [makeRecipient("r-existing"), makeRecipient("r-new")],
        invoices: [],
        requests: [],
        contracts: [],
        approvals: [],
      },
    });
    const stats = importWorkspaceObject(backup, SCOPE, "merge");
    expect(stats.recipients.imported).toBe(1); // only r-new
    expect(stats.recipients.skipped).toBe(1); // r-existing is a dup
  });
});

// ---------------------------------------------------------------------------
// Account / network mismatch
// ---------------------------------------------------------------------------

describe("importWorkspaceObject – mismatch handling", () => {
  it("throws ACCOUNT_MISMATCH when account does not match scope", () => {
    const backup = makeValidBackup({ account: "DIFFERENT_ACCOUNT" });
    expect(() => importWorkspaceObject(backup, SCOPE, "replace")).toThrowError(
      WorkspaceImportError,
    );
    try {
      importWorkspaceObject(backup, SCOPE, "replace");
    } catch (e) {
      expect(e).toBeInstanceOf(WorkspaceImportError);
      expect((e as WorkspaceImportError).code).toBe("ACCOUNT_MISMATCH");
    }
  });

  it("throws NETWORK_MISMATCH when network does not match", () => {
    const backup = makeValidBackup({ network: "mainnet" });
    expect(() =>
      importWorkspaceObject(backup, SCOPE, "replace", { network: "testnet" }),
    ).toThrowError(WorkspaceImportError);
    try {
      importWorkspaceObject(backup, SCOPE, "replace", { network: "testnet" });
    } catch (e) {
      expect((e as WorkspaceImportError).code).toBe("NETWORK_MISMATCH");
    }
  });

  it("accepts a mismatched backup when allowMismatch is true", () => {
    const backup = makeValidBackup({ account: "OTHER_ACCOUNT", network: "mainnet" });
    expect(() =>
      importWorkspaceObject(backup, SCOPE, "replace", {
        allowMismatch: true,
        network: "testnet",
      }),
    ).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Invalid envelope
// ---------------------------------------------------------------------------

describe("importWorkspaceObject – invalid envelope", () => {
  it("throws INVALID_FORMAT when format field is wrong", () => {
    const bad = { ...makeValidBackup(), format: "not-stellopay" };
    try {
      importWorkspaceObject(bad, SCOPE, "replace");
      expect.fail("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(WorkspaceImportError);
      expect((e as WorkspaceImportError).code).toBe("INVALID_FORMAT");
    }
  });

  it("throws INVALID_FORMAT when version is wrong", () => {
    const bad = { ...makeValidBackup(), version: 99 };
    try {
      importWorkspaceObject(bad, SCOPE, "replace");
      expect.fail("should have thrown");
    } catch (e) {
      expect((e as WorkspaceImportError).code).toBe("INVALID_FORMAT");
    }
  });

  it("throws INVALID_FORMAT for a plain object with no format field", () => {
    try {
      importWorkspaceObject({ foo: "bar" }, SCOPE, "replace");
      expect.fail("should have thrown");
    } catch (e) {
      expect((e as WorkspaceImportError).code).toBe("INVALID_FORMAT");
    }
  });

  it("throws INVALID_FORMAT for null", () => {
    try {
      importWorkspaceObject(null, SCOPE, "replace");
      expect.fail("should have thrown");
    } catch (e) {
      expect((e as WorkspaceImportError).code).toBe("INVALID_FORMAT");
    }
  });
});

// ---------------------------------------------------------------------------
// importWorkspace (File-based)
// ---------------------------------------------------------------------------

describe("importWorkspace", () => {
  it("imports a valid JSON file successfully", async () => {
    const backup = makeValidBackup();
    const file = makeMockFile(JSON.stringify(backup));
    const stats = await importWorkspace(file, SCOPE, "replace");
    expect(stats.recipients.imported).toBeGreaterThanOrEqual(0);
  });

  it("rejects an empty file", async () => {
    const file = new File([], "empty.json", { type: "application/json" });
    await expect(importWorkspace(file, SCOPE, "replace")).rejects.toBeInstanceOf(
      WorkspaceImportError,
    );
  });

  it("rejects a file over the size limit", async () => {
    const bigContent = "a".repeat(MAX_FILE_SIZE_BYTES + 1);
    const file = new File([bigContent], "big.json", { type: "application/json" });
    await expect(importWorkspace(file, SCOPE, "replace")).rejects.toBeInstanceOf(
      WorkspaceImportError,
    );
  });

  it("rejects a file with invalid JSON", async () => {
    const file = makeMockFile("{ not valid json }");
    await expect(importWorkspace(file, SCOPE, "replace")).rejects.toBeInstanceOf(
      WorkspaceImportError,
    );
  });

  it("rejects a structurally valid JSON file that is not a backup", async () => {
    const file = makeMockFile(JSON.stringify({ hello: "world" }));
    await expect(importWorkspace(file, SCOPE, "replace")).rejects.toBeInstanceOf(
      WorkspaceImportError,
    );
  });

  it("rejects a file with binary content", async () => {
    const binary = new Uint8Array([0xff, 0xfe, 0x00, 0x01]);
    const file = new File([binary], "bad.json", { type: "application/json" });
    await expect(importWorkspace(file, SCOPE, "replace")).rejects.toBeInstanceOf(
      WorkspaceImportError,
    );
  });
});

// ---------------------------------------------------------------------------
// No-secrets assertion
// ---------------------------------------------------------------------------

describe("backupContainsNoSecrets", () => {
  it("returns true for a normal backup", () => {
    const backup = makeValidBackup();
    expect(backupContainsNoSecrets(backup)).toBe(true);
  });

  it("returns false when a 'token' field is present", () => {
    const backup = makeValidBackup();
    // Manually inject a secret-looking key
    (backup.data as unknown as Record<string, unknown>).token = "abc123";
    expect(backupContainsNoSecrets(backup)).toBe(false);
  });

  it("returns false when a 'totpSecret' field is present", () => {
    const backup = makeValidBackup();
    (backup.data as unknown as Record<string, unknown>).totpSecret = "JBSWY3DPEHPK3PXP";
    expect(backupContainsNoSecrets(backup)).toBe(false);
  });

  it("returns false when a 'password' field is present", () => {
    const backup = makeValidBackup();
    (backup.data as unknown as Record<string, unknown>).password = "hunter2";
    expect(backupContainsNoSecrets(backup)).toBe(false);
  });
});
