export type TokenSearchPurpose = "signal" | "trade" | "buy" | "sell";
export interface TokenSearchResult {
  id: string;
  name: string;
  symbol: string;
  imageUrl?: string;
  mint: string | null;
  network: "bitcoin" | "solana";
  priceUsd?: number;
  marketCapUsd?: number;
  volume24hUsd?: number;
  change24hPercent?: number;
  marketCapRank?: number;
  decimals?: number;
  coingeckoId?: string;
  metadataSource?: "coingecko" | "solana";
  observedAt?: string | null;
  fetchedAt?: string;
  balanceAtomic?: string;
  owned?: boolean;
  identity?: "native-sol" | "wrapped-sol" | "known-mint";
  selectionHint?: string;
  liquidityUsd?: number;
  canSelect: boolean;
}
export interface TokenSearchResponse {
  tokens: TokenSearchResult[];
  source: "coingecko";
  fetchedAt: string;
  hasMore: boolean;
  defaultView: "wallet" | "market" | "search";
  dataError?: string;
  includesMarketResults?: boolean;
}
