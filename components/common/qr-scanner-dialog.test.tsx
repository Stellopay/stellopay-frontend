import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/qr-image-decoder", () => ({
  decodeQrFromImage: vi.fn(),
}));

import { decodeQrFromImage } from "@/lib/qr-image-decoder";
import { QrScannerDialog } from "./qr-scanner-dialog";

const mockedDecodeQrFromImage = vi.mocked(decodeQrFromImage);

const VALID_ADDRESS = "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV";
const SEP7_URI = `web+stellar:pay?destination=${VALID_ADDRESS}&amount=12.5&asset_code=USDC&asset_issuer=${VALID_ADDRESS}&memo=Invoice%201`;

function createStream() {
  const stop = vi.fn();
  const track = { stop } as unknown as MediaStreamTrack;
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, stop };
}

function installBarcodeDetector(rawValue: string | null) {
  class MockBarcodeDetector {
    static detect = vi.fn();
    detect = vi.fn().mockResolvedValue(rawValue ? [{ rawValue }] : []);
  }
  (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector = MockBarcodeDetector;
  return MockBarcodeDetector;
}

function removeBarcodeDetector() {
  delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector;
}

function installMediaDevices(getUserMedia: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
}

describe("QrScannerDialog", () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    removeBarcodeDetector();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: undefined,
    });
  });

  it("scans a plain Stellar address and stops the camera stream", async () => {
    const onScan = vi.fn();
    const { stream, stop } = createStream();
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    installMediaDevices(getUserMedia);
    installBarcodeDetector(VALID_ADDRESS);

    render(<QrScannerDialog open onOpenChange={vi.fn()} onScan={onScan} />);

    await waitFor(() => {
      expect(onScan).toHaveBeenCalledWith({ kind: "address", address: VALID_ADDRESS });
    });
    expect(getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({ video: expect.objectContaining({ facingMode: "environment" }) }),
    );
    expect(stop).toHaveBeenCalled();
  });

  it("parses a SEP-0007 pay URI into address, amount, asset and memo", async () => {
    const onScan = vi.fn();
    const { stream } = createStream();
    installMediaDevices(vi.fn().mockResolvedValue(stream));
    installBarcodeDetector(SEP7_URI);

    render(<QrScannerDialog open onOpenChange={vi.fn()} onScan={onScan} />);

    await waitFor(() => {
      expect(onScan).toHaveBeenCalledWith({
        kind: "sep7",
        raw: SEP7_URI,
        payment: expect.objectContaining({
          destination: VALID_ADDRESS,
          amount: "12.5",
          assetCode: "USDC",
          assetIssuer: VALID_ADDRESS,
          memo: "Invoice 1",
        }),
      });
    });
  });

  it("shows an accessible permission-denied state", async () => {
    const onScan = vi.fn();
    const error = Object.assign(new Error("denied"), { name: "NotAllowedError" });
    installMediaDevices(vi.fn().mockRejectedValue(error));
    installBarcodeDetector(VALID_ADDRESS);

    render(<QrScannerDialog open onOpenChange={vi.fn()} onScan={onScan} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/camera permission was denied/i);
    expect(onScan).not.toHaveBeenCalled();
  });

  it("shows an accessible unsupported state when BarcodeDetector is unavailable", async () => {
    const onScan = vi.fn();
    const getUserMedia = vi.fn();
    installMediaDevices(getUserMedia);

    render(<QrScannerDialog open onOpenChange={vi.fn()} onScan={onScan} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/not supported/i);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("stops camera tracks when the dialog closes or unmounts", async () => {
    const { stream, stop } = createStream();
    installMediaDevices(vi.fn().mockResolvedValue(stream));
    // Never return a code so scanning stays active until unmount.
    installBarcodeDetector(null);

    const { rerender, unmount } = render(
      <QrScannerDialog open onOpenChange={vi.fn()} onScan={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getByLabelText("Camera preview")).toBeInTheDocument());

    rerender(<QrScannerDialog open={false} onOpenChange={vi.fn()} onScan={vi.fn()} />);
    await waitFor(() => expect(stop).toHaveBeenCalled());

    stop.mockClear();
    const second = createStream();
    installMediaDevices(vi.fn().mockResolvedValue(second.stream));
    const view = render(<QrScannerDialog open onOpenChange={vi.fn()} onScan={vi.fn()} />);
    await waitFor(() => expect(screen.getByLabelText("Camera preview")).toBeInTheDocument());
    unmount();
    view.unmount();
    await waitFor(() => expect(second.stop).toHaveBeenCalled());
  });

  it("rejects a non-Stellar QR payload with a readable error", async () => {
    const onScan = vi.fn();
    const { stream } = createStream();
    installMediaDevices(vi.fn().mockResolvedValue(stream));
    installBarcodeDetector("https://example.com/not-a-stellar-code");

    render(<QrScannerDialog open onOpenChange={vi.fn()} onScan={onScan} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/not a valid Stellar address/i);
    expect(onScan).not.toHaveBeenCalled();
  });

  it("decodes an uploaded image through the lazy decoder", async () => {
    const onScan = vi.fn();
    const { stream } = createStream();
    installMediaDevices(vi.fn().mockResolvedValue(stream));
    installBarcodeDetector(null);
    mockedDecodeQrFromImage.mockResolvedValueOnce(VALID_ADDRESS);

    render(<QrScannerDialog open onOpenChange={vi.fn()} onScan={onScan} />);

    const input = screen.getByLabelText("Upload a QR code image");
    const file = new File(["qr"], "qr.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(onScan).toHaveBeenCalledWith({ kind: "address", address: VALID_ADDRESS });
    });
    expect(mockedDecodeQrFromImage).toHaveBeenCalledWith(file);
  });

  it("reports image decoding errors accessibly", async () => {
    const onScan = vi.fn();
    const { stream } = createStream();
    installMediaDevices(vi.fn().mockResolvedValue(stream));
    installBarcodeDetector(null);
    mockedDecodeQrFromImage.mockRejectedValueOnce(new Error("decode failed"));

    render(<QrScannerDialog open onOpenChange={vi.fn()} onScan={onScan} />);

    const input = screen.getByLabelText("Upload a QR code image");
    const file = new File(["not-an-image"], "qr.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByRole("alert", {}, { timeout: 4000 })).toHaveTextContent(
      /could not read that image/i,
    );
    expect(onScan).not.toHaveBeenCalled();
  });
});
