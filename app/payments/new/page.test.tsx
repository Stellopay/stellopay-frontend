import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";

import { WalletProvider } from "@/context/wallet-context";
import type { WalletCapabilities } from "@/types/wallet";
import type { AccountAssetBalance } from "@/lib/api/payments";
import { getAccount } from "@/lib/stellar/horizon";
import { FreighterUserRejectedError } from "@/lib/stellar/freighter";
import type { AccountAssetBalance, CreatePaymentResult } from "@/lib/api/payments";
import type { PathQuote } from "@/lib/stellar/paths";
import NewPaymentPage, { type NewPaymentPageProps } from "./page";
import * as recipientCheck from "@/lib/stellar/recipient-check";

vi.mock("@/lib/stellar/horizon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stellar/horizon")>()),
  getAccount: vi.fn(),
}));

const pathMocks = vi.hoisted(() => ({
  fetchPathQuote: vi.fn(),
  fetchRecipientAssets: vi.fn(),
}));

vi.mock("@/lib/stellar/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stellar/paths")>();
  return {
    ...actual,
    fetchPathQuote: pathMocks.fetchPathQuote,
    fetchRecipientAssets: pathMocks.fetchRecipientAssets,
  };
});

const CONNECTED_SENDER =
  "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const VALID_RECIPIENT =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const TEST_BALANCES: readonly AccountAssetBalance[] = [
  {
    code: "USDC",
    name: "USD Coin",
    issuer: "centre.io",
    balance: "500.00",
    minReserve: "0",
  },
  {
    code: "XLM",
    name: "Stellar Lumens",
    issuer: "native",
    balance: "10.0000000",
    minReserve: "1",
  },
];

