"use client";

/**
 * @fileoverview FiatLine — inline fiat equivalent display with stale/unavailable states.
 *
 * Renders a single line:  "≈ $1.53  (price as of 12:13 PM)"
 * or an explicit "Price unavailable" / "Price data stale" badge when appropriate.
 *
 * Usage:
 * ```tsx
 * <FiatLine amount="12.5" assetCode="XLM" />
 * ```
 */

import React from "react";
import { useFiatValue } from "@/hooks/useFiatValue";
import { formatFiatValue, formatPriceTimestamp } from "@/utils/formatUtils";

export interface FiatLineProps {
  /** Decimal string of the asset amount (e.g. "12.5"). */
  amount: string | number;
  /** Asset code (e.g. "XLM", "USDC"). */
  assetCode: string;
  /** Extra CSS class applied to the wrapper element. */
  className?: string;
}

/**
 * Renders the fiat equivalent of an on-chain amount using the price oracle.
 *
 * - Shows nothing (renders null) when the oracle is unavailable or the pair
 *   is not configured — no silent fallback.
 * - Shows a "Price data stale" badge when the oracle rejected the price.
 * - Shows a "Price unavailable" badge for missing/disabled pairs.
 * - Shows "≈ $X.XX  (price as of HH:MM AM/PM)" for a fresh price.
 */
export function FiatLine({ amount, assetCode, className }: FiatLineProps) {
  const { fiatAmount, quoteCurrency, status, timestamp } = useFiatValue(
    amount,
    assetCode,
  );

  if (status === "unavailable" || status === "loading") {
    // Don't render anything while loading or when no oracle is configured —
    // avoids layout shift.
    return null;
  }

  if (status === "stale") {
    return (
      <span
        role="status"
        aria-live="polite"
        data-testid="fiat-line-stale"
        className={`inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400 ${className ?? ""}`}
      >
        <span aria-hidden="true">⚠</span>
        Price data stale
      </span>
    );
  }

  if (status === "missing" || status === "disabled" || status === "error") {
    return (
      <span
        role="status"
        aria-live="polite"
        data-testid="fiat-line-unavailable"
        className={`inline-flex items-center gap-1 text-xs text-zinc-400 dark:text-zinc-500 ${className ?? ""}`}
      >
        Price unavailable
      </span>
    );
  }

  if (status === "ok" && fiatAmount !== null && quoteCurrency) {
    const formattedFiat = formatFiatValue(fiatAmount, quoteCurrency);
    const tooltipText = timestamp ? formatPriceTimestamp(timestamp) : "";

    return (
      <span
        data-testid="fiat-line-value"
        className={`inline-flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums ${className ?? ""}`}
        title={tooltipText || undefined}
        aria-label={tooltipText ? `${formattedFiat} (${tooltipText})` : formattedFiat}
      >
        {formattedFiat}
        {tooltipText && (
          <span className="sr-only">({tooltipText})</span>
        )}
      </span>
    );
  }

  return null;
}
