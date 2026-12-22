/**
 * @fileoverview Tests for the /pay SEP-0007 checkout page.
 *
 * Tests:
 *  - Renders an error card for missing URI
 *  - Renders an error card for malformed URI
 *  - Renders an error card for tampered URI (invalid destination)
 *  - Renders the review card for a valid unsigned URI
 *  - Shows the unverified warning badge for an unsigned request
 *  - Shows the amount field when URI omits amount (editable)
 *  - Shows fixed amount when URI includes it (read-only)
 *  - Renders destination, memo, message, origin_domain in the review card
 *  - Shows connect-wallet button when wallet not connected
 *  - Shows confirm button when wallet connected
 *  - Calls submit handler and shows success with tx hash
 *  - Shows error when submit fails
 */

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// ── Mock dependencies ─────────────────────────────────────────────────────

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === "uri" ? null : null),
  }),
}));

vi.mock("@/context/wallet-context", () => ({
  useWallet: vi.fn(() => ({
    address: null,
    connectFreighter: vi.fn(),
    freighterStatus: "idle",
    network: { id: "testnet", name: "Testnet" },
    isConnected: false,
  })),
  WalletProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/lib/stellar/sep7", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stellar/sep7")>();
  return {
    ...actual,
    verifySep7Signature: vi.fn(() =>
      Promise.resolve({ status: "unsigned" as const }),
    ),
  };
});

vi.mock("@/lib/recipients-store", () => ({
  loadRecipients: () => [],
}));

vi.mock("@/lib/stellar/submit", () => ({
  paySep7: vi.fn(),
  StellarSubmitError: class StellarSubmitError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  },
}));

// ── Helpers ───────────────────────────────────────────────────────────────

import { useWallet } from "@/context/wallet-context";
import { verifySep7Signature } from "@/lib/stellar/sep7";
import { paySep7 } from "@/lib/stellar/submit";
import PayPage from "./page";

const VALID_DEST = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const VALID_URI_NO_AMOUNT = `web+stellar:pay?destination=${VALID_DEST}`;
const VALID_URI_WITH_AMOUNT = `web+stellar:pay?destination=${VALID_DEST}&amount=5&asset_code=USDC`;
const VALID_URI_FULL = `web+stellar:pay?destination=${VALID_DEST}&amount=10&asset_code=USDC&memo=Invoice%20%231&memo_type=text&msg=Payment%20for%20services&origin_domain=example.com`;

function renderPayPage(uriOverride?: string, submitOverride?: typeof paySep7) {
  return render(
    <PayPage uriOverride={uriOverride} onSubmit={submitOverride} />
  );
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("PayPage – error states", () => {
  it("shows an error card when no URI is provided", async () => {
    renderPayPage();
    await waitFor(() => {
      expect(screen.getByTestId("pay-error-card")).toBeDefined();
    });
    expect(screen.getByTestId("pay-error-message").textContent).toContain(
      "No payment URI",
    );
  });

  it("shows an error card for a malformed URI", async () => {
    renderPayPage("not-a-stellar-uri");
    await waitFor(() => {
      expect(screen.getByTestId("pay-error-card")).toBeDefined();
    });
    expect(screen.getByTestId("pay-error-message").textContent).toContain(
      "Invalid SEP-0007 URI",
    );
  });

  it("shows an error card for a URI with invalid destination", async () => {
    renderPayPage("web+stellar:pay?destination=INVALID");
    await waitFor(() => {
      expect(screen.getByTestId("pay-error-card")).toBeDefined();
    });
  });

  it("shows an error card for a URI missing the destination", async () => {
    renderPayPage("web+stellar:pay?amount=10");
    await waitFor(() => {
      expect(screen.getByTestId("pay-error-card")).toBeDefined();
    });
  });
});

describe("PayPage – valid unsigned URI (review card)", () => {
  beforeEach(() => {
    (verifySep7Signature as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "unsigned",
    });
  });

  it("renders the review card for a valid URI with no amount", async () => {
    renderPayPage(VALID_URI_NO_AMOUNT);
    await waitFor(() => {
      expect(screen.getByTestId("pay-review-card")).toBeDefined();
    });
  });

  it("displays the destination address", async () => {
    renderPayPage(VALID_URI_NO_AMOUNT);
    await waitFor(() => {
      expect(screen.getByTestId("pay-destination")).toBeDefined();
    });
    expect(screen.getByTestId("pay-destination").textContent).toContain(VALID_DEST);
  });

  it("shows the unverified warning badge for an unsigned request", async () => {
    renderPayPage(VALID_URI_NO_AMOUNT);
    await waitFor(() => {
      expect(screen.getByRole("status", { name: /unverified request/i })).toBeDefined();
    });
  });

  it("shows an editable amount input when URI omits amount", async () => {
    renderPayPage(VALID_URI_NO_AMOUNT);
    await waitFor(() => {
      expect(screen.getByTestId("pay-amount-input")).toBeDefined();
    });
  });

  it("shows a fixed amount display when URI includes amount", async () => {
    renderPayPage(VALID_URI_WITH_AMOUNT);
    await waitFor(() => {
      expect(screen.getByTestId("pay-amount")).toBeDefined();
    });
    expect(screen.getByTestId("pay-amount").textContent).toContain("5");
    // Input should not be present.
    expect(screen.queryByTestId("pay-amount-input")).toBeNull();
  });

  it("renders memo, message, and origin_domain fields from the full URI", async () => {
    renderPayPage(VALID_URI_FULL);
    await waitFor(() => {
      expect(screen.getByTestId("pay-review-card")).toBeDefined();
    });
    expect(screen.getByTestId("pay-memo").textContent).toContain("Invoice #1");
    expect(screen.getByTestId("pay-message").textContent).toContain("Payment for services");
    expect(screen.getByTestId("pay-origin-domain").textContent).toContain("example.com");
  });
});

