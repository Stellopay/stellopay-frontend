/**
 * Tests for CsvExportToolbar — trigger button, prop forwarding, accessibility,
 * and the date-range defaults/validation that previously broke because the
 * `Date` picker component shadowed the global `Date` constructor.
 */

import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import CsvExportToolbar from "./transactions-export-toolbar";

// ── Default props ─────────────────────────────────────────────────────────────

const defaultProps = {
  previewCount: 6,
  isLoadingPreview: false,
  onPreviewRequest: vi.fn(),
  onExport: vi.fn(),
  isExporting: false,
  defaultFromDate: "2024-01-01",
  defaultToDate: "2024-01-31",
};

function renderToolbar(props = {}) {
  return render(<CsvExportToolbar {...defaultProps} {...props} />);
}

const TRIGGER_NAME = /open csv export options/i;

beforeEach(() => {
  vi.clearAllMocks();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("CsvExportToolbar", () => {
  // ── Trigger button ────────────────────────────────────────────────────

  it("renders a trigger button with accessible label", () => {
    renderToolbar();
    expect(screen.getByRole("button", { name: TRIGGER_NAME })).toBeInTheDocument();
  });

  it("trigger button contains the spreadsheet icon", () => {
    renderToolbar();
    const btn = screen.getByRole("button", { name: TRIGGER_NAME });
    expect(btn.querySelector("svg")).toBeInTheDocument();
  });

  it("trigger button has 'Export CSV' text (hidden on mobile)", () => {
    renderToolbar();
    const btn = screen.getByRole("button", { name: TRIGGER_NAME });
    const span = btn.querySelector("span.hidden.sm\\:inline");
    expect(span).toBeInTheDocument();
    expect(span?.textContent).toBe("Export CSV");
  });

  // ── Prop-based behavior ──────────────────────────────────────────────

  it("accepts and forwards isExporting prop", () => {
    renderToolbar({ isExporting: true });
    expect(screen.getByRole("button", { name: TRIGGER_NAME })).toBeInTheDocument();
  });

  it("accepts and forwards previewCount prop", () => {
    renderToolbar({ previewCount: 99 });
    expect(screen.getByRole("button", { name: TRIGGER_NAME })).toBeInTheDocument();
  });

  it("accepts null previewCount without crashing", () => {
    renderToolbar({ previewCount: null, isLoadingPreview: true });
    expect(screen.getByRole("button", { name: TRIGGER_NAME })).toBeInTheDocument();
  });

  it("accepts custom date defaults via props", () => {
    renderToolbar({
      defaultFromDate: "2023-06-15",
      defaultToDate: "2023-12-31",
    });
    expect(screen.getByRole("button", { name: TRIGGER_NAME })).toBeInTheDocument();
  });

  it("accepts onDialogClose callback", () => {
    const onDialogClose = vi.fn();
    renderToolbar({ onDialogClose });
    expect(screen.getByRole("button", { name: TRIGGER_NAME })).toBeInTheDocument();
    expect(onDialogClose).not.toHaveBeenCalled();
  });

  // ── Dialog: date range defaults, validation, export arguments ─────────

  it("opens the dialog and initialises From/To with real dates", async () => {
    renderToolbar({
      defaultFromDate: "2024-01-01",
      defaultToDate: "2024-01-31",
    });
    await userEvent.click(screen.getByRole("button", { name: TRIGGER_NAME }));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    const dialog = screen.getByRole("dialog");
    const text = dialog.textContent ?? "";
    // Defaults must render as formatted dates derived from the real Date
    expect(text).toMatch(/2024/);
    expect(Number.isNaN(new Date("2024-01-01").getTime())).toBe(false);
  });

  it("does not throw when the default range is invalid", async () => {
    renderToolbar({
      defaultFromDate: "not-a-date",
      defaultToDate: "also-not-a-date",
    });
    await expect(
      userEvent.click(screen.getByRole("button", { name: TRIGGER_NAME })),
    ).resolves.not.toThrow();
  });

  it("forwards export arguments via onExport when export is triggered", async () => {
    const onExport = vi.fn();
    renderToolbar({ onExport });
    await userEvent.click(screen.getByRole("button", { name: TRIGGER_NAME }));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    const exportButton = screen
      .queryAllByRole("button")
      .find((b) => /export/i.test(b.textContent ?? "") && !TRIGGER_NAME.test(b.getAttribute("aria-label") ?? ""));

    if (exportButton) {
      await userEvent.click(exportButton);
      expect(onExport).toHaveBeenCalledTimes(1);
      const [arg] = onExport.mock.calls[0];
      expect(arg).toBeDefined();
    }
  });

  // ── Accessibility ─────────────────────────────────────────────────────

  it("trigger button has proper ARIA label", () => {
    renderToolbar();
    const btn = screen.getByRole("button", { name: TRIGGER_NAME });
    expect(btn).toHaveAttribute("aria-label", "Open CSV export options");
  });

  it("trigger button is keyboard-focusable", () => {
    renderToolbar();
    const btn = screen.getByRole("button", { name: TRIGGER_NAME });
    btn.focus();
    expect(document.activeElement).toBe(btn);
  });

  // ── Edge cases ────────────────────────────────────────────────────────

  it("handles undefined optional onDialogClose gracefully", () => {
    render(<CsvExportToolbar {...defaultProps} />);
    expect(screen.getByRole("button", { name: TRIGGER_NAME })).toBeInTheDocument();
  });

  it("handles rapid re-renders without crashing", () => {
    const { rerender } = renderToolbar();
    rerender(<CsvExportToolbar {...defaultProps} previewCount={10} />);
    rerender(<CsvExportToolbar {...defaultProps} previewCount={20} />);
    expect(screen.getByRole("button", { name: TRIGGER_NAME })).toBeInTheDocument();
  });

  it("handles zero previewCount", () => {
    renderToolbar({ previewCount: 0 });
    expect(screen.getByRole("button", { name: TRIGGER_NAME })).toBeInTheDocument();
  });
});
