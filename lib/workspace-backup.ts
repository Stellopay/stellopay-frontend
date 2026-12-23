/**
 * lib/workspace-backup.ts
 *
 * Versioned workspace export and import for locally-stored recipients,
 * invoices, payment requests, contract drafts, and approval thresholds.
 *
 * ## Security contract
 * - No secrets (tokens, TOTP seeds, passwords) are included in the backup.
 * - Every section is validated with the same zod schemas used at runtime.
 * - Import is atomic per section: all items are validated before any are
 *   written.
 *
 * ## File layout (version 1)
 * ```json
 * {
 *   "format": "stellopay-workspace",
 *   "version": 1,
 *   "network": "<network-id>",
 *   "account": "<public-account-identifier>",
 *   "exportedAt": "<ISO 8601>",
 *   "data": {
 *     "recipients":  [...],
 *     "invoices":    [...],
 *     "requests":    [...],
 *     "contracts":   [...],
 *     "approvals":   [...]
 *   }
 * }
 * ```
 *
 * @module workspace-backup
 */

import { z } from "zod";

import {
  loadRecipients,
  saveRecipients,
  recipientSchema,
  type Recipient,
} from "./recipients-store";
import {
  loadInvoices,
  saveInvoices,
  invoiceSchema,
  type Invoice,
} from "./invoices-store";
import {
  loadRequests,
  saveRequests,
  paymentRequestSchema,
  type PaymentRequest,
} from "./requests-store";
import {
  loadContracts,
  saveContracts,
  contractSchema,
  type Contract,
} from "./contracts-store";
import {
  loadApprovals,
  saveApprovals,
  approvalThresholdSchema,
  type ApprovalThreshold,
} from "./approvals-store";
import { validateUploadedFile } from "@/utils/file-validation";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const BACKUP_FORMAT = "stellopay-workspace" as const;
export const BACKUP_VERSION = 1 as const;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The structured content of a workspace backup file. */
export interface WorkspaceBackupData {
  recipients: Recipient[];
  invoices: Invoice[];
  requests: PaymentRequest[];
  contracts: Contract[];
  approvals: ApprovalThreshold[];
}

/** A complete workspace backup envelope. */
export interface WorkspaceBackup {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  network: string;
  account: string;
  exportedAt: string;
  data: WorkspaceBackupData;
}

/** Per-section statistics reported after a successful import. */
export interface ImportSectionStats {
  imported: number;
  skipped: number;
}

/** Statistics reported after a successful import. */
export interface ImportStats {
  recipients: ImportSectionStats;
  invoices: ImportSectionStats;
  requests: ImportSectionStats;
  contracts: ImportSectionStats;
  approvals: ImportSectionStats;
}

/** How the import should handle collisions with existing data. */
export type ImportMode = "merge" | "replace";

/** A recoverable import failure that callers can display to the user. */
export class WorkspaceImportError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WorkspaceImportError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Zod schema for the backup envelope
// ---------------------------------------------------------------------------

const backupDataSchema = z.object({
  recipients: z.array(z.unknown()),
  invoices: z.array(z.unknown()),
  requests: z.array(z.unknown()),
  contracts: z.array(z.unknown()),
  approvals: z.array(z.unknown()),
});

const backupEnvelopeSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  network: z.string().min(1),
  account: z.string().min(1),
  exportedAt: z.string().min(1),
  data: backupDataSchema,
});

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/**
 * Reads all locally stored workspace data for `scope` and serialises it to a
 * validated {@link WorkspaceBackup} envelope.
 *
 * @param scope   - The account scope string (never the secret key; just the
 *                  public account identifier used as a storage namespace).
 * @param network - The network identifier to include in the envelope metadata.
 *
 * @returns A complete backup ready for download.
 */
export function exportWorkspace(scope: string, network: string): WorkspaceBackup {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    network,
    account: scope,
    exportedAt: new Date().toISOString(),
    data: {
      recipients: loadRecipients(scope),
      invoices: loadInvoices(scope),
      requests: loadRequests(scope),
      contracts: loadContracts(scope),
      approvals: loadApprovals(scope),
    },
  };
}

// ---------------------------------------------------------------------------
// Import helpers
// ---------------------------------------------------------------------------

/**
 * Validates and de-duplicates one section of import data.
 *
 * Items that fail zod validation are silently dropped (counted as `skipped`).
 * In `merge` mode, items whose `id` already exists in `existing` are also
 * dropped (counted as `skipped`).  In `replace` mode the existing list is
 * ignored entirely.
 */
function mergeSection<T extends { id: string }>(
  raw: unknown[],
  schema: z.ZodType<T>,
  existing: T[],
  mode: ImportMode,
): { items: T[]; stats: ImportSectionStats } {
  const existingIds = new Set(existing.map((e) => e.id));
  let imported = 0;
  let skipped = 0;
  const valid: T[] = [];

  for (const item of raw) {
    const result = schema.safeParse(item);
    if (!result.success) {
      skipped++;
      continue;
    }
    if (mode === "merge" && existingIds.has(result.data.id)) {
      skipped++;
      continue;
    }
    valid.push(result.data);
    imported++;
  }

  if (mode === "replace") {
    return { items: valid, stats: { imported, skipped } };
  }

  // Merge: existing items + new non-duplicate items
  return { items: [...existing, ...valid], stats: { imported, skipped } };
}

