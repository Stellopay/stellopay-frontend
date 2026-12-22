/**
 * Security and Activity Audit Log type definitions.
 *
 * Defines the schema for append-only audit events stored locally
 * in versioned safeStorage, tracking security-sensitive user actions
 * (wallet connections, credentials, 2FA, and API keys).
 */

export type AuditEventType =
  | "wallet_connected"
  | "wallet_disconnected"
  | "password_changed"
  | "two_factor_enabled"
  | "two_factor_disabled"
  | "api_key_created"
  | "api_key_revoked"
  | "api_key_rotated"
  | "agreement_created"
  | "agreement_activated"
  | "agreement_cancelled"
  | "dispute_raised"
  | "dispute_resolved"
  | "multisig_config_changed"
  | "arbiter_set";

export type AuditEventSeverity = "info" | "warning" | "critical";

/**
 * Where an audit event originated. Local events are stored in this browser's
 * safeStorage ring buffer; chain events are decoded from the authoritative
 * lifecycle audit trail kept by stello_pay_contract.
 */
export type AuditEventSource = "chain" | "local";

export interface AuditEvent {
  id: string;
  timestamp: string; // ISO 8601 UTC
  type: AuditEventType;
  summary: string;
  severity?: AuditEventSeverity;
  details?: Record<string, string | number | boolean | null | undefined>;
  /** Defaults to "local" for events recorded before on-chain support. */
  source?: AuditEventSource;
  /** Agreement id when the event is tied to an agreement (on-chain entries). */
  agreementId?: string;
}

export type AuditEventInput = {
  type: AuditEventType;
  summary: string;
  severity?: AuditEventSeverity;
  details?: Record<string, unknown>;
  timestamp?: string;
  id?: string;
  source?: AuditEventSource;
  agreementId?: string;
};

export interface AuditLogFilterOptions {
  type?: AuditEventType | "all";
  startDate?: string | null;
  endDate?: string | null;
  searchQuery?: string;
}
