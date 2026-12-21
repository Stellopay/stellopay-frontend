import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import BatchPayrollPage from "./page";
import * as paymentsApi from "@/lib/api/payments";
import * as csvUtils from "@/utils/csvUtils";
import { WalletProvider } from "@/context/wallet-context";
import {
  chunkBatch,
  createBatchProgress,
  generateBatchResultCsv,
  saveBatchProgress,
  saveLatestBatchPointer,
  type BatchPayment,
} from "@/lib/stellar/batch";
import * as submitModule from "@/lib/stellar/submit";

const VALID_ADDR_1 = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const VALID_ADDR_2 = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";

vi.mock("@/lib/stellar/submit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/stellar/submit")>(
    "@/lib/stellar/submit",
  );
  return {
    ...actual,
    submitBatchChunks: vi.fn(),
  };
});

vi.mock("@/lib/stellar/freighter", () => ({
  signFreighterTransaction: vi.fn(async (xdr: string) => xdr),
}));

function csvFile(lines: string[], name = "payroll.csv") {
  return new File([lines.join("\n")], name, { type: "text/csv" });
}

function uploadFile(file: File) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
}

describe("app/payments/batch/page.tsx", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders the header, upload zone and memo isolation note", () => {
    render(<BatchPayrollPage />);
    expect(screen.getByText(/Batch Payroll Payments/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Drag and drop your payroll CSV here/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Download Template/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/single-operation transactions/i)).toBeInTheDocument();
  });

  it("downloads the template CSV", async () => {
    const downloadSpy = vi
      .spyOn(csvUtils, "downloadCsvContent")
      .mockImplementation(() => {});
    const user = userEvent.setup();

    render(<BatchPayrollPage />);
    await user.click(screen.getByRole("button", { name: /Download Template/i }));

    expect(downloadSpy).toHaveBeenCalledWith(
      "stellopay-batch-template.csv",
      expect.stringContaining("address,amount,asset,memo"),
    );
  });

  it("shows an error for an empty file", async () => {
    render(<BatchPayrollPage />);
    uploadFile(csvFile([""], "empty.csv"));

    await waitFor(() => {
      expect(screen.getByText(/The file is empty/i)).toBeInTheDocument();
    });
  });

  it("parses a valid CSV and renders rows and chunk table", async () => {
    render(<BatchPayrollPage />);
    uploadFile(
      csvFile([
        "address,amount,asset,memo",
        `${VALID_ADDR_1},500.5,USDC,Jan Payroll`,
        `${VALID_ADDR_2},250.0,USDC,Bonus`,
      ]),
    );

    await waitFor(() => {
      expect(screen.getByText(/Total Rows/i)).toBeInTheDocument();
      expect(screen.getByText(/Row-by-Row Review/i)).toBeInTheDocument();
    });

    expect(
      screen.getByRole("button", { name: /Submit Batch \(2 payments\)/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Transaction Chunks \(2\)/i)).toBeInTheDocument();
    expect(screen.getAllByText("Pending").length).toBe(2);
  });

  it("falls back to the mock submitBatch adapter when no wallet provider is present", async () => {
    const submitSpy = vi.spyOn(paymentsApi, "submitBatch").mockResolvedValue({
      success: true,
      batchId: "batch_12345",
      totalPayments: 1,
      submittedAt: new Date().toISOString(),
      message: "Batch batch_12345 with 1 payments queued successfully.",
    });

    render(<BatchPayrollPage />);
    uploadFile(
      csvFile([
        "address,amount,asset,memo",
        `${VALID_ADDR_1},100,USDC,Payroll`,
      ]),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Submit Batch/i }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Submit Batch/i }));

    await waitFor(() => {
      expect(screen.getByText(/Batch Successfully Queued!/i)).toBeInTheDocument();
    });

    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          {
            address: VALID_ADDR_1,
            amount: "100",
            asset: "USDC",
            memo: "Payroll",
          },
        ],
      }),
    );
  });

  it("shows per-chunk progress, partial failure, result CSV download and resumes remaining chunks", async () => {
    const rows: BatchPayment[] = [
      { rowNumber: 2, address: VALID_ADDR_1, amount: "100", asset: "USDC", memo: "One" },
      { rowNumber: 3, address: VALID_ADDR_2, amount: "50", asset: "USDC", memo: "Two" },
    ];
    const chunks = chunkBatch(rows);
    const initial = createBatchProgress(rows, chunks);

    const partialProgress = {
      ...initial,
      chunks: [
        {
          index: 0,
          status: "submitted" as const,
          operationCount: 1,
          rowNumbers: [2],
          txHash: "a".repeat(64),
          resultCode: "SUCCESS",
        },
        {
          index: 1,
          status: "failed" as const,
          operationCount: 1,
          rowNumbers: [3],
          resultCode: "tx_failed",
          error: "Operation failed",
        },
      ],
    };

    const completedProgress = {
      ...partialProgress,
      chunks: [
        partialProgress.chunks[0],
        {
          index: 1,
          status: "submitted" as const,
          operationCount: 1,
          rowNumbers: [3],
          txHash: "b".repeat(64),
          resultCode: "SUCCESS",
        },
      ],
    };

    const submitMock = vi.mocked(submitModule.submitBatchChunks);
    submitMock
      .mockImplementationOnce(async (options) => {
        options.onProgress?.(partialProgress);
        return {
          progress: partialProgress,
          completed: false,
          nextChunkIndex: 1,
          failedChunkIndex: 1,
          resultCode: "tx_failed",
          error: "Operation failed",
        };
      })
      .mockImplementationOnce(async (options) => {
        options.onProgress?.(completedProgress);
        return {
          progress: completedProgress,
          completed: true,
          nextChunkIndex: -1,
        };
      });

    const downloadSpy = vi
      .spyOn(csvUtils, "downloadCsvContent")
      .mockImplementation(() => {});

    render(
      <WalletProvider initialAddress={VALID_ADDR_1}>
        <BatchPayrollPage />
      </WalletProvider>,
    );

    uploadFile(
      csvFile([
        "address,amount,asset,memo",
        `${VALID_ADDR_1},100,USDC,One`,
        `${VALID_ADDR_2},50,USDC,Two`,
      ]),
    );

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Submit Batch/i }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Submit Batch/i }));

    await waitFor(() => {
      expect(screen.getByText(/Batch Submission Failed/i)).toBeInTheDocument();
    });

    const chunk0 = screen.getByTestId("chunk-row-0");
    const chunk1 = screen.getByTestId("chunk-row-1");
    expect(chunk0).toHaveTextContent("Submitted");
    expect(chunk1).toHaveTextContent("Failed");
    expect(chunk1).toHaveTextContent("tx_failed");
    expect(screen.getByTestId("resume-banner")).toHaveTextContent(
      /Resume from chunk 2/i,
    );
    expect(
      screen.getByRole("button", { name: /Resume from chunk 2/i }),
    ).toBeInTheDocument();

    // Result CSV includes row, address, amount, asset, tx hash and status.
    fireEvent.click(
      screen.getByRole("button", { name: /Download Results CSV/i }),
    );
    expect(downloadSpy).toHaveBeenCalledWith(
      "payroll-results.csv",
      expect.stringContaining("row,address,amount,asset,tx_hash,status"),
    );
    const csvContent = downloadSpy.mock.calls.at(-1)?.[1] as string;
    expect(csvContent).toContain(VALID_ADDR_1);
    expect(csvContent).toContain("a".repeat(64));
    expect(csvContent).toContain("failed");

    // Resume only sends the failed chunk, passing persisted progress.
    fireEvent.click(
      screen.getByRole("button", { name: /Resume from chunk 2/i }),
    );

    await waitFor(() => {
      expect(screen.getByText(/Batch Submitted Successfully!/i)).toBeInTheDocument();
    });

    expect(submitMock).toHaveBeenCalledTimes(2);
    const resumeArg = submitMock.mock.calls[1][0];
    expect(resumeArg.initialProgress?.chunks[0]).toMatchObject({
      status: "submitted",
      txHash: "a".repeat(64),
    });
    expect(screen.queryByTestId("resume-banner")).not.toBeInTheDocument();
    expect(screen.getByTestId("chunk-row-1")).toHaveTextContent("Submitted");

    // Sanity check the standalone CSV helper produces matching statuses.
    expect(generateBatchResultCsv(rows, chunks, completedProgress)).toContain(
      "b".repeat(64),
    );
  });

  it("offers resume after a reload from sessionStorage progress", async () => {
    const rows: BatchPayment[] = [
      { rowNumber: 2, address: VALID_ADDR_1, amount: "100", asset: "USDC", memo: "One" },
      { rowNumber: 3, address: VALID_ADDR_2, amount: "50", asset: "USDC", memo: "Two" },
    ];
    const chunks = chunkBatch(rows);
    const progress = createBatchProgress(rows, chunks, { batchName: "payroll.csv" });
    progress.chunks[0] = {
      ...progress.chunks[0],
      status: "submitted",
      txHash: "c".repeat(64),
      resultCode: "SUCCESS",
    };
    progress.chunks[1] = {
      ...progress.chunks[1],
      status: "failed",
      resultCode: "tx_timeout",
      error: "Timed out",
    };
    saveBatchProgress(progress);
    saveLatestBatchPointer(progress);

    const completed = {
      ...progress,
      chunks: [
        progress.chunks[0],
        {
          index: 1,
          status: "submitted" as const,
          operationCount: 1,
          rowNumbers: [3],
          txHash: "d".repeat(64),
          resultCode: "SUCCESS",
        },
      ],
    };
    const submitMock = vi.mocked(submitModule.submitBatchChunks);
    submitMock.mockResolvedValueOnce({
      progress: completed,
      completed: true,
      nextChunkIndex: -1,
    });

    render(
      <WalletProvider initialAddress={VALID_ADDR_1}>
        <BatchPayrollPage />
      </WalletProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("resume-banner")).toBeInTheDocument();
    });
    expect(screen.getByTestId("resume-banner")).toHaveTextContent(
      /Resume from chunk 2/i,
    );
    expect(screen.getByTestId("chunk-row-0")).toHaveTextContent("Submitted");
    expect(screen.getByTestId("chunk-row-1")).toHaveTextContent("Failed");

    fireEvent.click(
      screen.getByRole("button", { name: /Resume from chunk 2/i }),
    );

    await waitFor(() => {
      expect(screen.getByText(/Batch Submitted Successfully!/i)).toBeInTheDocument();
    });
    expect(submitMock.mock.calls[0][0].initialProgress?.chunks[0]).toMatchObject({
      status: "submitted",
      txHash: "c".repeat(64),
    });
  });
});
