"use client";

/**
 * WorkspaceBackupSection
 *
 * Settings section for exporting and importing the workspace backup.
 * Allows the user to:
 * - Download a JSON backup of all locally stored workspace data.
 * - Upload a backup file to restore data (merge or replace).
 *
 * @module WorkspaceBackupSection
 */

import { useRef, useState } from "react";
import { Download, Upload, AlertTriangle, CheckCircle2, Loader2, Archive } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSearchHighlight } from "@/hooks/useSearchHighlight";
import {
  exportWorkspace,
  importWorkspace,
  WorkspaceImportError,
  type ImportStats,
} from "@/lib/workspace-backup";

interface WorkspaceBackupSectionProps {
  /** Account scope string (the public account identifier). */
  scope?: string;
  /** Active network identifier. */
  network?: string;
  /** When set, scrolls to and highlights the matching control. */
  highlightedSearchLabel?: string | null;
}

type ImportMode = "merge" | "replace";

interface PreviewState {
  file: File;
  mode: ImportMode;
}

type FeedbackState =
  | { type: "success"; stats: ImportStats }
  | { type: "error"; message: string }
  | null;

function formatStats(stats: ImportStats): string {
  const lines: string[] = [];
  const sections: (keyof ImportStats)[] = [
    "recipients",
    "invoices",
    "requests",
    "contracts",
    "approvals",
  ];
  for (const section of sections) {
    const s = stats[section];
    if (s.imported > 0 || s.skipped > 0) {
      lines.push(
        `${section}: ${s.imported} imported${s.skipped > 0 ? `, ${s.skipped} skipped` : ""}`,
      );
    }
  }
  return lines.length > 0 ? lines.join(" · ") : "No records imported";
}