describe("PayPage – wallet connection", () => {
  it("shows connect-wallet button when wallet is not connected", async () => {
    renderPayPage(VALID_URI_NO_AMOUNT);
    await waitFor(() => {
      expect(screen.getByTestId("pay-connect-wallet")).toBeDefined();
    });
  });

  it("shows confirm button when wallet is connected", async () => {
    (useWallet as ReturnType<typeof vi.fn>).mockReturnValue({
      address: VALID_DEST,
      connectFreighter: vi.fn(),
      freighterStatus: "idle",
      network: { id: "testnet", name: "Testnet" },
      isConnected: true,
    });

    renderPayPage(VALID_URI_WITH_AMOUNT);
    await waitFor(() => {
      expect(screen.getByTestId("pay-confirm-button")).toBeDefined();
    });
  });
});

describe("PayPage – payment flow", () => {
  beforeEach(() => {
    (useWallet as ReturnType<typeof vi.fn>).mockReturnValue({
      address: VALID_DEST,
      connectFreighter: vi.fn(),
      freighterStatus: "idle",
      network: { id: "testnet", name: "Testnet" },
      isConnected: true,
    });
    (verifySep7Signature as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "unsigned",
    });
  });

  it("calls submit handler and shows success page with tx hash", async () => {
    const mockSubmit = vi.fn().mockResolvedValue({ txHash: "DEADBEEF1234" });
    renderPayPage(VALID_URI_WITH_AMOUNT, mockSubmit);

    await waitFor(() => {
      expect(screen.getByTestId("pay-confirm-button")).toBeDefined();
    });

    fireEvent.click(screen.getByTestId("pay-confirm-button"));

    await waitFor(() => {
      expect(screen.getByTestId("pay-success-card")).toBeDefined();
    });

    expect(screen.getByTestId("pay-tx-hash").textContent).toContain("DEADBEEF1234");
    expect(mockSubmit).toHaveBeenCalledOnce();
  });

  it("passes correct params to the submit handler", async () => {
    const mockSubmit = vi.fn().mockResolvedValue({ txHash: "TXHASH" });
    renderPayPage(VALID_URI_WITH_AMOUNT, mockSubmit);

    await waitFor(() => {
      expect(screen.getByTestId("pay-confirm-button")).toBeDefined();
    });

    fireEvent.click(screen.getByTestId("pay-confirm-button"));

    await waitFor(() => {
      expect(mockSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          destination: VALID_DEST,
          amount: "5",
          assetCode: "USDC",
          senderAddress: VALID_DEST,
        }),
      );
    });
  });

  it("shows an error card when submit fails", async () => {
    const { StellarSubmitError } = await import("@/lib/stellar/submit");
    const mockSubmit = vi.fn().mockRejectedValue(
      new StellarSubmitError("Insufficient balance", "insufficient_balance"),
    );
    renderPayPage(VALID_URI_WITH_AMOUNT, mockSubmit);

    await waitFor(() => {
      expect(screen.getByTestId("pay-confirm-button")).toBeDefined();
    });

    fireEvent.click(screen.getByTestId("pay-confirm-button"));

    await waitFor(() => {
      expect(screen.getByTestId("pay-error-card")).toBeDefined();
    });
    expect(screen.getByTestId("pay-error-message").textContent).toContain("Insufficient balance");
  });

  it("shows error when amount is not provided for open-amount URI", async () => {
    const mockSubmit = vi.fn();
    renderPayPage(VALID_URI_NO_AMOUNT, mockSubmit);

    await waitFor(() => {
      expect(screen.getByTestId("pay-confirm-button")).toBeDefined();
    });

    // Don't enter an amount, click confirm.
    fireEvent.click(screen.getByTestId("pay-confirm-button"));

    await waitFor(() => {
      expect(screen.getByTestId("pay-error-card")).toBeDefined();
    });
    expect(mockSubmit).not.toHaveBeenCalled();
  });
});

describe("PayPage – verification badge states", () => {
  beforeEach(() => {
    (useWallet as ReturnType<typeof vi.fn>).mockReturnValue({
      address: null,
      connectFreighter: vi.fn(),
      freighterStatus: "idle",
      network: { id: "testnet", name: "Testnet" },
      isConnected: false,
    });
  });

  it("shows the verified badge for a signed request", async () => {
    (verifySep7Signature as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "signed",
      signingKey: VALID_DEST,
    });
    renderPayPage(VALID_URI_NO_AMOUNT);
    await waitFor(() => {
      expect(screen.getByRole("status", { name: /request is verified/i })).toBeDefined();
    });
  });

  it("shows the invalid badge for a tampered request", async () => {
    (verifySep7Signature as ReturnType<typeof vi.fn>).mockResolvedValue({
      status: "invalid",
      reason: "Signature does not match",
    });
    renderPayPage(VALID_URI_NO_AMOUNT);
    await waitFor(() => {
      expect(screen.getByRole("alert", { name: /verification failed/i })).toBeDefined();
    });
  });
});
