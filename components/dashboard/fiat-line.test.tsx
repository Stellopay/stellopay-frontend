/**
 * Tests for components/dashboard/fiat-line.tsx
 *
 * Covers all render states:
 * - unavailable → renders nothing
 * - loading → renders nothing
 * - stale → stale badge
 * - missing / disabled / error → "Price unavailable" badge
 * - ok → formatted fiat amount with tooltip
 */

import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { FiatLine } from "@/components/dashboard/fiat-line";
import type { UseFiatValueResult } from "@/hooks/useFiatValue";

// ── Mock useFiatValue ──────────────────────────────────────────────────────

const mockUseFiatValue = vi.fn<[], UseFiatValueResult>();

vi.mock("@/hooks/useFiatValue", () => ({
  useFiatValue: () => mockUseFiatValue(),
}));

// ── Helpers ────────────────────────────────────────────────────────────────

function makeResult(partial: Partial<UseFiatValueResult>): UseFiatValueResult {
  return {
    fiatAmount: null,
    quoteCurrency: null,
    status: "unavailable",
    timestamp: null,
    errorMessage: null,
    refetch: vi.fn(),
    ...partial,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("FiatLine", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders nothing when status is unavailable", () => {
    mockUseFiatValue.mockReturnValue(makeResult({ status: "unavailable" }));
    const { container } = render(<FiatLine amount="10" assetCode="XLM" />);
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing when status is loading", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({ status: "loading", quoteCurrency: "USD" }),
    );
    const { container } = render(<FiatLine amount="10" assetCode="XLM" />);
    expect(container.firstChild).toBeNull();
  });

  it("renders stale badge with correct testid when status is stale", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({ status: "stale", quoteCurrency: "USD", timestamp: 1700000000 }),
    );
    render(<FiatLine amount="10" assetCode="XLM" />);
    const badge = screen.getByTestId("fiat-line-stale");
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveTextContent("Price data stale");
  });

  it("renders unavailable badge when status is missing", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({ status: "missing", quoteCurrency: "USD" }),
    );
    render(<FiatLine amount="10" assetCode="XLM" />);
    expect(screen.getByTestId("fiat-line-unavailable")).toBeInTheDocument();
    expect(screen.getByTestId("fiat-line-unavailable")).toHaveTextContent(
      "Price unavailable",
    );
  });

  it("renders unavailable badge when status is disabled", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({ status: "disabled", quoteCurrency: "USD" }),
    );
    render(<FiatLine amount="10" assetCode="XLM" />);
    expect(screen.getByTestId("fiat-line-unavailable")).toBeInTheDocument();
  });

  it("renders unavailable badge when status is error", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({
        status: "error",
        quoteCurrency: "USD",
        errorMessage: "RPC timeout",
      }),
    );
    render(<FiatLine amount="10" assetCode="XLM" />);
    expect(screen.getByTestId("fiat-line-unavailable")).toBeInTheDocument();
  });

  it("renders formatted fiat amount with testid when status is ok", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({
        status: "ok",
        fiatAmount: 1.23,
        quoteCurrency: "USD",
        timestamp: 1700000000,
      }),
    );
    render(<FiatLine amount="10" assetCode="XLM" />);
    const el = screen.getByTestId("fiat-line-value");
    expect(el).toBeInTheDocument();
    // Should display ≈ and the formatted amount
    expect(el.textContent).toMatch(/≈/);
    expect(el.textContent).toContain("1.23");
  });

  it("includes a title tooltip with 'price as of' on ok state", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({
        status: "ok",
        fiatAmount: 1.23,
        quoteCurrency: "USD",
        timestamp: 1700000000,
      }),
    );
    render(<FiatLine amount="10" assetCode="XLM" />);
    const el = screen.getByTestId("fiat-line-value");
    // title attribute carries the tooltip text
    expect(el.getAttribute("title")).toMatch(/price as of/i);
  });

  it("does not render a title tooltip when timestamp is null", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({
        status: "ok",
        fiatAmount: 1.23,
        quoteCurrency: "USD",
        timestamp: null,
      }),
    );
    render(<FiatLine amount="10" assetCode="XLM" />);
    const el = screen.getByTestId("fiat-line-value");
    expect(el.getAttribute("title")).toBeNull();
  });

  it("forwards className to the stale badge", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({ status: "stale", quoteCurrency: "USD", timestamp: 1 }),
    );
    render(
      <FiatLine amount="10" assetCode="XLM" className="my-custom-class" />,
    );
    const badge = screen.getByTestId("fiat-line-stale");
    expect(badge.className).toContain("my-custom-class");
  });

  it("forwards className to the ok value element", () => {
    mockUseFiatValue.mockReturnValue(
      makeResult({
        status: "ok",
        fiatAmount: 1.23,
        quoteCurrency: "USD",
        timestamp: 1700000000,
      }),
    );
    render(
      <FiatLine amount="10" assetCode="XLM" className="another-class" />,
    );
    const el = screen.getByTestId("fiat-line-value");
    expect(el.className).toContain("another-class");
  });
});