export default function WorkspaceBackupSection({
  scope = "demo-scope",
  network = "testnet",
  highlightedSearchLabel,
}: WorkspaceBackupSectionProps) {
  useSearchHighlight(highlightedSearchLabel ?? null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  const handleExport = async () => {
    if (typeof document === "undefined") return;
    setIsExporting(true);
    setFeedback(null);
    try {
      const backup = exportWorkspace(scope, network);
      const json = JSON.stringify(backup, null, 2);
      const blob = new Blob([json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      const date = new Date().toISOString().slice(0, 10);
      anchor.download = `stellopay-workspace-${date}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } finally {
      setIsExporting(false);
    }
  };

  // -------------------------------------------------------------------------
  // Import – file picker
  // -------------------------------------------------------------------------

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    // Reset the input so the same file can be re-selected after a failure
    event.target.value = "";
    setFeedback(null);
    // Show the preview/confirm dialog in merge mode by default
    setPreview({ file, mode: "merge" });
  };

  const openFilePicker = () => {
    fileInputRef.current?.click();
  };

  // -------------------------------------------------------------------------
  // Import – confirm
  // -------------------------------------------------------------------------

  const handleConfirmImport = async () => {
    if (!preview) return;
    setIsImporting(true);
    setFeedback(null);
    try {
      const stats = await importWorkspace(preview.file, scope, preview.mode, {
        allowMismatch: true,
        network,
      });
      setFeedback({ type: "success", stats });
    } catch (err) {
      const message =
        err instanceof WorkspaceImportError
          ? err.message
          : "An unexpected error occurred. Please try again.";
      setFeedback({ type: "error", message });
    } finally {
      setIsImporting(false);
      setPreview(null);
    }
  };

  const handleCancelImport = () => {
    setPreview(null);
  };

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <Card
      data-search-label="Workspace backup"
      className="border-zinc-200 bg-white/90 shadow-sm dark:border-white/10 dark:bg-white/5"
    >
      <CardHeader className="border-b border-zinc-200/80 dark:border-white/10">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900">
            <Archive className="size-5" aria-hidden="true" />
          </span>
          <div className="space-y-1">
            <CardTitle className="font-general text-xl text-zinc-950 dark:text-white">
              Workspace backup
            </CardTitle>
            <CardDescription className="text-zinc-600 dark:text-zinc-400">
              Export or restore your locally stored recipients, invoices, payment
              requests, contracts, and approval thresholds. The backup file
              contains no secrets or credentials.
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-6 pt-6">
        {/* Feedback banner */}
        {feedback && (
          <div
            role="status"
            aria-live="polite"
            className={
              feedback.type === "success"
                ? "flex items-start gap-2 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-400/20 dark:bg-green-400/10 dark:text-green-400"
                : "flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-400"
            }
          >
            {feedback.type === "success" ? (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {feedback.type === "success"
                ? `Import complete. ${formatStats(feedback.stats)}`
                : feedback.message}
            </span>
          </div>
        )}

        {/* Export */}
        <div
          data-search-label="Export workspace"
          className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              Export workspace
            </p>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              Download a JSON backup of all locally stored data for this
              account.
            </p>
          </div>
          <Button
            onClick={handleExport}
            disabled={isExporting}
            variant="outline"
            className="shrink-0"
            aria-label="Download workspace backup"
          >
            {isExporting ? (
              <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="mr-2 size-4" aria-hidden="true" />
            )}
            {isExporting ? "Exporting…" : "Export backup"}
          </Button>
        </div>

        <hr className="border-zinc-200 dark:border-white/10" />

        {/* Import */}
        <div
          data-search-label="Import workspace"
          className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              Import workspace
            </p>
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              Restore data from a previously exported backup file. Files larger
              than 5 MB are rejected.
            </p>
          </div>
          <Button
            onClick={openFilePicker}
            variant="outline"
            className="shrink-0"
            aria-label="Choose backup file to import"
          >
            <Upload className="mr-2 size-4" aria-hidden="true" />
            Import backup
          </Button>
          {/* Hidden file input */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            aria-label="Backup file input"
            className="sr-only"
            onChange={handleFileChange}
          />
        </div>
      </CardContent>

      {/* Preview / confirm dialog */}
      <Dialog open={preview !== null} onOpenChange={(open) => !open && handleCancelImport()}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Confirm import</DialogTitle>
            <DialogDescription>
              How do you want to import <strong>{preview?.file.name}</strong>?
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            {/* Mode selector */}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setPreview((prev) => prev ? { ...prev, mode: "merge" } : null)}
                className={
                  "rounded-md border p-3 text-left text-sm transition-colors focus:outline-none focus-visible:ring-2 " +
                  (preview?.mode === "merge"
                    ? "border-zinc-900 bg-zinc-50 dark:border-white dark:bg-white/10"
                    : "border-zinc-200 hover:bg-zinc-50 dark:border-white/10 dark:hover:bg-white/5")
                }
                aria-pressed={preview?.mode === "merge"}
              >
                <p className="font-medium">Merge</p>
                <p className="mt-1 text-zinc-500 dark:text-zinc-400">
                  Add new records; skip duplicates already in this workspace.
                </p>
              </button>

              <button
                type="button"
                onClick={() => setPreview((prev) => prev ? { ...prev, mode: "replace" } : null)}
                className={
                  "rounded-md border p-3 text-left text-sm transition-colors focus:outline-none focus-visible:ring-2 " +
                  (preview?.mode === "replace"
                    ? "border-zinc-900 bg-zinc-50 dark:border-white dark:bg-white/10"
                    : "border-zinc-200 hover:bg-zinc-50 dark:border-white/10 dark:hover:bg-white/5")
                }
                aria-pressed={preview?.mode === "replace"}
              >
                <p className="font-medium">Replace</p>
                <p className="mt-1 text-zinc-500 dark:text-zinc-400">
                  Overwrite all existing local data with the backup file.
                </p>
              </button>
            </div>

            {/* Replace warning */}
            {preview?.mode === "replace" && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-400/20 dark:bg-amber-400/10 dark:text-amber-400"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>
                  Replace will delete all existing local data for this account
                  before writing the backup. This cannot be undone.
                </span>
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleCancelImport}
              disabled={isImporting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handleConfirmImport}
              disabled={isImporting}
            >
              {isImporting ? (
                <>
                  <Loader2 className="mr-2 size-4 animate-spin" aria-hidden="true" />
                  Importing…
                </>
              ) : (
                "Import"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
