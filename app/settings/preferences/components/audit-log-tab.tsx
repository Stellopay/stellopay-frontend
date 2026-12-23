"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Download, History, RefreshCw, Search } from "lucide-react";
import { AuditEvent, AuditEventType } from "@/types/audit";
import {
  downloadAuditEventsCsv,
  filterAuditEvents,
  readAuditEvents,
} from "@/lib/audit-log";
import {
  getAuditEntriesByEmployer,
  getAuditRetention,
  mapLifecycleEntriesToAuditEvents,
  type SorobanAuditRpcClient,
} from "@/lib/soroban/audit";
import { useOptionalWallet } from "@/context/wallet-context";
import { formatDateTimeWithTimezone, getSavedTimezone } from "@/utils/date-utils";
import { useSearchHighlight } from "@/hooks/useSearchHighlight";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";

const ITEMS_PER_PAGE = 10;
const CHAIN_PAGE_SIZE = 10;

const EVENT_TYPE_LABELS: Record<AuditEventType, string> = {
  wallet_connected: "Wallet Connected",
  wallet_disconnected: "Wallet Disconnected",
  password_changed: "Password Changed",
  two_factor_enabled: "2FA Enabled",
  two_factor_disabled: "2FA Disabled",
  api_key_created: "API Key Created",
  api_key_revoked: "API Key Revoked",
  api_key_rotated: "API Key Rotated",
  agreement_created: "Agreement Created",
  agreement_activated: "Agreement Activated",
  agreement_cancelled: "Agreement Cancelled",
  dispute_raised: "Dispute Raised",
  dispute_resolved: "Dispute Resolved",
  multisig_config_changed: "Multisig Config Changed",
  arbiter_set: "Arbiter Set",
};

const ALL_EVENT_TYPES = Object.keys(EVENT_TYPE_LABELS) as AuditEventType[];

type AuditSourceView = "local" | "chain";

interface AuditLogTabProps {
  highlightedSearchLabel?: string | null;
  initialEvents?: AuditEvent[];
  employerAddress?: string | null;
  networkId?: string;
  contractId?: string;
  sorobanClient?: SorobanAuditRpcClient;
  initialChainEvents?: AuditEvent[];
  initialChainNextStartId?: number | null;
  initialAuditRetention?: number | null;
}

function getEventAgreementId(event: AuditEvent): string | null {
  if (event.agreementId && event.agreementId !== "0") {
    return event.agreementId;
  }
  const detailId = event.details?.agreementId;
  if (typeof detailId === "string" && detailId.length > 0 && detailId !== "0") {
    return detailId;
  }
  if (typeof detailId === "number" && detailId !== 0) {
    return String(detailId);
  }
  return null;
}

