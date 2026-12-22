"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Image as ImageIcon } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { parseQrPayload, type QrScanResult } from "@/lib/qr-payload";

interface DetectedBarcode {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

function getBarcodeDetectorCtor(): BarcodeDetectorCtor | null {
  if (typeof window === "undefined") return null;
  const ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  return typeof ctor === "function" ? ctor : null;
}

type ScannerStatus =
  | "idle"
  | "starting"
  | "scanning"
  | "denied"
  | "no-camera"
  | "unsupported"
  | "decoding"
  | "invalid"
  | "error";

export interface QrScannerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with a validated Stellar address or SEP-0007 payment result. */
  onScan: (result: QrScanResult) => void;
  title?: string;
  description?: string;
}

/**
 * Accessible QR scanner dialog that fills recipient fields from a plain
 * Stellar address (`G...`/`M...`) or a SEP-0007 `web+stellar:pay` URI.
 *
 * Uses `getUserMedia` with the native `BarcodeDetector` for live scanning and
 * a lazy-loaded client-side decoder for uploaded images. The camera stream is
 * always stopped when the dialog closes or unmounts.
 */
export function QrScannerDialog({
  open,
  onOpenChange,
  onScan,
  title = "Scan QR code",
  description = "Point your camera at a Stellar address or SEP-0007 payment QR code, or upload an image of it.",
}: QrScannerDialogProps) {
  const [status, setStatus] = useState<ScannerStatus>("idle");
  const [message, setMessage] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const intervalRef = useRef<number | null>(null);
  const detectingRef = useRef(false);
  const startingRef = useRef(false);
  const openRef = useRef(open);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const onScanRef = useRef(onScan);
  const onOpenChangeRef = useRef(onOpenChange);

  useEffect(() => {
    onScanRef.current = onScan;
    onOpenChangeRef.current = onOpenChange;
  }, [onScan, onOpenChange]);

  const stopCamera = useCallback(() => {
    startingRef.current = false;
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore tracks that are already stopped
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.srcObject = null;
      } catch {
        // ignore jsdom / detached video elements
      }
    }
    detectingRef.current = false;
  }, []);

  const handleDecoded = useCallback(
    (raw: string) => {
      const parsed = parseQrPayload(raw);
      if (!parsed) {
        setStatus("invalid");
        setMessage(
          "That QR code is not a valid Stellar address or SEP-0007 payment link. Try another code.",
        );
        return;
      }
      stopCamera();
      onScanRef.current(parsed);
      onOpenChangeRef.current(false);
    },
    [stopCamera],
  );

  const startCamera = useCallback(async () => {
    setStatus("starting");
    setMessage(null);

    const hasCameraApi =
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function";

    if (!hasCameraApi) {
      setStatus("unsupported");
      setMessage(
        "Camera scanning is not supported in this browser. Upload an image of the QR code instead.",
      );
      return;
    }

    const Detector = getBarcodeDetectorCtor();
    if (!Detector) {
      setStatus("unsupported");
      setMessage(
        "Live QR scanning is not supported in this browser. Upload an image of the QR code instead.",
      );
      return;
    }

    startingRef.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });

      if (!openRef.current) {
        for (const track of stream.getTracks()) track.stop();
        startingRef.current = false;
        return;
      }

      streamRef.current = stream;

      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          // Autoplay can be rejected in tests/background tabs; frames may still render.
        }
      }

      const detector = new Detector({ formats: ["qr_code"] });
      setStatus("scanning");

      intervalRef.current = window.setInterval(async () => {
        if (detectingRef.current || !videoRef.current) return;
        detectingRef.current = true;
        try {
          const codes = await detector.detect(videoRef.current);
          const raw = codes.find(
            (code) => typeof code.rawValue === "string" && code.rawValue.trim(),
          )?.rawValue;
          if (raw) handleDecoded(raw);
        } catch {
          // Frame decoding can fail transiently while the video warms up.
        } finally {
          detectingRef.current = false;
        }
      }, 250);
    } catch (error) {
      startingRef.current = false;
      const name = (error as { name?: string } | null)?.name ?? "";
      if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
        setStatus("denied");
        setMessage(
          "Camera permission was denied. Allow camera access in your browser settings, or upload an image of the QR code instead.",
        );
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
        setStatus("no-camera");
        setMessage("No camera was found on this device. Upload an image of the QR code instead.");
      } else {
        setStatus("error");
        setMessage("The camera could not be started. Upload an image of the QR code instead.");
      }
    }
  }, [handleDecoded]);

  useEffect(() => {
    openRef.current = open;
    if (open) {
      void startCamera();
    } else {
      stopCamera();
      setStatus("idle");
      setMessage(null);
    }
    return () => {
      if (!open) return;
      // Cleanup runs when `open` flips or the component unmounts.
      stopCamera();
    };
  }, [open, startCamera, stopCamera]);

  useEffect(() => {
    return () => {
      openRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      stopCamera();
    }
    onOpenChange(nextOpen);
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setStatus("decoding");
    setMessage(null);
    try {
      const { decodeQrFromImage } = await import("@/lib/qr-image-decoder");
      const raw = await decodeQrFromImage(file);
      if (!raw || !raw.trim()) {
        setStatus("invalid");
        setMessage("No QR code was found in that image. Try a clearer image.");
        return;
      }
      handleDecoded(raw);
    } catch {
      setStatus("error");
      setMessage("Could not read that image. Try a different image or use the camera.");
    }
  };

  const showVideo = status === "starting" || status === "scanning";

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="relative overflow-hidden rounded-xl border border-zinc-200 bg-zinc-950 dark:border-zinc-800">
            {showVideo ? (
              <video
                ref={videoRef}
                className="h-64 w-full object-cover"
                muted
                playsInline
                aria-label="Camera preview"
              />
            ) : (
              <div className="flex h-64 w-full flex-col items-center justify-center gap-2 text-zinc-400">
                <Camera className="h-8 w-8" aria-hidden="true" />
                <span className="text-sm">Camera preview</span>
              </div>
            )}
          </div>

          <div aria-live="polite" role="status" className="text-sm text-zinc-600 dark:text-zinc-300">
            {(status === "starting" || status === "idle") && "Starting camera…"}
            {status === "scanning" && "Hold the QR code inside the frame."}
            {status === "decoding" && "Reading image…"}
          </div>

          {message && (
            <p
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
            >
              {message}
            </p>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="sr-only"
            aria-label="Upload a QR code image"
            onChange={handleFileChange}
          />
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => fileInputRef.current?.click()}
            className="gap-2"
          >
            <ImageIcon className="h-4 w-4" aria-hidden="true" />
            Upload image
          </Button>
          <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default QrScannerDialog;
