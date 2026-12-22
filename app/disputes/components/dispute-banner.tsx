"use client";

import Link from "next/link";
import { AlertTriangle, Clock } from "lucide-react";
import type { DisputeStatus } from "@/lib/soroban/stello-pay-contract";
import { cn } from "@/utils/commonUtils";

export interface DisputeBannerProps {
  agreementId: string;
  disputeStatus: DisputeStatus;
  disputeRaisedAt: number | null;
  compact?: boolean;
  showDisputesLink?: boolean;
  className?: string;
}

export function formatDisputeTimestamp(unixSeconds: number | null): string {
  if (unixSeconds === null || !Number.isFinite(unixSeconds)) {
    return "Unknown time";
  }
  const date = new Date(unixSeconds * 1000);
  if (Number.isNaN(date.getTime())) {
    return "Unknown time";
  }
  return date.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

const STATUS_BADGE_STYLES: Record<DisputeStatus, string> = {
  None: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
  Raised: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  Resolved: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
};

export function DisputeStatusBadge({ status }: { status: DisputeStatus }) {
  return (
    <span
      data-testid="dispute-status-badge"
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold",
        STATUS_BADGE_STYLES[status],
      )}
    >
      {status}
    </span>
  );
}

export function DisputeBanner({
  agreementId,
  disputeStatus,
  disputeRaisedAt,
  compact = false,
  showDisputesLink = false,
  className,
}: DisputeBannerProps) {
  if (disputeStatus === "None") {
    return null;
  }

  return (
    <div
      role="status"
      aria-label={`Dispute ${disputeStatus.toLowerCase()} for agreement ${agreementId}`}
      data-testid={`dispute-banner-${agreementId}`}
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-100",
        compact ? "px-3 py-1.5 text-xs" : "px-4 py-3 text-sm",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <AlertTriangle
          className={cn("shrink-0 text-amber-600 dark:text-amber-400", compact ? "h-3.5 w-3.5" : "h-4 w-4")}
          aria-hidden="true"
        />
        <span className="font-semibold">
          {disputeStatus === "Raised" ? "Dispute active" : "Dispute resolved"}
        </span>
        <DisputeStatusBadge status={disputeStatus} />
        {disputeRaisedAt !== null && (
          <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-200/90">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Raised {formatDisputeTimestamp(disputeRaisedAt)}</span>
          </span>
        )}
      </div>
      {showDisputesLink && (
        <Link
          href="/disputes"
          className="font-medium underline underline-offset-2 hover:text-amber-700 dark:hover:text-amber-300"
        >
          View in Disputes
        </Link>
      )}
    </div>
  );
}