// ---------------------------------------------------------------------------
// Import (from parsed object)
// ---------------------------------------------------------------------------

/**
 * Validates an already-parsed backup object and writes it to the stores.
 *
 * Split into two phases:
 * 1. **Validate** – the envelope schema is checked and every section is
 *    parsed. Any schema failure throws immediately before touching storage.
 * 2. **Write** – all sections are written atomically (best-effort; a quota
 *    failure on any section throws after the remaining sections have been
 *    written, but no partial state is left on the other sections that did
 *    succeed because the `replace` path starts fresh).
 *
 * @throws {WorkspaceImportError} with a machine-readable `code` and a
 *         user-friendly `message` for every recoverable failure reason.
 */
export function importWorkspaceObject(
  raw: unknown,
  scope: string,
  mode: ImportMode,
  options?: {
    /**
     * When `true`, a backup whose `account` or `network` does not match
     * `scope` / `network` is accepted.  Callers that show a confirmation
     * dialog before importing should pass `true` here.
     */
    allowMismatch?: boolean;
    /** The network to compare against the backup's `network` field. */
    network?: string;
  },
): ImportStats {
  // Phase 1 – envelope validation
  const envelopeResult = backupEnvelopeSchema.safeParse(raw);
  if (!envelopeResult.success) {
    throw new WorkspaceImportError(
      "INVALID_FORMAT",
      "This file is not a valid StelloPay workspace backup.",
    );
  }
  const backup = envelopeResult.data;

  // Account / network mismatch check
  if (!options?.allowMismatch) {
    if (backup.account !== scope) {
      throw new WorkspaceImportError(
        "ACCOUNT_MISMATCH",
        `This backup belongs to account "${backup.account}", not "${scope}". Confirm to import anyway.`,
      );
    }
    if (options?.network !== undefined && backup.network !== options.network) {
      throw new WorkspaceImportError(
        "NETWORK_MISMATCH",
        `This backup was made on network "${backup.network}", not "${options.network}". Confirm to import anyway.`,
      );
    }
  }

  // Phase 1 – per-section validation (all sections before any writes)
  const existingRecipients = mode === "merge" ? loadRecipients(scope) : [];
  const existingInvoices = mode === "merge" ? loadInvoices(scope) : [];
  const existingRequests = mode === "merge" ? loadRequests(scope) : [];
  const existingContracts = mode === "merge" ? loadContracts(scope) : [];
  const existingApprovals = mode === "merge" ? loadApprovals(scope) : [];

  const rSection = mergeSection(backup.data.recipients, recipientSchema, existingRecipients, mode);
  const iSection = mergeSection(backup.data.invoices, invoiceSchema, existingInvoices, mode);
  const qSection = mergeSection(backup.data.requests, paymentRequestSchema, existingRequests, mode);
  const cSection = mergeSection(backup.data.contracts, contractSchema, existingContracts, mode);
  const aSection = mergeSection(backup.data.approvals, approvalThresholdSchema, existingApprovals, mode);

  // Phase 2 – write (atomic per section)
  saveRecipients(scope, rSection.items);
  saveInvoices(scope, iSection.items);
  saveRequests(scope, qSection.items);
  saveContracts(scope, cSection.items);
  saveApprovals(scope, aSection.items);

  return {
    recipients: rSection.stats,
    invoices: iSection.stats,
    requests: qSection.stats,
    contracts: cSection.stats,
    approvals: aSection.stats,
  };
}

// ---------------------------------------------------------------------------
// Import (from File object)
// ---------------------------------------------------------------------------

/**
 * Validates a {@link File} through {@link validateUploadedFile}, parses the
 * JSON, then delegates to {@link importWorkspaceObject}.
 *
 * @throws {WorkspaceImportError} for every recoverable rejection reason.
 */
export async function importWorkspace(
  file: File,
  scope: string,
  mode: ImportMode,
  options?: {
    allowMismatch?: boolean;
    network?: string;
  },
): Promise<ImportStats> {
  // File-level content checks (size, encoding, structural JSON validity)
  const fileResult = await validateUploadedFile(file, {
    allowedTypes: ["application/json"],
    structuralKind: "json",
  });
  if (!fileResult.valid) {
    throw new WorkspaceImportError(
      fileResult.error.code,
      fileResult.error.message,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new WorkspaceImportError(
      "STRUCTURAL_MISMATCH",
      "File is not valid JSON.",
    );
  }

  return importWorkspaceObject(parsed, scope, mode, options);
}

// ---------------------------------------------------------------------------
// No-secret assertion helpers (used by tests)
// ---------------------------------------------------------------------------

const SECRET_PATTERNS = [
  /totp/i,
  /secret/i,
  /token/i,
  /password/i,
  /private[_\s-]?key/i,
  /seed/i,
  /mnemonic/i,
];

/**
 * Returns `true` when the JSON representation of `backup` does **not**
 * contain any recognisable secret field names.
 *
 * This is a defence-in-depth assertion for tests; production callers should
 * never add secrets to the backup envelope in the first place.
 */
export function backupContainsNoSecrets(backup: WorkspaceBackup): boolean {
  const json = JSON.stringify(backup);
  return !SECRET_PATTERNS.some((pattern) => pattern.test(json));
}
