"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useWallet } from "@/context/wallet-context";
import type { AccountBalance, AccountSummary } from "@/lib/api/transactions";
import { CURATED_ASSETS, type CuratedAsset } from "@/lib/stellar/assets";
import {
  buildChangeTrustTransaction,
  calculateReserveImpact,
  canRemoveTrustline,
  submitChangeTrustTransaction,
} from "@/lib/stellar/trustlines";
import { signFreighterTransaction } from "@/lib/stellar/freighter";
import { isValidStellarAddress } from "@/utils/stellarAddress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

interface IssuerMetadata {
  assetName: string | null;
  image: string | null;
  verified: boolean;
  authRequired: boolean;
  clawbackEnabled: boolean;
  authRevocable: boolean;
  homeDomain: string | null;
}

export default function TrustlineManager({
  data,
  onChanged,
}: {
  data: AccountSummary;
  onChanged: () => void;
}) {
  const { address, network } = useWallet();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<CuratedAsset | null>(null);
  const [customCode, setCustomCode] = useState("");
  const [customIssuer, setCustomIssuer] = useState("");
  const [metadata, setMetadata] = useState<IssuerMetadata | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const curated = network.id in CURATED_ASSETS
    ? CURATED_ASSETS[network.id as keyof typeof CURATED_ASSETS]
    : [];
  const code = selected?.code ?? customCode.trim().toUpperCase();
  const issuer = selected?.issuer ?? customIssuer.trim().toUpperCase();
  const validCode = /^[A-Z0-9]{1,12}$/.test(code);
  const validIssuer = issuer.startsWith("G") && isValidStellarAddress(issuer);
  const alreadyAdded = data.trustlines.some(
    (line) => line.assetCode === code && line.assetIssuer === issuer,
  );
  const reserve = calculateReserveImpact(
    data.nativeBalance,
    data.subentryCount,
    data.nativeBalance === "0" ? "0" : "0",
  );

  useEffect(() => {
    if (!validIssuer || !code) {
      setMetadata(null);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/issuer-meta?network=${encodeURIComponent(network.id)}&issuer=${encodeURIComponent(issuer)}&code=${encodeURIComponent(code)}`, {
      signal: controller.signal,
    })
      .then((response) => response.ok ? response.json() : null)
      .then((value) => setMetadata(value))
      .catch(() => setMetadata(null));
    return () => controller.abort();
  }, [code, issuer, network.id, validIssuer]);

  const executeChangeTrust = async (assetCode: string, assetIssuer: string, limit: "0" | "MAX") => {
    if (!address) {
      toast.error("Connect a wallet first.");
      return;
    }
    setSubmitting(true);
    try {
      const xdr = await buildChangeTrustTransaction({
        sourceAddress: address,
        code: assetCode,
        issuer: assetIssuer,
        limit,
        network,
      });
      const signedXdr = await signFreighterTransaction(
        xdr,
        network.passphrase ?? (
          network.id === "stellar"
            ? "Public Global Stellar Network ; September 2015"
            : network.id === "testnet"
              ? "Test SDF Network ; September 2015"
              : "Test SDF Future Network ; October 2022"
        ),
        address,
      );
      await submitChangeTrustTransaction(signedXdr, network);
      toast.success(limit === "0"
        ? `${assetCode} trustline removed`
        : `${assetCode} trustline added`);
      setOpen(false);
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Trustline transaction failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const removeTrustline = async (line: AccountBalance) => {
    if (!line.assetIssuer) return;
    const eligibility = canRemoveTrustline(line);
    if (!eligibility.eligible) {
      toast.error(eligibility.reason);
      return;
    }
    await executeChangeTrust(line.assetCode, line.assetIssuer, "0");
  };

  return (
    <div className="mt-3">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <button
            type="button"
            className="rounded-lg border border-[#3A3A3A] px-3 py-1.5 text-xs font-medium hover:border-[#666]"
          >
            Add asset
          </button>
        </DialogTrigger>
        <DialogContent className="bg-[#140D13] text-white">
          <DialogHeader>
            <DialogTitle>Add trustline</DialogTitle>
            <DialogDescription>
              Adding an asset increases the account reserve by 0.5 XLM.
            </DialogDescription>
          </DialogHeader>

          {curated.length > 0 && (
            <div className="grid gap-2">
              {curated.map((asset) => (
                <button
                  type="button"
                  key={`${asset.code}:${asset.issuer}`}
                  onClick={() => setSelected(asset)}
                  className={`rounded-lg border p-3 text-left ${selected?.issuer === asset.issuer ? "border-green-500" : "border-[#3A3A3A]"}`}
                >
                  <div className="font-medium">{asset.name} ({asset.code})</div>
                  <div className="mt-1 truncate text-xs text-gray-400">{asset.issuer}</div>
                </button>
              ))}
            </div>
          )}

          {!selected && (
            <div className="grid gap-3">
              <label className="grid gap-1 text-xs">
                Asset code
                <input
                  value={customCode}
                  onChange={(event) => {
                    setCustomCode(event.target.value.toUpperCase());
                    setSelected(null);
                  }}
                  className="rounded-md border border-[#3A3A3A] bg-[#121212] px-3 py-2"
                  placeholder="USDC"
                />
              </label>
              <label className="grid gap-1 text-xs">
                Issuer address
                <input
                  value={customIssuer}
                  onChange={(event) => {
                    setCustomIssuer(event.target.value.trim().toUpperCase());
                    setSelected(null);
                  }}
                  className="rounded-md border border-[#3A3A3A] bg-[#121212] px-3 py-2"
                  placeholder="G..."
                />
              </label>
            </div>
          )}

          {validIssuer && validCode && (
            <div className="rounded-lg border border-[#3A3A3A] p-3 text-xs">
              {metadata?.assetName || metadata?.image ? (
                <p>{metadata.assetName ?? code} · Issuer metadata found</p>
              ) : (
                <p>Unverified issuer</p>
              )}
              {metadata?.authRequired && <p className="mt-1 text-yellow-400">Issuer requires authorization.</p>}
              {metadata?.clawbackEnabled && <p className="mt-1 text-red-400">Issuer enables clawback. Funds may be revoked.</p>}
              <p className="mt-2">Reserve increase: {reserve.reserveIncrease} XLM</p>
              <p>Spendable after: {reserve.spendableAfter} XLM</p>
            </div>
          )}

          <DialogFooter>
            <button
              type="button"
              disabled={!validCode || !validIssuer || alreadyAdded || submitting}
              onClick={() => executeChangeTrust(code, issuer, "MAX")}
              className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-black disabled:opacity-40"
            >
              {submitting ? "Submitting..." : alreadyAdded ? "Already added" : "Add trustline"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {data.trustlines.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {data.trustlines.map((line) => {
            const eligibility = canRemoveTrustline(line);
            return (
              <div key={`${line.assetCode}:${line.assetIssuer}`} className="flex items-center gap-2 rounded-lg border border-[#2E2E2E] px-2 py-1 text-xs">
                <span>{line.assetCode} · {line.balance}</span>
                <button
                  type="button"
                  disabled={!eligibility.eligible || submitting}
                  title={eligibility.reason}
                  onClick={() => removeTrustline(line)}
                  className="text-red-400 disabled:cursor-not-allowed disabled:text-gray-600"
                >
                  Remove
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