export default function AuditLogTab({
  highlightedSearchLabel,
  initialEvents,
  employerAddress: employerAddressProp,
  networkId: networkIdProp,
  contractId,
  sorobanClient,
  initialChainEvents,
  initialChainNextStartId = null,
  initialAuditRetention = null,
}: AuditLogTabProps) {
  useSearchHighlight(highlightedSearchLabel ?? null);

  const wallet = useOptionalWallet();
  const employerAddress = employerAddressProp ?? wallet?.address ?? null;
  const networkId = networkIdProp ?? wallet?.network?.id ?? "testnet";

  const [source, setSource] = useState<AuditSourceView>("local");
  const [localEvents, setLocalEvents] = useState<AuditEvent[]>(() => {
    const seed = initialEvents ?? readAuditEvents();
    return seed.filter((event) => event.source !== "chain");
  });
  const [chainEvents, setChainEvents] = useState<AuditEvent[]>(() => {
    if (initialChainEvents) return initialChainEvents;
    return (initialEvents ?? []).filter((event) => event.source === "chain");
  });
  const [chainLoaded, setChainLoaded] = useState<boolean>(() =>
    Boolean(
      initialChainEvents !== undefined ||
        (initialEvents ?? []).some((event) => event.source === "chain"),
    ),
  );
  const [chainNextStartId, setChainNextStartId] = useState<number | null>(
    initialChainNextStartId,
  );
  const [chainPage, setChainPage] = useState(1);
  const [chainStartIds, setChainStartIds] = useState<number[]>([1]);
  const [chainLoading, setChainLoading] = useState(false);
  const [chainError, setChainError] = useState<string | null>(null);
  const [auditRetention, setAuditRetention] = useState<number | null>(
    initialAuditRetention,
  );
  const [retentionLoaded, setRetentionLoaded] = useState(
    initialAuditRetention !== null,
  );

  const [selectedType, setSelectedType] = useState<AuditEventType | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const timezone = useMemo(() => getSavedTimezone(), []);

  useEffect(() => {
    if (source !== "chain" || !employerAddress || chainLoaded) return;
    let cancelled = false;

    const loadFirstPage = async () => {
      setChainLoading(true);
      setChainError(null);
      try {
        const page = await getAuditEntriesByEmployer({
          employer: employerAddress,
          startId: 1,
          limit: CHAIN_PAGE_SIZE,
          networkId,
          contractId,
          client: sorobanClient,
        });
        if (cancelled) return;
        setChainEvents(mapLifecycleEntriesToAuditEvents(page.entries));
        setChainNextStartId(page.nextStartId);
        setChainPage(1);
        setChainStartIds([1]);
        setChainLoaded(true);
      } catch (error) {
        if (!cancelled) {
          setChainError(
            error instanceof Error
              ? error.message
              : "Failed to load on-chain audit entries.",
          );
        }
      } finally {
        if (!cancelled) setChainLoading(false);
      }
    };

    void loadFirstPage();
    return () => {
      cancelled = true;
    };
  }, [
    source,
    employerAddress,
    chainLoaded,
    networkId,
    contractId,
    sorobanClient,
  ]);

  useEffect(() => {
    if (source !== "chain" || !employerAddress || retentionLoaded) return;
    let cancelled = false;

    const loadRetention = async () => {
      try {
        const limit = await getAuditRetention({
          networkId,
          contractId,
          client: sorobanClient,
        });
        if (!cancelled) {
          setAuditRetention(limit);
          setRetentionLoaded(true);
        }
      } catch {
        if (!cancelled) setRetentionLoaded(true);
      }
    };

    void loadRetention();
    return () => {
      cancelled = true;
    };
  }, [
    source,
    employerAddress,
    retentionLoaded,
    networkId,
    contractId,
    sorobanClient,
  ]);

  const loadChainPage = async (startId: number) => {
    if (!employerAddress) return;
    setChainLoading(true);
    setChainError(null);
    try {
      const page = await getAuditEntriesByEmployer({
        employer: employerAddress,
        startId,
        limit: CHAIN_PAGE_SIZE,
        networkId,
        contractId,
        client: sorobanClient,
      });
      setChainEvents(mapLifecycleEntriesToAuditEvents(page.entries));
      setChainNextStartId(page.nextStartId);
      setChainLoaded(true);
    } catch (error) {
      setChainError(
        error instanceof Error
          ? error.message
          : "Failed to load on-chain audit entries.",
      );
    } finally {
      setChainLoading(false);
    }
  };

  const refreshEvents = () => {
    if (source === "local") {
      setLocalEvents(readAuditEvents());
      return;
    }
    if (!employerAddress) return;
    setChainPage(1);
    setChainStartIds([1]);
    setRetentionLoaded(false);
    setAuditRetention(null);
    void loadChainPage(1);
  };

  const handleChainNext = () => {
    if (chainNextStartId === null || chainLoading) return;
    const nextPage = chainPage + 1;
    const nextStartId = chainNextStartId;
    setChainStartIds((previous) => {
      const next = [...previous];
      next[nextPage - 1] = nextStartId;
      return next;
    });
    setChainPage(nextPage);
    void loadChainPage(nextStartId);
  };

  const handleChainPrevious = () => {
    if (chainPage <= 1 || chainLoading) return;
    const previousPage = chainPage - 1;
    const startId = chainStartIds[previousPage - 1] ?? 1;
    setChainPage(previousPage);
    void loadChainPage(startId);
  };

  const displayedEvents = source === "local" ? localEvents : chainEvents;

  const filteredEvents = useMemo(() => {
    return filterAuditEvents(displayedEvents, {
      type: selectedType,
      searchQuery,
    });
  }, [displayedEvents, selectedType, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredEvents.length / ITEMS_PER_PAGE));
  const validCurrentPage = Math.min(currentPage, totalPages);

  const paginatedEvents = useMemo(() => {
    if (source === "chain") return filteredEvents;
    const startIndex = (validCurrentPage - 1) * ITEMS_PER_PAGE;
    return filteredEvents.slice(startIndex, startIndex + ITEMS_PER_PAGE);
  }, [source, filteredEvents, validCurrentPage]);

  const handlePageChange = (page: number) => {
    if (page >= 1 && page <= totalPages) {
      setCurrentPage(page);
    }
  };

  const handleExportCsv = () => {
    if (filteredEvents.length === 0) return;
    downloadAuditEventsCsv(filteredEvents);
    setExportNotice(
      source === "chain"
        ? "On-chain audit log CSV exported successfully."
        : "Audit log CSV exported successfully.",
    );
    setTimeout(() => setExportNotice(null), 4000);
  };

  const handleSourceChange = (nextSource: AuditSourceView) => {
    setSource(nextSource);
    setCurrentPage(1);
    setSelectedType("all");
    setSearchQuery("");
  };

  const getEventBadge = (type: AuditEventType) => {
    switch (type) {
      case "password_changed":
      case "two_factor_enabled":
      case "agreement_created":
      case "agreement_activated":
      case "dispute_resolved":
        return (
          <Badge className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20">
            {EVENT_TYPE_LABELS[type]}
          </Badge>
        );
      case "two_factor_disabled":
      case "api_key_revoked":
      case "wallet_disconnected":
      case "agreement_cancelled":
      case "dispute_raised":
        return (
          <Badge className="bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20">
            {EVENT_TYPE_LABELS[type]}
          </Badge>
        );
      case "api_key_created":
      case "api_key_rotated":
      case "wallet_connected":
      case "multisig_config_changed":
      case "arbiter_set":
      default:
        return (
          <Badge className="bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20">
            {EVENT_TYPE_LABELS[type] || type}
          </Badge>
        );
    }
  };

  const isChainView = source === "chain";
  const hasWalletForChain = Boolean(employerAddress);

  const renderEmptyState = () => {
    if (isChainView && !hasWalletForChain) {
      return (
        <EmptyState
          variant="search"
          title="Connect a wallet to view on-chain audit entries"
          description="On-chain lifecycle audit entries are scoped to the connected employer address."
        />
      );
    }

    if (isChainView && chainLoading) {
      return (
        <div role="status" className="py-8 text-center text-sm text-zinc-500">
          Loading on-chain audit entries...
        </div>
      );
    }

    if (isChainView) {
      return (
        <EmptyState
          variant="search"
          title={
            chainEvents.length === 0
              ? "No on-chain audit entries found"
              : "No matching on-chain audit entries"
          }
          description={
            chainEvents.length === 0
              ? "Lifecycle audit entries recorded by stello_pay_contract for your agreements will appear here."
              : "No on-chain entries matched your current filters. Try resetting the search query or event type filter."
          }
          action={
            chainEvents.length > 0 && (searchQuery || selectedType !== "all")
              ? {
                  label: "Clear filters",
                  onClick: () => {
                    setSearchQuery("");
                    setSelectedType("all");
                  },
                }
              : undefined
          }
        />
      );
    }

    return (
      <EmptyState
        variant="search"
        title={
          localEvents.length === 0
            ? "No audit events recorded"
            : "No matching audit events"
        }
        description={
          localEvents.length === 0
            ? "Security-sensitive actions like wallet connections, password updates, and 2FA changes will appear here automatically."
            : "No events matched your current filters. Try resetting the search query or event type filter."
        }
        action={
          localEvents.length > 0 && (searchQuery || selectedType !== "all")
            ? {
                label: "Clear filters",
                onClick: () => {
                  setSearchQuery("");
                  setSelectedType("all");
                  setCurrentPage(1);
                },
              }
            : undefined
        }
      />
    );
  };

  return (
    <div className="space-y-6">
      <Card
        data-search-label="Audit log"
        className="border-zinc-200 bg-white/90 shadow-sm dark:border-white/10 dark:bg-white/5"
      >
        <CardHeader className="border-b border-zinc-200/80 pb-6 dark:border-white/10">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900">
                <History className="size-5" />
              </span>
              <div>
                <CardTitle className="flex items-center gap-2 text-xl font-semibold text-zinc-950 dark:text-white">
                  Security and Activity Audit Log
                  <Badge
                    variant="outline"
                    className="border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-white/10 dark:bg-white/5 dark:text-zinc-400"
                  >
                    {displayedEvents.length}{" "}
                    {displayedEvents.length === 1 ? "event" : "events"}
                  </Badge>
                </CardTitle>
                <CardDescription className="text-zinc-600 dark:text-zinc-400">
                  {isChainView
                    ? "Authoritative lifecycle audit trail from stello_pay_contract for your agreements."
                    : "Local append-only trail of security and wallet events on this machine."}
                </CardDescription>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={refreshEvents}
                disabled={isChainView && (!hasWalletForChain || chainLoading)}
                aria-label="Refresh audit events"
                className="gap-1.5"
              >
                <RefreshCw className="size-4" />
                <span className="hidden sm:inline">Refresh</span>
              </Button>
              <Button
                variant="default"
                size="sm"
                onClick={handleExportCsv}
                disabled={displayedEvents.length === 0}
                aria-label="Export audit log to CSV"
                className="gap-1.5"
              >
                <Download className="size-4" />
                <span>Export CSV</span>
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-6 pt-6">
          {exportNotice && (
            <div
              role="status"
              className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-400"
            >
              {exportNotice}
            </div>
          )}

          {isChainView && auditRetention !== null && (
            <div
              role="note"
              data-testid="audit-retention-notice"
              className="rounded-lg border border-sky-500/20 bg-sky-500/10 px-4 py-2.5 text-sm text-sky-700 dark:text-sky-300"
            >
              {auditRetention === 0
                ? "On-chain audit retention: unlimited — all lifecycle audit entries remain stored on-chain."
                : `On-chain audit retention: the contract keeps the latest ${auditRetention} lifecycle audit ${
                    auditRetention === 1 ? "entry" : "entries"
                  } on-chain. Older entries may be evicted from contract storage.`}
            </div>
          )}

          {isChainView && chainError && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-2.5 text-sm text-red-700 dark:text-red-400"
            >
              {chainError}
            </div>
          )}

          {/* Source toggle */}
          <div
            role="group"
            aria-label="Audit log source"
            className="flex flex-wrap items-center gap-2"
          >
            <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
              Source:
            </span>
            <Button
              type="button"
              size="sm"
              variant={source === "local" ? "default" : "outline"}
              aria-pressed={source === "local"}
              onClick={() => handleSourceChange("local")}
            >
              Local
            </Button>
            <Button
              type="button"
              size="sm"
              variant={source === "chain" ? "default" : "outline"}
              aria-pressed={source === "chain"}
              onClick={() => handleSourceChange("chain")}
            >
              On-chain
            </Button>
          </div>

          {/* Filters Bar */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 sm:max-w-xs">
              <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-400" />
              <Input
                type="text"
                placeholder="Search audit events..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="pl-9"
                aria-label="Filter audit events by keyword"
              />
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="audit-event-type-filter"
                className="text-xs font-medium text-zinc-600 dark:text-zinc-400 whitespace-nowrap"
              >
                Event Type:
              </label>
              <select
                id="audit-event-type-filter"
                value={selectedType}
                onChange={(e) => {
                  setSelectedType(e.target.value as AuditEventType | "all");
                  setCurrentPage(1);
                }}
                className="h-9 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:bg-zinc-900 dark:border-white/10"
                aria-label="Filter by event type"
              >
                <option value="all">All Events ({displayedEvents.length})</option>
                {ALL_EVENT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {EVENT_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Audit Events Table */}
          {paginatedEvents.length === 0 ? (
            renderEmptyState()
          ) : (
            <div className="space-y-4">
              <Table containerClassName="border rounded-lg border-zinc-200 dark:border-white/10">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[180px]">Timestamp ({timezone})</TableHead>
                    <TableHead className="w-[160px]">Event Type</TableHead>
                    <TableHead>Summary &amp; Context</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedEvents.map((event) => {
                    const dateObj = new Date(event.timestamp);
                    const formattedDate = formatDateTimeWithTimezone(dateObj, timezone);
                    const agreementId = getEventAgreementId(event);

                    return (
                      <TableRow key={event.id}>
                        <TableCell className="font-mono text-xs text-zinc-600 dark:text-zinc-400 whitespace-nowrap">
                          {formattedDate}
                        </TableCell>
                        <TableCell>{getEventBadge(event.type)}</TableCell>
                        <TableCell className="space-y-1">
                          <p className="text-sm font-medium text-zinc-900 dark:text-white">
                            {event.summary}
                          </p>
                          {event.details && (
                            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400">
                              {Object.entries(event.details).map(([key, val]) => (
                                <span key={key}>
                                  <span className="font-mono text-zinc-400">{key}:</span>{" "}
                                  <span>{String(val)}</span>
                                </span>
                              ))}
                            </div>
                          )}
                          {agreementId && (
                            <Link
                              href={`/contracts/${encodeURIComponent(agreementId)}`}
                              className="inline-flex text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
                            >
                              View agreement #{agreementId}
                            </Link>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>

              {/* Local Pagination Controls */}
              {!isChainView && totalPages > 1 && (
                <div className="flex items-center justify-between pt-2">
                  <p className="text-xs text-zinc-500">
                    Showing {(validCurrentPage - 1) * ITEMS_PER_PAGE + 1} to{" "}
                    {Math.min(validCurrentPage * ITEMS_PER_PAGE, filteredEvents.length)} of{" "}
                    {filteredEvents.length} events
                  </p>
                  <Pagination className="mx-0 w-auto">
                    <PaginationContent>
                      <PaginationItem>
                        <PaginationPrevious
                          onClick={() => handlePageChange(validCurrentPage - 1)}
                          className={
                            validCurrentPage <= 1
                              ? "pointer-events-none opacity-50 cursor-not-allowed"
                              : "cursor-pointer"
                          }
                          aria-disabled={validCurrentPage <= 1}
                        />
                      </PaginationItem>
                      {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => (
                        <PaginationItem key={page}>
                          <PaginationLink
                            isActive={page === validCurrentPage}
                            onClick={() => handlePageChange(page)}
                            className="cursor-pointer"
                          >
                            {page}
                          </PaginationLink>
                        </PaginationItem>
                      ))}
                      <PaginationItem>
                        <PaginationNext
                          onClick={() => handlePageChange(validCurrentPage + 1)}
                          className={
                            validCurrentPage >= totalPages
                              ? "pointer-events-none opacity-50 cursor-not-allowed"
                              : "cursor-pointer"
                          }
                          aria-disabled={validCurrentPage >= totalPages}
                        />
                      </PaginationItem>
                    </PaginationContent>
                  </Pagination>
                </div>
              )}

              {/* On-chain Paging Controls */}
              {isChainView && (
                <div className="flex items-center justify-between pt-2">
                  <p className="text-xs text-zinc-500">
                    On-chain page {chainPage}
                    {chainNextStartId === null ? " (end of log)" : ""}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleChainPrevious}
                      disabled={chainPage <= 1 || chainLoading}
                      aria-label="Previous on-chain page"
                    >
                      Previous
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleChainNext}
                      disabled={chainNextStartId === null || chainLoading}
                      aria-label="Next on-chain page"
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
