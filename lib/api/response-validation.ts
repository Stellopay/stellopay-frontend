/** Runtime validation for data received from API and realtime transports. */
import { z, ZodError } from "zod";

import type {
  AccountSummary,
  CursorPaginatedTransactions,
  PaginatedTransactions,
} from "./transactions";
// NOTE: CursorPaginatedTransactions.total is nullable because Horizon does not
// expose a total count for an account's payment history.
import type { Transaction } from "@/types/transaction";
import type { NotificationItem } from "@/types/notification-item";
import type { ProfileData } from "@/types/profile";

/** A recoverable error: callers may show an error state and safely retry. */
export class ApiResponseValidationError extends Error {
  readonly code = "INVALID_API_RESPONSE" as const;
  readonly issues: ReadonlyArray<{ path: string; message: string }>;

  constructor(resource: string, error: ZodError) {
    super(`Received an invalid ${resource} response. Please try again.`);
    this.name = "ApiResponseValidationError";
    this.issues = error.issues.map((issue) => ({
      path: issue.path.join(".") || "response",
      message: issue.message,
    }));
  }
}

const nonEmptyString = z.string().trim().min(1);
const finiteNumber = z.number().refine(Number.isFinite, "Expected a finite number");
const isoDateTime = nonEmptyString.refine(
  (value) => !Number.isNaN(Date.parse(value)),
  "Expected an ISO date-time string",
);

// z.object strips unknown keys by default. This lets a partially deployed API
// add fields without making the UI depend on them.
const transactionSchema = z.object({
  id: nonEmptyString, type: nonEmptyString, txId: nonEmptyString,
  address: nonEmptyString, date: nonEmptyString, time: nonEmptyString,
  token: nonEmptyString, amount: finiteNumber, status: nonEmptyString,
  statusColor: z.enum(["success", "warning", "destructive"]), memo: z.string().optional(),
  counterparty: nonEmptyString.optional(), fee: nonEmptyString.optional(),
  hash: nonEmptyString.optional(), tags: z.array(nonEmptyString).optional(),
});
const paginatedTransactionsSchema = z.object({
  data: z.array(transactionSchema),
  total: z.number().int().nonnegative().nullable(),
  page: z.number().int().positive(), pageSize: z.number().int().positive(),
  totalPages: z.number().int().positive(),
});
const cursorPaginatedTransactionsSchema = z.object({
  data: z.array(transactionSchema),
  total: z.number().int().nonnegative().nullable(),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});
/** Horizon asset discriminators accepted from the accounts endpoint. */
export const HORIZON_ASSET_TYPES = [
  "native",
  "credit_alphanum4",
  "credit_alphanum12",
  "liquidity_pool_shares",
] as const;
export type HorizonAssetType = (typeof HORIZON_ASSET_TYPES)[number];

const accountBalanceSchema = z.object({
  assetCode: nonEmptyString,
  assetType: z.enum(HORIZON_ASSET_TYPES),
  assetIssuer: z.string().nullable(),
  balance: z.string(),
  limit: z.string().nullable(),
  isAuthorized: z.boolean().nullable(),
  buyingLiabilities: z.string(),
  sellingLiabilities: z.string(),
});
const accountSummarySchema = z.object({
  balance: nonEmptyString, balanceRaw: finiteNumber, paidThisMonth: nonEmptyString,
  paidThisMonthCount: z.number().int().nonnegative(), toBePaid: nonEmptyString,
  toBePaidCount: z.number().int().nonnegative(), walletAddress: nonEmptyString,
  // Newer fields carry defaults so an older (untagged) stream payload is still
  // accepted and is explicitly treated as demo data by consumers.
  source: z.enum(["horizon", "mock"]).default("mock"),
  network: z.string().default(""),
  nativeBalance: z.string().default("0"),
  subentryCount: z.number().int().nonnegative().default(0),
  spendableBalance: z.string().default("0"),
  isUnfunded: z.boolean().default(false),
  balances: z.array(accountBalanceSchema).default([]),
  trustlines: z.array(accountBalanceSchema).default([]),
});

/**
 * Horizon amounts are decimal strings with at most seven fractional digits.
 * Rejecting scientific notation here keeps downstream arithmetic exact.
 */
