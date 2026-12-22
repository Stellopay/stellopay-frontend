/**
 * Tests for WorkspaceBackupSection component
 */

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import WorkspaceBackupSection from "./workspace-backup-section";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockExportWorkspace = vi.fn();
const mockImportWorkspace = vi.fn();

vi.mock("@/lib/workspace-backup", () => ({
  exportWorkspace: (...args: unknown[]) => mockExportWorkspace(...args),
  importWorkspace: (...args: unknown[]) => mockImportWorkspace(...args),
  WorkspaceImportError: class WorkspaceImportError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
      this.name = "WorkspaceImportError";
    }
  },
}));

global.URL.createObjectURL = vi.fn(() => "blob:mock");
global.URL.revokeObjectURL = vi.fn();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeStatsAllZero() {
  return {
    recipients: { imported: 0, skipped: 0 },
    invoices: { imported: 0, skipped: 0 },
    requests: { imported: 0, skipped: 0 },
    contracts: { imported: 0, skipped: 0 },
    approvals: { imported: 0, skipped: 0 },
  };
}

function makeStatsWithData() {
  return {
    recipients: { imported: 2, skipped: 1 },
    invoices: { imported: 1, skipped: 0 },
    requests: { imported: 0, skipped: 0 },
    contracts: { imported: 1, skipped: 0 },
    approvals: { imported: 0, skipped: 0 },
  };
}

function makeBackupFile(name = "backup.json"): File {
  const content = JSON.stringify({
    format: "stellopay-workspace",
    version: 1,
    network: "testnet",
    account: "demo-scope",
    exportedAt: new Date().toISOString(),
    data: { recipients: [], invoices: [], requests: [], contracts: [], approvals: [] },
  });
  return new File([content], name, { type: "application/json" });
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  mockExportWorkspace.mockReturnValue({
    format: "stellopay-workspace",
    version: 1,
    network: "testnet",
    account: "demo-scope",
    exportedAt: new Date().toISOString(),
    data: { recipients: [], invoices: [], requests: [], contracts: [], approvals: [] },
  });
  mockImportWorkspace.mockResolvedValue(makeStatsAllZero());
  if (typeof localStorage !== "undefined") localStorage.clear();
});

afterEach(() => {
  cleanup();
});

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

describe("WorkspaceBackupSection", () => {
  it("renders the export button", () => {
    render(<WorkspaceBackupSection />);
    // aria-label is "Download workspace backup"
    expect(screen.getByRole("button", { name: /download workspace backup/i })).toBeInTheDocument();
  });

  it("renders the import button", () => {
    render(<WorkspaceBackupSection />);
    expect(screen.getByRole("button", { name: /choose backup file/i })).toBeInTheDocument();
  });

  it("renders the section heading", () => {
    render(<WorkspaceBackupSection />);
    expect(screen.getByText(/workspace backup/i)).toBeInTheDocument();
  });

  it("renders a description mentioning no secrets", () => {
    render(<WorkspaceBackupSection />);
    expect(screen.getByText(/no secrets/i)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

describe("Export", () => {
  it("calls exportWorkspace when the export button is clicked", async () => {
    render(<WorkspaceBackupSection />);
    await userEvent.click(screen.getByRole("button", { name: /download workspace backup/i }));
    expect(mockExportWorkspace).toHaveBeenCalledOnce();
  });

  it("calls URL.createObjectURL to build the download link", async () => {
    render(<WorkspaceBackupSection />);
    await userEvent.click(screen.getByRole("button", { name: /download workspace backup/i }));
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// Import – dialog flow
// ---------------------------------------------------------------------------

describe("Import dialog", () => {
  it("opens the confirm dialog when a file is selected", async () => {
    render(<WorkspaceBackupSection />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [makeBackupFile()] } });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(screen.getByText(/confirm import/i)).toBeInTheDocument();
  });

  it("shows the filename in the dialog", async () => {
    render(<WorkspaceBackupSection />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [makeBackupFile("my-backup.json")] } });
    await waitFor(() => expect(screen.getByText(/my-backup\.json/i)).toBeInTheDocument());
  });

  it("defaults to merge mode", async () => {
    render(<WorkspaceBackupSection />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [makeBackupFile()] } });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    // The merge button is the first mode-selector button; aria-pressed="true" when selected
    const buttons = screen.getAllByRole("button");
    const mergeBtn = buttons.find(b => b.textContent?.includes("Merge"));
    expect(mergeBtn).toHaveAttribute("aria-pressed", "true");
  });

  it("switches to replace mode and shows a destructive warning", async () => {
    render(<WorkspaceBackupSection />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [makeBackupFile()] } });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    const replaceBtn = screen.getAllByRole("button").find(b => b.textContent?.includes("Replace"));
    expect(replaceBtn).toBeTruthy();
    await userEvent.click(replaceBtn!);
    expect(screen.getByRole("alert")).toHaveTextContent(/delete.*existing/i);
  });

  it("closes the dialog on cancel", async () => {
    render(<WorkspaceBackupSection />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [makeBackupFile()] } });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("calls importWorkspace and shows success feedback on confirm", async () => {
    mockImportWorkspace.mockResolvedValueOnce(makeStatsWithData());
    render(<WorkspaceBackupSection />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [makeBackupFile()] } });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    // The final "Import" button in the dialog footer
    const importBtn = screen.getByRole("button", { name: /^import$/i });
    await userEvent.click(importBtn);
    await waitFor(() => expect(mockImportWorkspace).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/import complete/i));
  });

  it("shows error feedback when importWorkspace throws a WorkspaceImportError", async () => {
    const { WorkspaceImportError } = await import("@/lib/workspace-backup");
    mockImportWorkspace.mockRejectedValueOnce(
      new WorkspaceImportError("INVALID_FORMAT", "This file is not a valid StelloPay workspace backup."),
    );
    render(<WorkspaceBackupSection />);
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [makeBackupFile()] } });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    const importBtn = screen.getByRole("button", { name: /^import$/i });
    await userEvent.click(importBtn);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/not a valid/i));
  });
});

// ---------------------------------------------------------------------------
// Accessibility
// ---------------------------------------------------------------------------

describe("accessibility", () => {
  it("file input has an accessible label", () => {
    render(<WorkspaceBackupSection />);
    const fileInput = document.querySelector('input[type="file"]');
    expect(fileInput).toHaveAttribute("aria-label");
  });

  it("export button has an accessible aria-label", () => {
    render(<WorkspaceBackupSection />);
    expect(screen.getByRole("button", { name: /download workspace backup/i })).toBeInTheDocument();
  });
});
