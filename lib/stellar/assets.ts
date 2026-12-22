import type { HorizonNetworkId } from "@/lib/stellar/horizon";

export interface CuratedAsset {
  code: string;
  issuer: string;
  name: string;
}

export const CURATED_ASSETS: Record<HorizonNetworkId, CuratedAsset[]> = {
  stellar: [
    {
      code: "USDC",
      issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      name: "USD Coin",
    },
  ],
  testnet: [],
  futurenet: [],
};