const horizonAmount = z.string().regex(/^\d+(?:\.\d{1,7})?$/, "Expected a Horizon decimal amount string");
const horizonBalanceSchema = z.object({
  asset_type: z.enum(HORIZON_ASSET_TYPES),
  asset_code: z.string().optional(),
  asset_issuer: z.string().optional(),
  liquidity_pool_id: z.string().optional(),
  balance: horizonAmount,
  limit: horizonAmount.optional(),
  buying_liabilities: horizonAmount.optional(),
  selling_liabilities: horizonAmount.optional(),
  is_authorized: z.boolean().optional(),
});
const horizonAccountSchema = z.object({
  id: nonEmptyString,
  account_id: nonEmptyString,
  sequence: z.string().regex(/^\d+$/).optional(),
  subentry_count: z.number().int().nonnegative(),
  balances: z.array(horizonBalanceSchema),
});
export type RawHorizonAccount = z.infer<typeof horizonAccountSchema>;

// ── Horizon payments / transactions (history) ──────────────────────────────

export const HORIZON_PAYMENT_TYPES = [
  "payment",
  "create_account",
  "path_payment_strict_receive",
  "path_payment_strict_send",
  "account_merge",
] as const;
export type HorizonPaymentType = (typeof HORIZON_PAYMENT_TYPES)[number];

const nullableString = z.string().nullable().optional();

/**
 * The `transaction` object embedded by `?join=transactions`. Only the fields
 * the transaction history UI needs are kept; unknown keys are stripped.
 */
const horizonJoinedTransactionSchema = z.object({
  id: nonEmptyString.optional(),
  hash: nonEmptyString.optional(),
  paging_token: z.string().optional(),
  successful: z.boolean().optional(),
  created_at: isoDateTime.optional(),
  source_account: z.string().optional(),
  fee_account: z.string().optional(),
  fee_charged: z.string().regex(/^\d+$/).optional(),
  max_fee: z.string().regex(/^\d+$/).optional(),
  memo_type: z.string().optional(),
  memo: nullableString,
});
export type RawHorizonJoinedTransaction = z.infer<
  typeof horizonJoinedTransactionSchema
>;

const horizonPaymentSchema = z
  .object({
    id: nonEmptyString,
    paging_token: nonEmptyString,
    type: z.enum(HORIZON_PAYMENT_TYPES),
    created_at: isoDateTime,
    transaction_hash: nonEmptyString,
    transaction_successful: z.boolean().optional(),
    source_account: z.string().optional(),
    transaction: horizonJoinedTransactionSchema.optional(),
    // payment / path payments
    from: z.string().optional(),
    to: z.string().optional(),
    amount: horizonAmount.optional(),
    asset_type: z.enum(HORIZON_ASSET_TYPES).optional(),
    asset_code: z.string().optional(),
    asset_issuer: z.string().optional(),
    source_amount: horizonAmount.optional(),
    source_asset_type: z.enum(HORIZON_ASSET_TYPES).optional(),
    source_asset_code: z.string().optional(),
    source_asset_issuer: z.string().optional(),
    destination_amount: horizonAmount.optional(),
    destination_asset_type: z.enum(HORIZON_ASSET_TYPES).optional(),
    destination_asset_code: z.string().optional(),
    destination_asset_issuer: z.string().optional(),
    // create_account
    starting_balance: horizonAmount.optional(),
    funder: z.string().optional(),
    // create_account / account_merge
    account: z.string().optional(),
    // account_merge
    into: z.string().optional(),
  })
  .superRefine((payment, ctx) => {
    const requireField = (field: keyof typeof payment, message: string) => {
      const value = payment[field];
      if (typeof value !== "string" || value.trim() === "") {
        ctx.addIssue({ code: "custom", path: [field], message });
      }
    };

    switch (payment.type) {
      case "payment":
      case "path_payment_strict_receive":
      case "path_payment_strict_send":
        requireField("from", "Expected a payment sender");
        requireField("to", "Expected a payment recipient");
        requireField("amount", "Expected a payment amount");
        break;
      case "create_account":
        requireField("funder", "Expected a funder");
        requireField("account", "Expected a created account");
        requireField("starting_balance", "Expected a starting balance");
        break;
      case "account_merge":
        requireField("account", "Expected a merged account");
        requireField("into", "Expected a merge destination");
        break;
    }
  });
