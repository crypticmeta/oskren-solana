import bs58 from "bs58";
import type { Asset } from "./types";

export const ASSET_IDS = [
  "bitcoin",
  "solana",
  "jupiter-exchange-solana",
  "bonk",
  "dogwifcoin",
  "usd-coin",
] as const;

// Target mints and decimals verified against CoinGecko /coins/{id}
// detail_platforms.solana metadata on 2026-12-05. Tickers are labels, not identities.
export const ASSETS: Asset[] = [
  {
    id: "bitcoin",
    imageUrl:
      "https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png?1696501400",
    symbol: "BTC",
    name: "Bitcoin",
    mint: null,
    decimals: 8,
    canSell: false,
  },
  {
    id: "solana",
    imageUrl:
      "https://coin-images.coingecko.com/coins/images/4128/large/solana.png?1718769756",
    symbol: "SOL",
    name: "Solana",
    mint: null,
    decimals: 9,
    canSell: false,
  },
  {
    id: "jupiter-exchange-solana",
    imageUrl:
      "https://coin-images.coingecko.com/coins/images/34188/large/jup.png?1704266489",
    symbol: "JUP",
    name: "Jupiter",
    decimals: 6,
    canSell: true,
    mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  },
  {
    id: "bonk",
    imageUrl:
      "https://coin-images.coingecko.com/coins/images/28600/large/bonk.jpg?1696527587",
    symbol: "BONK",
    name: "Bonk",
    decimals: 5,
    canSell: true,
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  },
  {
    id: "dogwifcoin",
    imageUrl:
      "https://coin-images.coingecko.com/coins/images/33566/large/dogwifhat.jpg?1702499428",
    symbol: "WIF",
    name: "dogwifhat",
    decimals: 6,
    canSell: true,
    mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  },
  {
    id: "usd-coin",
    imageUrl:
      "https://coin-images.coingecko.com/coins/images/6319/large/USDC.png?1769615602",
    symbol: "USDC",
    name: "USDC",
    decimals: 6,
    canSell: false,
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  },
];

/** Canonical mint identities are independent of mutable token names and symbols. */
export function isSolanaMint(mint: string): boolean {
  try {
    if (mint.length < 32 || mint.length > 44) return false;
    const bytes = bs58.decode(mint);
    return bytes.length === 32 && bs58.encode(bytes) === mint;
  } catch {
    return false;
  }
}
export function assetIdForMint(mint: string): string {
  if (!isSolanaMint(mint)) throw new Error("Invalid Solana mint address");
  return ASSETS.find((asset) => asset.mint === mint)?.id || `solana:${mint}`;
}
export function mintFromAssetId(id: string): string | null {
  const seeded = ASSETS.find((asset) => asset.id === id);
  if (seeded) return seeded.mint;
  const mint = id.startsWith("solana:") ? id.slice(7) : "";
  return isSolanaMint(mint) && assetIdForMint(mint) === id ? mint : null;
}
export function isAssetId(id: string): boolean {
  return (
    ASSETS.some((asset) => asset.id === id) || mintFromAssetId(id) !== null
  );
}
export function getAsset(
  id: string,
  catalog: readonly Asset[] = ASSETS,
): Asset | undefined {
  return catalog.find((asset) => asset.id === id);
}
