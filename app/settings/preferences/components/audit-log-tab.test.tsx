import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AuditLogTab from "./audit-log-tab";
import { AuditEvent } from "@/types/audit";
import * as auditLogModule from "@/lib/audit-log";
import * as sorobanAuditModule from "@/lib/soroban/audit";
import type { LifecycleAuditEntry } from "@/lib/soroban/audit";
import { safeStorage } from "@/utils/safeStorage";

vi.mock("@/lib/soroban/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/soroban/audit")>();
  return {
    ...actual,
    getAuditEntriesByEmployer: vi.fn(),
    getAuditRetention: vi.fn(),
  };
});

const EMPLOYER_ADDRESS =
  "GB2WXYZ6J5K7UABH4GJ6Y5K7UABH4GJ6Y5K7UABH4GJ6Y5K7UABH4GJ6";

function makeChainEntry(
  id: number,
  event: LifecycleAuditEntry["event"] = "AgreementCreated",
  agreementId = "42",
): LifecycleAuditEntry {
  return {
    id,
    timestamp: 1764000000 + id,
    actor: EMPLOYER_ADDRESS,
    event,
    agreementId,
    subject: null,
    amount: null,
    externalLogId: null,
  };
}

describe("AuditLogTab component", () => {
  beforeEach(() => {
    safeStorage.removeItem(auditLogModule.AUDIT_LOG_STORAGE_KEY);
    vi.restoreAllMocks();
    vi.mocked(sorobanAuditModule.getAuditEntriesByEmployer).mockReset();
    vi.mocked(sorobanAuditModule.getAuditRetention).mockReset();
    vi.mocked(sorobanAuditModule.getAuditRetention).mockResolvedValue(0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const sampleEvents: AuditEvent[] = [
    {
      id: "evt-1",
      timestamp: "2026-11-24T10:00:00.000Z",
      type: "wallet_connected",
      summary: "Connected wallet GA4GYK...ABH4GJ",
      details: { address: "GA4GYK...ABH4GJ", network: "testnet" },
    },
    {
      id: "evt-2",
      timestamp: "2026-11-24T11:00:00.000Z",
      type: "password_changed",
      summary: "Account password changed successfully",
    },
    {
      id: "evt-3",
      timestamp: "2026-11-24T12:00:00.000Z",
      type: "two_factor_enabled",
      summary: "Two-factor authentication enabled",
    },
    {
      id: "evt-4",
      timestamp: "2026-11-24T13:00:00.000Z",
      type: "api_key_created",
      summary: 'Created API key "Reporting Service"',
      details: { keyName: "Reporting Service" },
    },
  ];

  it("renders the empty state when no events are recorded", () => {
    render(<AuditLogTab initialEvents={[]} />);

    expect(screen.getByText(/no audit events recorded/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Security-sensitive actions like wallet connections/i),
    ).toBeInTheDocument();
  });

  it("renders a list of audit events with badges and summaries", () => {
    render(<AuditLogTab initialEvents={sampleEvents} />);

    expect(screen.getByText("Connected wallet GA4GYK...ABH4GJ")).toBeInTheDocument();
    expect(screen.getByText("Account password changed successfully")).toBeInTheDocument();
    expect(screen.getByText("Two-factor authentication enabled")).toBeInTheDocument();
    expect(screen.getByText('Created API key "Reporting Service"')).toBeInTheDocument();

    expect(screen.getByText("Wallet Connected")).toBeInTheDocument();
    expect(screen.getByText("Password Changed")).toBeInTheDocument();
    expect(screen.getByText("2FA Enabled")).toBeInTheDocument();
    expect(screen.getByText("API Key Created")).toBeInTheDocument();
  });

  it("filters events by search query", async () => {
    const user = userEvent.setup();
    render(<AuditLogTab initialEvents={sampleEvents} />);

    const searchInput = screen.getByLabelText(/filter audit events by keyword/i);
    await user.type(searchInput, "Reporting");

    expect(screen.getByText('Created API key "Reporting Service"')).toBeInTheDocument();
    expect(screen.queryByText("Account password changed successfully")).not.toBeInTheDocument();
  });

  it("filters events by event type select dropdown", async () => {
    render(<AuditLogTab initialEvents={sampleEvents} />);

    const typeSelect = screen.getByLabelText(/filter by event type/i);
    fireEvent.change(typeSelect, { target: { value: "password_changed" } });

    expect(screen.getByText("Account password changed successfully")).toBeInTheDocument();
    expect(screen.queryByText("Wallet Connected")).not.toBeInTheDocument();
  });

  it("paginates events when there are more than 10 events", () => {
    const manyEvents: AuditEvent[] = Array.from({ length: 25 }, (_, i) => ({
      id: `evt-${i}`,
      timestamp: new Date(Date.now() - i * 60000).toISOString(),
      type: "wallet_connected",
      summary: `Wallet event ${i + 1}`,
    }));

    render(<AuditLogTab initialEvents={manyEvents} />);

    // First page should show 10 events
    expect(screen.getByText("Wallet event 1")).toBeInTheDocument();
    expect(screen.getByText("Wallet event 10")).toBeInTheDocument();
    expect(screen.queryByText("Wallet event 11")).not.toBeInTheDocument();

    // Click next page
    const nextBtn = screen.getByLabelText(/go to next page/i);
    fireEvent.click(nextBtn);

    expect(screen.getByText("Wallet event 11")).toBeInTheDocument();
    expect(screen.queryByText("Wallet event 1")).not.toBeInTheDocument();
  });

  it("handles CSV export button click", () => {
    const downloadSpy = vi
      .spyOn(auditLogModule, "downloadAuditEventsCsv")
      .mockImplementation(() => {});

    render(<AuditLogTab initialEvents={sampleEvents} />);

    const exportBtn = screen.getByLabelText(/export audit log to csv/i);
    fireEvent.click(exportBtn);

    expect(downloadSpy).toHaveBeenCalledWith(sampleEvents);
    expect(
      screen.getByText(/Audit log CSV exported successfully/i),
    ).toBeInTheDocument();
  });

  it("recovers gracefully from corrupt storage on mount", () => {
    safeStorage.setItem(auditLogModule.AUDIT_LOG_STORAGE_KEY, "corrupt{{json");

    expect(() => render(<AuditLogTab />)).not.toThrow();
    expect(screen.getByText(/no audit events recorded/i)).toBeInTheDocument();
  });

  describe("on-chain audit trail", () => {
    it("loads on-chain entries for the employer, shows retention and links to agreement detail", async () => {
      vi.mocked(sorobanAuditModule.getAuditEntriesByEmployer).mockResolvedValue({
        entries: [makeChainEntry(1)],
        nextStartId: 2,
      });
      vi.mocked(sorobanAuditModule.getAuditRetention).mockResolvedValue(250);

      render(
        <AuditLogTab
          initialEvents={[]}
          employerAddress={EMPLOYER_ADDRESS}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "On-chain" }));

      expect(
        await screen.findByText(/Agreement #42 created/i),
      ).toBeInTheDocument();
      await waitFor(() => {
        expect(
          sorobanAuditModule.getAuditEntriesByEmployer,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            employer: EMPLOYER_ADDRESS,
            startId: 1,
            limit: 10,
          }),
        );
      });
      expect(sorobanAuditModule.getAuditRetention).toHaveBeenCalledWith(
        expect.objectContaining({ networkId: "testnet" }),
      );
      expect(
        await screen.findByText(/latest 250 lifecycle audit entries/i),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: /view agreement #42/i }),
      ).toHaveAttribute("href", "/contracts/42");
      expect(
        screen.getByRole("button", { name: "On-chain" }),
      ).toHaveAttribute("aria-pressed", "true");
    });

    it("pages through on-chain entries using next_start_id and shows unlimited retention", async () => {
      vi.mocked(sorobanAuditModule.getAuditEntriesByEmployer)
        .mockResolvedValueOnce({
          entries: [makeChainEntry(1, "AgreementCreated")],
          nextStartId: 9,
        })
        .mockResolvedValueOnce({
          entries: [makeChainEntry(9, "AgreementActivated")],
          nextStartId: null,
        });
      vi.mocked(sorobanAuditModule.getAuditRetention).mockResolvedValue(0);

      render(
        <AuditLogTab
          initialEvents={[]}
          employerAddress={EMPLOYER_ADDRESS}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "On-chain" }));
      expect(
        await screen.findByText(/Agreement #42 created/i),
      ).toBeInTheDocument();
      expect(
        await screen.findByText(/on-chain audit retention: unlimited/i),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByLabelText("Next on-chain page"));

      expect(
        await screen.findByText(/Agreement #42 activated/i),
      ).toBeInTheDocument();
      expect(
        sorobanAuditModule.getAuditEntriesByEmployer,
      ).toHaveBeenLastCalledWith(
        expect.objectContaining({ startId: 9, limit: 10 }),
      );
      expect(screen.getByText(/on-chain page 2 \(end of log\)/i)).toBeInTheDocument();
      expect(screen.getByLabelText("Next on-chain page")).toBeDisabled();
    });

    it("filters on-chain entries with the same type and keyword filters as local events", () => {
      const chainEvents = sorobanAuditModule.mapLifecycleEntriesToAuditEvents([
        makeChainEntry(1, "AgreementCreated"),
        makeChainEntry(2, "AgreementActivated"),
      ]);

      render(
        <AuditLogTab
          initialEvents={[]}
          initialChainEvents={chainEvents}
          employerAddress={EMPLOYER_ADDRESS}
          initialAuditRetention={0}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "On-chain" }));
      expect(screen.getByText(/Agreement #42 created/i)).toBeInTheDocument();
      expect(screen.getByText(/Agreement #42 activated/i)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/filter by event type/i), {
        target: { value: "agreement_activated" },
      });

      expect(screen.getByText(/Agreement #42 activated/i)).toBeInTheDocument();
      expect(screen.queryByText(/Agreement #42 created/i)).not.toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(/filter by event type/i), {
        target: { value: "all" },
      });
      fireEvent.change(screen.getByLabelText(/filter audit events by keyword/i), {
        target: { value: "42 created" },
      });

      expect(screen.getByText(/Agreement #42 created/i)).toBeInTheDocument();
      expect(screen.queryByText(/Agreement #42 activated/i)).not.toBeInTheDocument();
    });

    it("asks the user to connect a wallet before loading on-chain entries", () => {
      render(<AuditLogTab initialEvents={[]} />);

      fireEvent.click(screen.getByRole("button", { name: "On-chain" }));

      expect(
        screen.getByText(/connect a wallet to view on-chain audit entries/i),
      ).toBeInTheDocument();
      expect(
        sorobanAuditModule.getAuditEntriesByEmployer,
      ).not.toHaveBeenCalled();
    });

    it("exports the filtered on-chain entries through downloadAuditEventsCsv", () => {
      const chainEvents = sorobanAuditModule.mapLifecycleEntriesToAuditEvents([
        makeChainEntry(1, "AgreementCreated"),
      ]);
      const downloadSpy = vi
        .spyOn(auditLogModule, "downloadAuditEventsCsv")
        .mockImplementation(() => {});

      render(
        <AuditLogTab
          initialEvents={[]}
          initialChainEvents={chainEvents}
          employerAddress={EMPLOYER_ADDRESS}
          initialAuditRetention={25}
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: "On-chain" }));
      fireEvent.click(screen.getByLabelText(/export audit log to csv/i));

      expect(downloadSpy).toHaveBeenCalledWith(chainEvents);
      expect(
        screen.getByText(/On-chain audit log CSV exported successfully/i),
      ).toBeInTheDocument();
    });
  });
});
