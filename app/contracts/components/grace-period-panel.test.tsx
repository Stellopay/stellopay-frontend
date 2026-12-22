import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  address: "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV" as string | null,
  getGracePeriodEnd: vi.fn(),
  isGracePeriodActive: vi.fn(),
  getGraceExtensionPolicy: vi.fn(),
  getGraceExtensionSeconds: vi.fn(),
  extendGracePeriod: vi.fn(),
  finalizeGracePeriod: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@/context/wallet-context", () => ({
  useWallet: () => ({
    address: mocks.address,
    network: { id: "testnet", name: "Testnet" },
  }),
}));

vi.mock("@/lib/stellar/freighter", () => ({
  signFreighterTransaction: vi.fn(async (xdr: string) => xdr),
}));

vi.mock("@/lib/soroban/stello-pay-contract", () => ({
  getGracePeriodEnd: (...args: unknown[]) => mocks.getGracePeriodEnd(...args),
  isGracePeriodActive: (...args: unknown[]) =>
    mocks.isGracePeriodActive(...args),
  getGraceExtensionPolicy: (...args: unknown[]) =>
    mocks.getGraceExtensionPolicy(...args),
  getGraceExtensionSeconds: (...args: unknown[]) =>
    mocks.getGraceExtensionSeconds(...args),
  extendGracePeriod: (...args: unknown[]) => mocks.extendGracePeriod(...args),
  finalizeGracePeriod: (...args: unknown[]) =>
    mocks.finalizeGracePeriod(...args),
  normalizeSorobanErrorMessage: (message: string) => message,
}));

import { GracePeriodPanel } from "./grace-period-panel";

const NOW_MS = 1_700_000_000_000;
const NOW_SECONDS = NOW_MS / 1000;
const EMPLOYER = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const CONTRIBUTOR = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("GracePeriodPanel", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_MS));
    vi.clearAllMocks();
    mocks.address = EMPLOYER;
    mocks.getGracePeriodEnd.mockResolvedValue(NOW_SECONDS + 120);
    mocks.isGracePeriodActive.mockResolvedValue(true);
    mocks.getGraceExtensionPolicy.mockResolvedValue({
      maxCumulativeExtensionBps: 10_000,
      maxExtensionPerCallSeconds: 3_600,
    });
    mocks.getGraceExtensionSeconds.mockResolvedValue(0);
    mocks.extendGracePeriod.mockResolvedValue(undefined);
    mocks.finalizeGracePeriod.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a live countdown, re-reads chain state at zero and then allows finalize", async () => {
    render(
      <GracePeriodPanel
        agreementId="7"
        gracePeriodSeconds={7_200}
        employerAddress={EMPLOYER}
      />,
    );
    await flush();
    await flush();

    expect(screen.getByTestId("grace-countdown")).toHaveTextContent("00:02:00");
    expect(screen.getByTestId("grace-contributor-banner")).toHaveTextContent(
      /Contributors can still claim/i,
    );
    expect(screen.getByRole("button", { name: /Finalize grace period/i })).toBeDisabled();

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByTestId("grace-countdown")).toHaveTextContent("00:01:50");

    // Chain reports the window is over only after the next re-read.
    mocks.isGracePeriodActive.mockResolvedValue(false);
    await act(async () => {
      vi.advanceTimersByTime(110_000);
    });
    await flush();
    await flush();

    expect(mocks.getGracePeriodEnd).toHaveBeenCalledTimes(2);
    expect(mocks.isGracePeriodActive).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Window ended/i)).toBeInTheDocument();
    const finalizeTrigger = screen.getByRole("button", {
      name: /Finalize grace period/i,
    });
    expect(finalizeTrigger).toBeEnabled();

    fireEvent.click(finalizeTrigger);
    await flush();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: /Finalize grace period/i }),
    );
    await flush();
    await flush();
    await flush();

    expect(mocks.finalizeGracePeriod).toHaveBeenCalledWith(
      expect.objectContaining({ sourceAddress: EMPLOYER }),
      "7",
    );
  });

  it("validates extension input against the per-call policy cap before simulation", async () => {
    render(
      <GracePeriodPanel
        agreementId="7"
        gracePeriodSeconds={7_200}
        employerAddress={EMPLOYER}
      />,
    );
    await flush();
    await flush();

    fireEvent.change(screen.getByLabelText(/Extend by/i), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Extend$/i }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(/per request/i);
    expect(mocks.extendGracePeriod).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Extend by/i), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Extend$/i }));
    await flush();
    await flush();
    await flush();

    expect(mocks.extendGracePeriod).toHaveBeenCalledWith(
      expect.objectContaining({ sourceAddress: EMPLOYER }),
      { agreementId: "7", additionalSeconds: 3_600 },
    );
  });

  it("uses contributor-facing copy for non-employer viewers", async () => {
    mocks.address = CONTRIBUTOR;
    render(
      <GracePeriodPanel
        agreementId="7"
        gracePeriodSeconds={7_200}
        employerAddress={EMPLOYER}
      />,
    );
    await flush();
    await flush();
    expect(screen.getByTestId("grace-contributor-banner")).toHaveTextContent(
      /You can still claim during the grace period/i,
    );
  });
});