export type RawHorizonPayment = z.infer<typeof horizonPaymentSchema>;

const horizonPaymentsPageSchema = z.object({
  _embedded: z.object({ records: z.array(horizonPaymentSchema) }),
  _links: z
    .object({
      next: z.object({ href: z.string() }).optional(),
      prev: z.object({ href: z.string() }).optional(),
    })
    .optional(),
});
export type RawHorizonPaymentsPage = z.infer<typeof horizonPaymentsPageSchema>;

const horizonTransactionSchema = z.object({
  id: nonEmptyString.optional(),
  hash: nonEmptyString,
  paging_token: z.string().optional(),
  successful: z.boolean().optional(),
  created_at: isoDateTime,
  source_account: nonEmptyString,
  fee_account: z.string().optional(),
  fee_charged: z.string().regex(/^\d+$/).optional(),
  max_fee: z.string().regex(/^\d+$/).optional(),
  operation_count: z.number().int().nonnegative().optional(),
  memo_type: z.string().optional(),
  memo: nullableString,
});
export type RawHorizonTransaction = z.infer<typeof horizonTransactionSchema>;
// Profile strings are deliberately plain `z.string()` rather than
// `nonEmptyString`: a half-completed profile is a legitimate server state and
// the form must render it rather than reject the whole response. What is
// validated is the *shape* — every field must be present and be a string.
const profileSchema = z.object({
  firstName: z.string(),
  lastName: z.string(),
  displayName: z.string(),
  email: z.string(),
  timezone: z.string(),
  currency: z.string(),
  legalEntity: z.string(),
  billingCountry: z.string(),
});
const notificationSchema = z.object({
  id: nonEmptyString, title: nonEmptyString, message: nonEmptyString, read: z.boolean(),
  timestamp: isoDateTime.optional(), category: z.string().optional(), readAt: isoDateTime.optional(),
});

function parse<T>(schema: z.ZodType<T>, input: unknown, resource: string): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiResponseValidationError(resource, result.error);
  return result.data;
}

export const parseTransaction = (input: unknown): Transaction => parse(transactionSchema, input, "transaction");
export const parsePaginatedTransactions = (input: unknown): PaginatedTransactions => parse(paginatedTransactionsSchema, input, "transactions");
export const parseCursorPaginatedTransactions = (input: unknown): CursorPaginatedTransactions => parse(cursorPaginatedTransactionsSchema, input, "transactions");
export const parseAccountSummary = (input: unknown): AccountSummary => parse(accountSummarySchema, input, "account summary");
export const parseHorizonAccount = (input: unknown): RawHorizonAccount => parse(horizonAccountSchema, input, "Horizon account");
export const parseHorizonPaymentsPage = (input: unknown): RawHorizonPaymentsPage =>
  parse(horizonPaymentsPageSchema, input, "Horizon payments page");
export const parseHorizonTransaction = (input: unknown): RawHorizonTransaction =>
  parse(horizonTransactionSchema, input, "Horizon transaction");
export const parseNotifications = (input: unknown): NotificationItem[] => parse(z.array(notificationSchema), input, "notifications");
export const parseNotification = (input: unknown): NotificationItem => parse(notificationSchema, input, "notification");
export const parseProfile = (input: unknown): ProfileData => parse(profileSchema, input, "profile");

const streamEnvelopeSchema = z.object({ type: z.enum(["transaction", "account-summary", "notification"]), payload: z.unknown() });
export type ValidatedStreamPayload =
  | { type: "transaction"; payload: Transaction }
  | { type: "account-summary"; payload: AccountSummary }
  | { type: "notification"; payload: NotificationItem };

/** Validate a realtime envelope before a subscriber is allowed to update state. */
export function parseStreamPayload(input: unknown): ValidatedStreamPayload {
  const envelope = parse(streamEnvelopeSchema, input, "stream");
  switch (envelope.type) {
    case "transaction": return { type: envelope.type, payload: parseTransaction(envelope.payload) };
    case "account-summary": return { type: envelope.type, payload: parseAccountSummary(envelope.payload) };
    case "notification": return { type: envelope.type, payload: parseNotification(envelope.payload) };
  }
}
