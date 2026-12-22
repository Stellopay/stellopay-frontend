"use client";

/**
 * @fileoverview Payer-side SEP-0007 checkout page.
 *
 * Route: /pay?uri=web+stellar:pay?...
 *
 * This page is public — it works signed-out until the wallet connection step,
 * which is required to sign and submit the payment.
 *
 * Flow:
 *  1. Parse and validate the SEP-0007 URI from the `uri` search param.
 *  2. Verify the origin_domain + signature (if present) against the domain's stellar.toml.
 *  3. Display a human-readable review card.
 *  4. Connect wallet (Freighter) if not already connected.
 *  5. User confirms → build, sign, and submit the payment.
 *  6. Show success with transaction hash.
 */

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  Loader2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useWallet } from "@/context/wallet-context";
import { cn } from "@/utils/commonUtils";
import { truncateStellarAddress } from "@/utils/stellarAddress";
import {
  parseSep7Uri,
  verifySep7Signature,
  type ParsedSep7Uri,
  type Sep7VerificationResult,
} from "@/lib/stellar/sep7";
import { loadRecipients } from "@/lib/recipients-store";
import { paySep7, StellarSubmitError } from "@/lib/stellar/submit";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type PageState =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "review"; parsed: ParsedSep7Uri; verification: Sep7VerificationResult; uri: string }
  | { phase: "submitting" }
  | { phase: "success"; txHash: string };

// ---------------------------------------------------------------------------
// Helper: recipient book name lookup
// ---------------------------------------------------------------------------

