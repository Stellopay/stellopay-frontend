/**
 * @fileoverview Lazy-loaded QR decoder for uploaded images.
 *
 * This module is intentionally loaded through a dynamic `import()` from the
 * QR scanner dialog so the decoder never ships in the route bundle. It prefers
 * the native `BarcodeDetector` when present and falls back to `jsqr` drawn on
 * an off-screen canvas.
 */

type DetectedBarcode = { rawValue?: string };

type BarcodeDetectorLike = {
  detect(source: CanvasImageSource | ImageBitmap): Promise<DetectedBarcode[]>;
};

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

function getBarcodeDetector(): BarcodeDetectorCtor | null {
  if (typeof globalThis === "undefined") return null;
  const ctor = (globalThis as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  return typeof ctor === "function" ? ctor : null;
}

async function loadImageElement(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Could not read the selected image."));
      image.src = url;
    });
    return image;
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function canvasFromImage(image: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Your browser cannot decode images.");
  context.drawImage(image, 0, 0);
  return canvas;
}

/**
 * Decodes a QR code from an uploaded image entirely on the client.
 * Returns the raw decoded string, or `null` when no QR code was found.
 */
export async function decodeQrFromImage(file: File): Promise<string | null> {
  const image = await loadImageElement(file);
  try {
    const canvas = canvasFromImage(image);
    const Detector = getBarcodeDetector();

    if (Detector) {
      try {
        const detector = new Detector({ formats: ["qr_code"] });
        const codes = await detector.detect(canvas);
        const value = codes.find((code) => typeof code.rawValue === "string" && code.rawValue.trim())?.rawValue;
        if (value) return value;
      } catch {
        // Fall through to the software decoder.
      }
    }

    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    const { width, height } = canvas;
    if (!width || !height) return null;
    const imageData = context.getImageData(0, 0, width, height);
    const { default: jsQR } = await import("jsqr");
    const result = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: "attemptBoth",
    });
    return result?.data?.trim() ? result.data : null;
  } finally {
    if (image.src.startsWith("blob:")) URL.revokeObjectURL(image.src);
  }
}