function renderWizard(
  props: NewPaymentPageProps = {},
  walletOptions: {
    initialAddress?: string | null;
    providerCapabilities?: Partial<WalletCapabilities>;
  } = {},
) {
  const {
    initialAddress = CONNECTED_SENDER,
    providerCapabilities = {
      canSignTransaction: true,
      canSignMessage: true,
      canSwitchNetwork: true,
    },
  } = walletOptions;

  return render(
    <WalletProvider
      initialAddress={initialAddress}
      providerCapabilities={providerCapabilities}
    >
      <NewPaymentPage balances={TEST_BALANCES} {...props} />
    </WalletProvider>,
  );
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_PAYMENTS_MOCK", "true");
  vi.mocked(getAccount).mockReset();
  pathMocks.fetchPathQuote.mockReset();
  pathMocks.fetchRecipientAssets.mockReset();
  pathMocks.fetchRecipientAssets.mockResolvedValue([
    { code: "XLM", issuer: null },
    { code: "USDC", issuer: "centre.io" },
  ]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function makeQuote(overrides: Partial<PathQuote> = {}): PathQuote {
  return {
    mode: "strict-send",
    sourceAsset: { code: "USDC", issuer: "centre.io" },
    sourceAmount: "100",
    destinationAsset: { code: "XLM", issuer: null },
    destinationAmount: "250",
    path: [{ code: "EURC", issuer: "circle.com" }],
    fetchedAt: Date.now(),
    ...overrides,
  };
}

async function goToCrossAssetAmountStep(
  user: ReturnType<typeof userEvent.setup>,
): Promise<HTMLInputElement> {
  await user.click(
    screen.getByRole("button", { name: /Acme Design Studio/i }),
  );
  await user.click(
    screen.getByRole("button", { name: /Continue to Amount/i }),
  );
  await screen.findByText(/Step 2: Asset & Amount/i);
  await user.selectOptions(
    screen.getByLabelText(/Recipient receives/i),
    "XLM",
  );
  const amountInput = screen.getByLabelText(/Amount \(USDC\)/i);
  await user.type(amountInput, "100");
  return amountInput as HTMLInputElement;
}

describe("NewPaymentPage (/payments/new) — 4-step wizard", () => {
  it("completes the 4-step payment flow end-to-end and links to /transactions", async () => {
    const user = userEvent.setup();
    renderWizard();

    // Step 1: Recipient
    expect(
      screen.getByText(/Step 1: Recipient Details/i),
    ).toBeInTheDocument();

    const recipientInput = screen.getByLabelText(/Recipient Stellar Address/i);
    fireEvent.change(recipientInput, { target: { value: VALID_RECIPIENT } });

    const memoInput = screen.getByLabelText(/Memo \(Optional\)/i);
    await user.type(memoInput, "Payroll Q4");

    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );

    // Step 2: Amount
    expect(await screen.findByText(/Step 2: Asset & Amount/i)).toBeInTheDocument();
    const amountInput = screen.getByLabelText(/Amount \(USDC\)/i);
    await user.type(amountInput, "125.50");

    expect(screen.getByTestId("fee-preview-value")).toHaveTextContent(
      "0.00001 XLM",
    );
    expect(screen.getByTestId("remaining-balance-preview")).toHaveTextContent(
      "374.5 USDC",
    );

    await user.click(screen.getByRole("button", { name: /Review Payment/i }));

    // Step 3: Review
    expect(
      await screen.findByText(/Step 3: Review & Sign Transaction/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("review-recipient")).toHaveTextContent(
      VALID_RECIPIENT,
    );
    expect(screen.getByTestId("review-amount")).toHaveTextContent("125.5 USDC");
    expect(screen.getByTestId("review-fee")).toHaveTextContent("0.00001 XLM");
    expect(screen.getByTestId("review-memo")).toHaveTextContent("Payroll Q4");

    const signButton = screen.getByRole("button", {
      name: /Sign & Send Payment/i,
    });
    expect(signButton).toBeEnabled();
    await user.click(signButton);

    // Step 4: Result
    expect(
      await screen.findByText(/Payment Sent Successfully/i),
    ).toBeInTheDocument();
    const txLink = screen.getByTestId("view-transaction-link");
    expect(txLink).toHaveAttribute("href", "/transactions");
  });

  it("links to /transactions/[id] when hasTransactionDetailRoute is true", async () => {
    const user = userEvent.setup();
    renderWizard({ hasTransactionDetailRoute: true });

    fireEvent.change(
      screen.getByLabelText(/Recipient Stellar Address/i),
      { target: { value: VALID_RECIPIENT } },
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );

    await user.type(await screen.findByLabelText(/Amount \(USDC\)/i), "50");
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));

    await user.click(
      await screen.findByRole("button", { name: /Sign & Send Payment/i }),
    );

    const txLink = await screen.findByTestId("view-transaction-link");
    expect(txLink.getAttribute("href")).toMatch(/^\/transactions\/pay-/);
  });

  it("blocks invalid and self-addressed recipients inline on Step 1", async () => {
    const user = userEvent.setup();
    renderWizard();

    const recipientInput = screen.getByLabelText(/Recipient Stellar Address/i);

    // Invalid address
    await user.type(recipientInput, "GNOTAVALIDADDRESS123");
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );

    expect(
      await screen.findByText(/Enter a valid Stellar address/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Step 2: Asset & Amount/i),
    ).not.toBeInTheDocument();

    // Self-addressed payment (matches connected wallet address)
    fireEvent.change(recipientInput, { target: { value: CONNECTED_SENDER } });

    expect(
      await screen.findByText(
        /cannot send a payment to your own connected wallet address/i,
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );
    expect(
      screen.queryByText(/Step 2: Asset & Amount/i),
    ).not.toBeInTheDocument();
  });

  it("blocks over-balance and minimum-reserve-breaching amounts on Step 2", async () => {
    const user = userEvent.setup();
    renderWizard();

    // Select a recent recipient via keyboard/click
    await user.click(
      screen.getByRole("button", { name: /Acme Design Studio/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );

    const amountInput = await screen.findByLabelText(/Amount \(USDC\)/i);

    // Over-balance USDC (balance is 500.00)
    await user.type(amountInput, "600");
    expect(
      await screen.findByText(/exceeds your available USDC balance/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    expect(
      screen.queryByText(/Step 3: Review & Sign Transaction/i),
    ).not.toBeInTheDocument();

    // Switch to native XLM (balance 10 XLM, min reserve 1 XLM, fee 0.00001 XLM)
    const assetSelect = screen.getByLabelText(/Asset/i);
    await user.selectOptions(assetSelect, "XLM");

    await user.clear(amountInput);
    await user.type(amountInput, "9.5");

    expect(
      await screen.findByText(/minimum network reserve/i),
    ).toBeInTheDocument();

    // Clicking "Use Max" populates the exact max spendable amount (8.99999 XLM)
    await user.click(screen.getByRole("button", { name: /Use Max/i }));
    await waitFor(() => {
      expect(amountInput).toHaveValue("8.99999");
    });

    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    expect(
      await screen.findByText(/Step 3: Review & Sign Transaction/i),
    ).toBeInTheDocument();
  });

  it("disables submit button and explains why when wallet signing is unavailable", async () => {
    const user = userEvent.setup();
    renderWizard(
      {},
      {
        initialAddress: CONNECTED_SENDER,
        providerCapabilities: {
          canSignTransaction: false,
        },
      },
    );

    await user.click(
      screen.getByRole("button", { name: /Acme Design Studio/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );

    await user.type(await screen.findByLabelText(/Amount \(USDC\)/i), "25");
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));

    const notice = await screen.findByTestId("signing-unavailable-notice");
    expect(notice).toHaveTextContent(
      /This wallet does not currently support sign transactions/i,
    );

    const signButton = screen.getByRole("button", {
      name: /Sign & Send Payment/i,
    });
    expect(signButton).toBeDisabled();
  });

  it("prevents double-submission on rapid double-click via usePendingAction", async () => {
    const user = userEvent.setup();
    let resolveSubmit!: (value: any) => void;
    const submitSpy = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    renderWizard({ onSubmitPayment: submitSpy });

    await user.click(
      screen.getByRole("button", { name: /Acme Design Studio/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );
    await user.type(await screen.findByLabelText(/Amount \(USDC\)/i), "40");
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));

    const signButton = await screen.findByRole("button", {
      name: /Sign & Send Payment/i,
    });

    // Rapidly fire multiple clicks before the first promise settles
    fireEvent.click(signButton);
    fireEvent.click(signButton);
    fireEvent.click(signButton);

    await waitFor(() => {
      expect(submitSpy).toHaveBeenCalledTimes(1);
    });

    resolveSubmit({
      id: "pay-400000",
      txHash: "TXN-USDC-400000",
      recipient: VALID_RECIPIENT,
      senderAddress: CONNECTED_SENDER,
      assetCode: "USDC",
      amount: "40",
      feeXlm: "0.00001",
      networkId: "stellar",
      createdAt: new Date().toISOString(),
      status: "Completed",
    });

    expect(
      await screen.findByText(/Payment Sent Successfully/i),
    ).toBeInTheDocument();
  });

  it("displays ErrorState when payment submission fails and allows retry", async () => {
    const user = userEvent.setup();
    const submitSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error("Horizon network timeout"))
      .mockResolvedValueOnce({
        id: "pay-150000",
        txHash: "TXN-USDC-150000",
        recipient: VALID_RECIPIENT,
        senderAddress: CONNECTED_SENDER,
        assetCode: "USDC",
        amount: "15",
        feeXlm: "0.00001",
        networkId: "stellar",
        createdAt: new Date().toISOString(),
        status: "Completed",
      });

    renderWizard({ onSubmitPayment: submitSpy });

    await user.click(
      screen.getByRole("button", { name: /Acme Design Studio/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );
    await user.type(await screen.findByLabelText(/Amount \(USDC\)/i), "15");
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));

    await user.click(
      await screen.findByRole("button", { name: /Sign & Send Payment/i }),
    );

    expect(await screen.findByText("Payment Failed")).toBeInTheDocument();
    expect(screen.getByText(/Horizon network timeout/i)).toBeInTheDocument();

    const retryBtn = screen.getByRole("button", { name: /Try Again/i });
    await user.click(retryBtn);

    expect(
      await screen.findByText(/Payment Sent Successfully/i),
    ).toBeInTheDocument();
    expect(submitSpy).toHaveBeenCalledTimes(2);
  });

  it("shows the real transaction hash and ledger on the result step", async () => {
    const user = userEvent.setup();
    const submitSpy = vi.fn().mockResolvedValueOnce({
      id: "pay-abc123def456",
      txHash: "abc123def4567890abcdef1234567890abcdef1234567890abcdef1234567890",
      ledger: 5123456,
      recipient: VALID_RECIPIENT,
      senderAddress: CONNECTED_SENDER,
      assetCode: "XLM",
      amount: "2",
      feeXlm: "0.00001",
      networkId: "testnet",
      createdAt: new Date().toISOString(),
      status: "Completed",
    });

    renderWizard({ onSubmitPayment: submitSpy });

    await user.click(
      screen.getByRole("button", { name: /Acme Design Studio/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );
    await user.type(await screen.findByLabelText(/Amount \(USDC\)/i), "2");
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    await user.click(
      await screen.findByRole("button", { name: /Sign & Send Payment/i }),
    );

    expect(await screen.findByText(/Payment Sent Successfully/i)).toBeInTheDocument();
    expect(screen.getByTestId("payment-result-tx-hash")).toHaveTextContent(
      "abc123def4567890abcdef1234567890abcdef1234567890abcdef1234567890",
    );
    expect(screen.getByTestId("payment-result-ledger")).toHaveTextContent(
      "5123456",
    );
  });

  it("surfaces Freighter signing rejection as a cancellable state, not an error", async () => {
    const user = userEvent.setup();
    const submitSpy = vi
      .fn()
      .mockRejectedValueOnce(new FreighterUserRejectedError())
      .mockResolvedValueOnce({
        id: "pay-750000",
        txHash: "TXN-USDC-750000",
        recipient: VALID_RECIPIENT,
        senderAddress: CONNECTED_SENDER,
        assetCode: "USDC",
        amount: "75",
        feeXlm: "0.00001",
        networkId: "stellar",
        createdAt: new Date().toISOString(),
        status: "Completed",
      });

    renderWizard({ onSubmitPayment: submitSpy });

    await user.click(
      screen.getByRole("button", { name: /Acme Design Studio/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );
    await user.type(await screen.findByLabelText(/Amount \(USDC\)/i), "75");
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    await user.click(
      await screen.findByRole("button", { name: /Sign & Send Payment/i }),
    );

    const cancelled = await screen.findByTestId("signing-cancelled-notice");
    expect(cancelled).toHaveTextContent(/signature request cancelled/i);
    expect(screen.queryByText("Payment Failed")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Dismiss/i }));
    expect(
      screen.queryByTestId("signing-cancelled-notice"),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Sign & Send Payment/i }),
    );
    expect(
      await screen.findByText(/Payment Sent Successfully/i),
    ).toBeInTheDocument();
    expect(submitSpy).toHaveBeenCalledTimes(2);
  });

  it("loads real balances from Horizon when mock mode is disabled", async () => {
    vi.stubEnv("NEXT_PUBLIC_PAYMENTS_MOCK", "false");
    vi.mocked(getAccount).mockResolvedValueOnce({
      id: CONNECTED_SENDER,
      accountId: CONNECTED_SENDER,
      sequence: "42",
      subentryCount: 0,
      balances: [
        {
          assetCode: "XLM",
          assetType: "native",
          assetIssuer: null,
          balance: "25.0000000",
          limit: null,
          isAuthorized: null,
          buyingLiabilities: "0",
          sellingLiabilities: "0",
        },
        {
          assetCode: "USDC",
          assetType: "credit_alphanum4",
          assetIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
          balance: "77.5000000",
          limit: "922337203685.4775807",
          isAuthorized: true,
          buyingLiabilities: "0",
          sellingLiabilities: "0",
        },
      ],
      trustlines: [
        {
          assetCode: "USDC",
          assetType: "credit_alphanum4",
          assetIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
          balance: "77.5000000",
          limit: "922337203685.4775807",
          isAuthorized: true,
          buyingLiabilities: "0",
          sellingLiabilities: "0",
        },
      ],
      nativeBalance: "25.0000000",
      nativeSellingLiabilities: "0",
      spendableBalance: "24.0000000",
    });

    const user = userEvent.setup();
    render(
      <WalletProvider
        initialAddress={CONNECTED_SENDER}
        providerCapabilities={{
          canSignTransaction: true,
          canSignMessage: true,
          canSwitchNetwork: true,
        }}
      >
        <NewPaymentPage />
      </WalletProvider>,
    );

    await waitFor(() => {
      expect(getAccount).toHaveBeenCalledWith(
        CONNECTED_SENDER,
        expect.objectContaining({ id: "stellar" }),
        expect.any(AbortSignal),
      );
    });

    await user.click(
      screen.getByRole("button", { name: /Acme Design Studio/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );

    await screen.findByText(/Step 2: Asset & Amount/i);
    await waitFor(() => {
      expect(
        screen.getByRole("option", { name: /USDC — USD Coin/i }),
      ).toBeInTheDocument();
    });
    await user.selectOptions(screen.getByLabelText(/Asset/i), "USDC");

    expect(
      await screen.findByLabelText(/Amount \(USDC\)/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("selected-asset-balance")).toHaveTextContent(
      "77.5000000 USDC",
    );
  });

  it("guards unsaved changes when navigating away while form is dirty", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);

    renderWizard();

    fireEvent.change(
      screen.getByLabelText(/Recipient Stellar Address/i),
      { target: { value: VALID_RECIPIENT } },
    );

    const dashboardLink = screen.getByRole("link", { name: /Dashboard/i });
    fireEvent.click(dashboardLink);

    expect(confirmSpy).toHaveBeenCalled();
  });

  it("passes axe accessibility checks across wizard steps", async () => {
    const user = userEvent.setup();
    const { container } = renderWizard();

    // Step 1 axe scan
    const step1Results = await axe(container);
    expect(step1Results.violations).toHaveLength(0);

    // Move to Step 2 and run axe scan
    await user.click(
      screen.getByRole("button", { name: /Acme Design Studio/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );
    await screen.findByText(/Step 2: Asset & Amount/i);

    const step2Results = await axe(container);
    expect(step2Results.violations).toHaveLength(0);

    // Move to Step 3 and run axe scan
    await user.type(screen.getByLabelText(/Amount \(USDC\)/i), "20");
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    await screen.findByText(/Step 3: Review & Sign Transaction/i);

    const step3Results = await axe(container);
    expect(step3Results.violations).toHaveLength(0);
  });

  it("blocks memo-less sends when recipient sets SEP-0029 memoRequired", async () => {
    const user = userEvent.setup();
    vi.spyOn(recipientCheck, "checkRecipientAccount").mockResolvedValue({
      address: VALID_RECIPIENT,
      baseAccount: VALID_RECIPIENT,
      exists: true,
      memoRequired: true,
      trusts: ["USDC"],
      checkedAt: new Date().toISOString(),
    });

    renderWizard();

    const recipientInput = screen.getByLabelText(/Recipient Stellar Address/i);
    fireEvent.change(recipientInput, { target: { value: VALID_RECIPIENT } });

    expect(await screen.findByTestId("memo-required-block")).toHaveTextContent(
      /SEP-0029/i,
    );
    const continueBtn = screen.getByRole("button", {
      name: /Continue to Amount/i,
    });
    expect(continueBtn).toBeDisabled();

    // Entering a memo unblocks progression
    const memoInput = screen.getByLabelText(/Memo \(Required\)/i);
    await user.type(memoInput, "987654");
    expect(continueBtn).toBeEnabled();
  });

  it("warns on missing trustline and unfunded account for non-XLM assets", async () => {
    const user = userEvent.setup();
    vi.spyOn(recipientCheck, "checkRecipientAccount").mockResolvedValue({
      address: VALID_RECIPIENT,
      baseAccount: VALID_RECIPIENT,
      exists: true,
      memoRequired: false,
      trusts: [],
      checkedAt: new Date().toISOString(),
    });

    renderWizard();
    fireEvent.change(screen.getByLabelText(/Recipient Stellar Address/i), {
      target: { value: VALID_RECIPIENT },
    });
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );

    expect(
      await screen.findByTestId("recipient-onchain-warnings"),
    ).toHaveTextContent(/trustline for USDC/i);
  });

  it("warns when sending non-XLM to an unfunded account", async () => {
    const user = userEvent.setup();
    vi.spyOn(recipientCheck, "checkRecipientAccount").mockResolvedValue({
      address: VALID_RECIPIENT,
      baseAccount: VALID_RECIPIENT,
      exists: false,
      memoRequired: false,
      trusts: [],
      checkedAt: new Date().toISOString(),
    });

    renderWizard();
    fireEvent.change(screen.getByLabelText(/Recipient Stellar Address/i), {
      target: { value: VALID_RECIPIENT },
    });
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );

    expect(
      await screen.findByTestId("recipient-onchain-warnings"),
    ).toHaveTextContent(/not funded/i);
  it("quotes and submits a cross-asset strict-send payment when assets differ", async () => {
    const user = userEvent.setup();
    pathMocks.fetchPathQuote.mockResolvedValue(makeQuote());
    const submitSpy = vi.fn().mockResolvedValue({
      id: "pay-cross",
      txHash: "TXN-CROSS",
      recipient: VALID_RECIPIENT,
      senderAddress: CONNECTED_SENDER,
      assetCode: "USDC",
      amount: "100",
      destinationAssetCode: "XLM",
      destinationAmount: "247.5",
      feeXlm: "0.00001",
      networkId: "stellar",
      createdAt: new Date().toISOString(),
      status: "Completed",
    } satisfies CreatePaymentResult);
    renderWizard({ onSubmitPayment: submitSpy });

    await goToCrossAssetAmountStep(user);

    expect(
      await screen.findByTestId("quote-rate", {}, { timeout: 2000 }),
    ).toHaveTextContent("1 USDC ≈ 2.5 XLM");
    expect(screen.getByTestId("quote-hops")).toHaveTextContent(
      "USDC → EURC → XLM",
    );
    expect(screen.getByTestId("quote-expiry")).toHaveTextContent(/Expires in/);
    expect(screen.getByTestId("quote-bounds")).toHaveTextContent(
      /You send exactly 100 USDC; recipient receives at least 247.5 XLM/,
    );

    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    expect(
      await screen.findByText(/Step 3: Review & Sign Transaction/i),
    ).toBeInTheDocument();
    expect(screen.getByTestId("review-amount")).toHaveTextContent("100 USDC");
    expect(screen.getByTestId("review-receive-amount")).toHaveTextContent(
      "247.5 XLM",
    );
    expect(screen.getByTestId("review-path")).toHaveTextContent(
      "USDC → EURC → XLM",
    );

    await user.click(
      screen.getByRole("button", { name: /Sign & Send Payment/i }),
    );
    expect(await screen.findByTestId("payment-result-destination")).toHaveTextContent(
      "247.5 XLM",
    );
    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        assetCode: "USDC",
        amount: "100",
        destinationAssetCode: "XLM",
        destinationAmount: "247.5",
        sendMode: "strict-send",
        slippageBps: 100,
      }),
      expect.objectContaining({ balances: TEST_BALANCES }),
    );
  });

  it("supports strict-receive mode using sendMax from slippage", async () => {
    const user = userEvent.setup();
    const submitSpy = vi.fn().mockResolvedValue({
      id: "pay-receive",
      txHash: "TXN-RECEIVE",
      recipient: VALID_RECIPIENT,
      senderAddress: CONNECTED_SENDER,
      assetCode: "USDC",
      amount: "101",
      destinationAssetCode: "XLM",
      destinationAmount: "250",
      feeXlm: "0.00001",
      networkId: "stellar",
      createdAt: new Date().toISOString(),
      status: "Completed",
    } satisfies CreatePaymentResult);
    renderWizard({ onSubmitPayment: submitSpy });
    pathMocks.fetchPathQuote.mockResolvedValue(
      makeQuote({ mode: "strict-receive", destinationAmount: "250" }),
    );

    await user.click(
      screen.getByRole("button", { name: /Acme Design Studio/i }),
    );
    await user.click(
      screen.getByRole("button", { name: /Continue to Amount/i }),
    );
    await screen.findByText(/Step 2: Asset & Amount/i);
    await user.selectOptions(
      screen.getByLabelText(/Recipient receives/i),
      "XLM",
    );
    await user.click(screen.getByLabelText(/They receive exactly/i));
    await user.type(screen.getByLabelText(/Amount received \(XLM\)/i), "250");

    expect(
      await screen.findByTestId("quote-bounds", {}, { timeout: 2000 }),
    ).toHaveTextContent(
      /You send up to 101 USDC; recipient receives exactly 250 XLM/,
    );

    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    expect(
      await screen.findByTestId("review-receive-amount"),
    ).toHaveTextContent("250 XLM");
    expect(screen.getByTestId("review-amount")).toHaveTextContent("101 USDC");

    await user.click(
      screen.getByRole("button", { name: /Sign & Send Payment/i }),
    );
    await screen.findByText(/Payment Sent Successfully/i);
    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: "101",
        destinationAssetCode: "XLM",
        destinationAmount: "250",
        sendMode: "strict-receive",
        slippageBps: 100,
      }),
      expect.anything(),
    );
  });

  it("shows quote errors and blocks review when no path is available", async () => {
    const user = userEvent.setup();
    pathMocks.fetchPathQuote.mockRejectedValue(
      new Error("No conversion path is available for this asset pair."),
    );
    renderWizard();

    await goToCrossAssetAmountStep(user);

    expect(await screen.findByTestId("path-quote-error")).toHaveTextContent(
      /No conversion path is available/,
    );
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    expect(
      screen.queryByText(/Step 3: Review & Sign Transaction/i),
    ).not.toBeInTheDocument();
  });

  it("re-quotes on op_under_dest_min and updates the review before retrying", async () => {
    const user = userEvent.setup();
    pathMocks.fetchPathQuote
      .mockResolvedValueOnce(makeQuote())
      .mockResolvedValueOnce(makeQuote({ destinationAmount: "260" }));
    const submitSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error("Transaction failed: op_under_dest_min"))
      .mockResolvedValueOnce({
        id: "pay-requote",
        txHash: "TXN-REQUOTE",
        recipient: VALID_RECIPIENT,
        senderAddress: CONNECTED_SENDER,
        assetCode: "USDC",
        amount: "100",
        destinationAssetCode: "XLM",
        destinationAmount: "257.4",
        feeXlm: "0.00001",
        networkId: "stellar",
        createdAt: new Date().toISOString(),
        status: "Completed",
      } satisfies CreatePaymentResult);
    renderWizard({ onSubmitPayment: submitSpy });

    await goToCrossAssetAmountStep(user);
    await screen.findByTestId("quote-bounds", {}, { timeout: 2000 });
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    await screen.findByText(/Step 3: Review & Sign Transaction/i);

    await user.click(
      screen.getByRole("button", { name: /Sign & Send Payment/i }),
    );
    expect(
      await screen.findByText(/A fresh quote has been loaded/i),
    ).toBeInTheDocument();
    expect(pathMocks.fetchPathQuote).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(screen.getByTestId("review-receive-amount")).toHaveTextContent(
        "257.4 XLM",
      );
    });

    await user.click(screen.getByRole("button", { name: /Try Again/i }));
    await screen.findByText(/Payment Sent Successfully/i);
    expect(submitSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ destinationAmount: "257.4" }),
      expect.anything(),
    );
  });

  it("refreshes a quote older than 30s before signing", async () => {
    const user = userEvent.setup();
    const staleQuote = makeQuote({
      destinationAmount: "250",
      fetchedAt: Date.now() - 31_000,
    });
    const freshQuote = makeQuote({ destinationAmount: "240" });
    pathMocks.fetchPathQuote
      .mockResolvedValueOnce(staleQuote)
      .mockResolvedValueOnce(freshQuote);
    const submitSpy = vi.fn().mockResolvedValue({
      id: "pay-fresh",
      txHash: "TXN-FRESH",
      recipient: VALID_RECIPIENT,
      senderAddress: CONNECTED_SENDER,
      assetCode: "USDC",
      amount: "100",
      destinationAssetCode: "XLM",
      destinationAmount: "237.6",
      feeXlm: "0.00001",
      networkId: "stellar",
      createdAt: new Date().toISOString(),
      status: "Completed",
    } satisfies CreatePaymentResult);
    renderWizard({ onSubmitPayment: submitSpy });

    await goToCrossAssetAmountStep(user);
    await screen.findByTestId("quote-bounds", {}, { timeout: 2000 });
    await user.click(screen.getByRole("button", { name: /Review Payment/i }));
    await screen.findByText(/Step 3: Review & Sign Transaction/i);

    await user.click(
      screen.getByRole("button", { name: /Sign & Send Payment/i }),
    );
    await screen.findByText(/Payment Sent Successfully/i);
    expect(pathMocks.fetchPathQuote).toHaveBeenCalledTimes(2);
    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({ destinationAmount: "237.6" }),
      expect.anything(),
    );
  });
});