function useRecipientName(destination: string | undefined): string | null {
  const { address: walletAddress, network } = useWallet();
  if (!destination) return null;

  // Attempt to find a matching recipient in the wallet-scoped store.
  try {
    const scope =
      walletAddress && network
        ? `${network.id}:${walletAddress}`
        : null;
    const recipients = loadRecipients(scope);
    const match = recipients.find(
      (r) => r.address.toUpperCase() === destination.toUpperCase(),
    );
    return match?.name ?? null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

interface VerificationBadgeProps {
  verification: Sep7VerificationResult;
}

function VerificationBadge({ verification }: VerificationBadgeProps) {
  if (verification.status === "signed") {
    return (
      <div
        role="status"
        aria-label="Request is verified"
        className="flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800 dark:border-green-800 dark:bg-green-950/40 dark:text-green-300"
      >
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-green-600 dark:text-green-400" aria-hidden="true" />
        <div>
          <span className="font-semibold">Verified request</span>
          <span className="ml-1 text-green-700 dark:text-green-400">
            — signed by {verification.signingKey.slice(0, 8)}…
          </span>
        </div>
      </div>
    );
  }

  if (verification.status === "invalid") {
    return (
      <div
        role="alert"
        aria-label="Request verification failed"
        className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300"
      >
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
        <div>
          <span className="font-semibold">Verification failed</span>
          <span className="ml-1 text-red-700 dark:text-red-400">
            — {verification.reason}
          </span>
        </div>
      </div>
    );
  }

  // unsigned
  return (
    <div
      role="status"
      aria-label="Unverified request"
      className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
    >
      <Shield className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <div>
        <span className="font-semibold">Unverified request</span>
        <span className="ml-1 text-amber-700 dark:text-amber-400">
          — no origin_domain or signature. Proceed only if you trust the sender.
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Register protocol handler opt-in
// ---------------------------------------------------------------------------

function ProtocolHandlerOptIn() {
  const [registered, setRegistered] = useState(false);
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    // navigator.registerProtocolHandler is only available in secure contexts and not all browsers.
    setSupported(
      typeof navigator !== "undefined" &&
        typeof (navigator as Navigator & { registerProtocolHandler?: unknown }).registerProtocolHandler === "function",
    );
  }, []);

  if (!supported || registered) return null;

  const handleRegister = () => {
    try {
      (navigator as Navigator & { registerProtocolHandler: (scheme: string, url: string, title: string) => void }).registerProtocolHandler(
        "web+stellar",
        `${window.location.origin}/pay?uri=%s`,
        "StelloPay",
      );
      setRegistered(true);
    } catch {
      // Silently ignore — the user may have denied or the browser may not support it.
    }
  };

  return (
    <div className="flex items-start gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900/50 dark:text-zinc-400">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        Make StelloPay your default handler for{" "}
        <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-800">web+stellar:</code> links.{" "}
        <button
          type="button"
          onClick={handleRegister}
          className="underline hover:text-zinc-900 dark:hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-900"
        >
          Register now
        </button>
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export interface PayPageProps {
  /** Override for the SEP-0007 URI (used in tests). */
  uriOverride?: string;
  /** Override for the submit handler (used in tests). */
  onSubmit?: typeof paySep7;
}

export default function PayPage({ uriOverride, onSubmit = paySep7 }: PayPageProps = {}) {
  const searchParams = useSearchParams();
  const rawUri = uriOverride ?? searchParams.get("uri") ?? "";

  const { address, connectFreighter, freighterStatus, network } = useWallet();

  const [state, setState] = useState<PageState>({ phase: "loading" });
  const [editableAmount, setEditableAmount] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const formId = useId();
  const amountInputId = `${formId}-amount`;

  // Look up the recipient name from the address book.
  const destination =
    state.phase === "review" ? state.parsed.destination : undefined;
  const recipientName = useRecipientName(destination);

  // Parse and verify the URI on mount / when rawUri changes.
  useEffect(() => {
    if (!rawUri) {
      setState({ phase: "error", message: "No payment URI provided. Add ?uri=web+stellar:pay?... to the URL." });
      return;
    }

    setState({ phase: "loading" });

    let parsed: ParsedSep7Uri;
    try {
      parsed = parseSep7Uri(rawUri);
    } catch (err) {
      setState({
        phase: "error",
        message:
          err instanceof Error
            ? `Invalid SEP-0007 URI: ${err.message}`
            : "Invalid SEP-0007 URI.",
      });
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    // Set initial editable amount from parsed URI (or leave empty if none).
    setEditableAmount(parsed.amount ?? "");

    verifySep7Signature(rawUri, controller.signal).then((verification) => {
      if (controller.signal.aborted) return;
      setState({ phase: "review", parsed, verification, uri: rawUri });
    });

    return () => {
      controller.abort();
    };
  }, [rawUri]);

  const handlePay = useCallback(async () => {
    if (state.phase !== "review" || !address) return;

    const { parsed } = state;

    // Determine the amount: use the URI amount if present, otherwise the user-entered amount.
    const amount = parsed.amount ?? editableAmount.trim();
    if (!amount || isNaN(Number(amount)) || Number(amount) <= 0) {
      setState({
        phase: "error",
        message: "Enter a valid positive amount before confirming.",
      });
      return;
    }

    setState({ phase: "submitting" });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await onSubmit({
        senderAddress: address,
        destination: parsed.destination,
        amount,
        assetCode: parsed.assetCode ?? "XLM",
        assetIssuer: parsed.assetIssuer,
        memo: parsed.memo,
        memoType: parsed.memoType,
        network,
        signal: controller.signal,
      });
      setState({ phase: "success", txHash: result.txHash });
    } catch (err) {
      if (controller.signal.aborted) return;
      const message =
        err instanceof StellarSubmitError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Payment failed. Please try again.";
      setState({
        phase: "error",
        message,
      });
    }
  }, [state, address, editableAmount, onSubmit, network]);

  // ── Render: loading ──────────────────────────────────────────────────────
  if (state.phase === "loading") {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-zinc-500 dark:text-zinc-400">
          <Loader2 className="h-8 w-8 animate-spin" aria-hidden="true" />
          <p>Verifying payment request…</p>
        </div>
      </div>
    );
  }

  // ── Render: error ────────────────────────────────────────────────────────
  if (state.phase === "error") {
    return (
      <div className="mx-auto w-full max-w-lg px-4 py-12">
        <Card
          role="alert"
          className="border-red-200 dark:border-red-800"
          data-testid="pay-error-card"
        >
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-red-700 dark:text-red-400">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              Payment Request Error
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-zinc-700 dark:text-zinc-300" data-testid="pay-error-message">
              {state.message}
            </p>
          </CardContent>
          <CardFooter>
            <Button variant="outline" onClick={() => window.history.back()}>
              Go back
            </Button>
          </CardFooter>
        </Card>
      </div>
    );
  }

  // ── Render: success ──────────────────────────────────────────────────────
  if (state.phase === "success") {
    const horizonBase =
      network.id === "testnet"
        ? "https://stellar.expert/explorer/testnet"
        : network.id === "futurenet"
          ? "https://stellar.expert/explorer/futurenet"
          : "https://stellar.expert/explorer/public";

    return (
      <div className="mx-auto w-full max-w-lg px-4 py-12">
        <Card
          className="border-green-200 dark:border-green-800"
          data-testid="pay-success-card"
        >
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-green-700 dark:text-green-400">
              <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
              Payment Sent
            </CardTitle>
            <CardDescription>Your payment has been submitted to the Stellar network.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-700 dark:bg-zinc-900/50">
              <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Transaction Hash
              </p>
              <p
                data-testid="pay-tx-hash"
                className="mt-1 break-all font-mono text-sm text-zinc-900 dark:text-white"
              >
                {state.txHash}
              </p>
            </div>
            <a
              href={`${horizonBase}/tx/${state.txHash}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-sm text-blue-600 hover:underline dark:text-blue-400"
            >
              View on Stellar Expert
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ── Render: submitting ───────────────────────────────────────────────────
  if (state.phase === "submitting") {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-zinc-500 dark:text-zinc-400">
          <Loader2 className="h-8 w-8 animate-spin" aria-hidden="true" />
          <p>Signing and submitting payment…</p>
        </div>
      </div>
    );
  }

  // ── Render: review ───────────────────────────────────────────────────────
  const { parsed, verification, uri } = state;
  const amountFixed = Boolean(parsed.amount);

  return (
    <div className="mx-auto w-full max-w-lg px-4 py-8" data-testid="pay-review-page">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-white">Review Payment Request</h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Confirm the details before sending. You will be asked to sign in Freighter.
        </p>
      </div>

      {/* Verification badge */}
      <div className="mb-4">
        <VerificationBadge verification={verification} />
      </div>

      {/* Review card */}
      <Card
        className="mb-4 border-zinc-200 dark:border-zinc-800"
        data-testid="pay-review-card"
      >
        <CardHeader>
          <CardTitle className="text-base text-zinc-900 dark:text-white">Payment Details</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="space-y-3 divide-y divide-zinc-100 dark:divide-zinc-800">

            {/* Destination */}
            <div className="flex flex-col gap-0.5 pt-3 first:pt-0">
              <dt className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Recipient
              </dt>
              <dd
                data-testid="pay-destination"
                className="font-mono text-sm text-zinc-900 dark:text-white break-all"
              >
                {parsed.destination}
                {recipientName && (
                  <span className="ml-2 font-sans font-medium text-zinc-500 dark:text-zinc-400">
                    ({recipientName})
                  </span>
                )}
              </dd>
            </div>

            {/* Amount */}
            <div className="flex flex-col gap-1 pt-3">
              <dt className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Amount
              </dt>
              {amountFixed ? (
                <dd
                  data-testid="pay-amount"
                  className="text-lg font-semibold text-zinc-900 dark:text-white"
                >
                  {parsed.amount} {parsed.assetCode ?? "XLM"}
                </dd>
              ) : (
                <dd>
                  <Label htmlFor={amountInputId} className="sr-only">
                    Amount
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id={amountInputId}
                      data-testid="pay-amount-input"
                      type="text"
                      inputMode="decimal"
                      placeholder="0.0000000"
                      value={editableAmount}
                      onChange={(e) => setEditableAmount(e.target.value)}
                      className="max-w-[12rem]"
                      aria-label={`Amount in ${parsed.assetCode ?? "XLM"}`}
                    />
                    <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      {parsed.assetCode ?? "XLM"}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                    The request does not specify an amount. Enter the amount you wish to pay.
                  </p>
                </dd>
              )}
            </div>

            {/* Asset / Issuer */}
            {parsed.assetCode && parsed.assetIssuer && (
              <div className="flex flex-col gap-0.5 pt-3">
                <dt className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Asset Issuer
                </dt>
                <dd
                  data-testid="pay-issuer"
                  className="font-mono text-sm text-zinc-900 dark:text-white break-all"
                >
                  {parsed.assetIssuer}
                </dd>
              </div>
            )}

            {/* Memo */}
            {parsed.memo && (
              <div className="flex flex-col gap-0.5 pt-3">
                <dt className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Memo
                  {parsed.memoType && (
                    <span className="ml-1 normal-case text-zinc-400">({parsed.memoType})</span>
                  )}
                </dt>
                <dd
                  data-testid="pay-memo"
                  className="text-sm text-zinc-900 dark:text-white"
                >
                  {parsed.memo}
                </dd>
              </div>
            )}

            {/* Message */}
            {parsed.message && (
              <div className="flex flex-col gap-0.5 pt-3">
                <dt className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Message from requester
                </dt>
                <dd
                  data-testid="pay-message"
                  className="text-sm text-zinc-700 dark:text-zinc-300"
                >
                  {parsed.message}
                </dd>
              </div>
            )}

            {/* Origin domain */}
            {parsed.originDomain && (
              <div className="flex flex-col gap-0.5 pt-3">
                <dt className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Origin Domain
                </dt>
                <dd
                  data-testid="pay-origin-domain"
                  className="text-sm text-zinc-900 dark:text-white"
                >
                  {parsed.originDomain}
                </dd>
              </div>
            )}
          </dl>
        </CardContent>

        <CardFooter
          className={cn(
            "flex flex-col gap-3 border-t border-zinc-100 pt-4 dark:border-zinc-800",
            address ? "" : "items-start",
          )}
        >
          {!address ? (
            /* Wallet not connected */
            <div className="w-full space-y-3">
              <p className="text-sm text-zinc-600 dark:text-zinc-400">
                Connect your Freighter wallet to sign and submit this payment.
              </p>
              <Button
                data-testid="pay-connect-wallet"
                className="w-full"
                onClick={() => void connectFreighter()}
                disabled={freighterStatus === "connecting"}
              >
                {freighterStatus === "connecting" ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                    Connecting…
                  </>
                ) : (
                  <>
                    <Wallet className="mr-2 h-4 w-4" aria-hidden="true" />
                    Connect Freighter
                  </>
                )}
              </Button>
              {freighterStatus === "not_installed" && (
                <p className="text-xs text-red-600 dark:text-red-400">
                  Freighter is not installed.{" "}
                  <a
                    href="https://freighter.app"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    Install it here
                  </a>
                  .
                </p>
              )}
              {freighterStatus === "rejected" && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  You rejected the connection request.
                </p>
              )}
            </div>
          ) : (
            /* Wallet connected → show confirm button */
            <div className="flex w-full flex-col gap-3">
              <div className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900/50 dark:text-zinc-400">
                Paying from:{" "}
                <span className="font-mono font-medium text-zinc-900 dark:text-white">
                  {truncateStellarAddress(address, 8, 8)}
                </span>
              </div>
              <Button
                data-testid="pay-confirm-button"
                className="w-full"
                onClick={() => void handlePay()}
              >
                Confirm & Pay
              </Button>
            </div>
          )}
        </CardFooter>
      </Card>

      {/* Protocol handler opt-in */}
      <ProtocolHandlerOptIn />
    </div>
  );
}
