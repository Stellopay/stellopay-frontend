import { NextRequest, NextResponse } from "next/server";
import { isValidStellarAddress } from "@/utils/stellarAddress";
import { getHorizonBaseUrl, isHorizonNetworkId } from "@/lib/stellar/horizon";

export const runtime = "nodejs";

const ISSUER_META_TIMEOUT_MS = 5_000;
const TOML_MAX_BYTES = 200_000;

export async function GET(request: NextRequest) {
  const issuer = request.nextUrl.searchParams.get("issuer")?.trim().toUpperCase();
  const networkId = request.nextUrl.searchParams.get("network");
  if (!issuer || !isValidStellarAddress(issuer) || issuer.startsWith("M") ||
      !networkId || !isHorizonNetworkId(networkId)) {
    return NextResponse.json({ error: "Invalid issuer or network." }, { status: 400 });
  }

  try {
    const network = { id: networkId, name: networkId };
    const issuerUrl = `${getHorizonBaseUrl(network)}/accounts/${encodeURIComponent(issuer)}`;
    const issuerController = new AbortController();
    const issuerTimer = setTimeout(() => issuerController.abort(), ISSUER_META_TIMEOUT_MS);
    let issuerBody: any;
    try {
      const response = await fetch(issuerUrl, {
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: issuerController.signal,
      });
      if (!response.ok) throw new Error("Issuer account was not found.");
      issuerBody = await response.json();
    } finally {
      clearTimeout(issuerTimer);
    }

    const homeDomain = typeof issuerBody.home_domain === "string"
      ? issuerBody.home_domain.trim()
      : "";
    const flags = issuerBody.flags ?? {};
    let assetName: string | null = null;
    let image: string | null = null;

    if (homeDomain) {
      try {
        const hostname = new URL(`https://${homeDomain}`).hostname;
        if (hostname) {
          const tomlUrl = `https://${hostname}/.well-known/stellar.toml`;
          const tomlController = new AbortController();
          const tomlTimer = setTimeout(() => tomlController.abort(), ISSUER_META_TIMEOUT_MS);
          try {
            const response = await fetch(tomlUrl, {
              headers: { Accept: "text/plain" },
              cache: "no-store",
              signal: tomlController.signal,
            });
            if (response.ok) {
              const reader = response.body?.getReader();
              if (reader) {
                let received = 0;
                let text = "";
                const decoder = new TextDecoder();
                while (true) {
                  const chunk = await reader.read();
                  if (chunk.done) break;
                  received += chunk.value.byteLength;
                  if (received > TOML_MAX_BYTES) break;
                  text += decoder.decode(chunk.value, { stream: true });
                }
                text += decoder.decode();
                if (received <= TOML_MAX_BYTES) {
                  const currencyBlocks = text.split(/\n\s*\[\[\s*CURRENCIES\s*\]\]\s*/i);
                  for (const block of currencyBlocks.slice(1)) {
                    const code = block.match(/(?:^|\n)\s*code\s*=\s*"([^"]+)"/i)?.[1];
                    if (!code || code.toUpperCase() !== request.nextUrl.searchParams.get("code")?.trim().toUpperCase()) continue;
                    assetName = block.match(/(?:^|\n)\s*name\s*=\s*"([^"]+)"/i)?.[1] ?? null;
                    image = block.match(/(?:^|\n)\s*image\s*=\s*"([^"]+)"/i)?.[1] ?? null;
                    break;
                  }
                }
              }
            }
          } finally {
            clearTimeout(tomlTimer);
          }
        }
      } catch {
        // Metadata failures deliberately degrade to unverified issuer.
      }
    }

    return NextResponse.json({
      issuer,
      homeDomain: homeDomain || null,
      assetName,
      image,
      authRequired: Boolean(flags.auth_required),
      authRevocable: Boolean(flags.auth_revocable),
      clawbackEnabled: Boolean(flags.auth_clawback_enabled),
      verified: Boolean(assetName || image),
    });
  } catch {
    return NextResponse.json({
      issuer,
      homeDomain: null,
      assetName: null,
      image: null,
      authRequired: false,
      authRevocable: false,
      clawbackEnabled: false,
      verified: false,
    });
  }
}
