export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";

/** Display aliases never change an asset's identity, mint, balances or units. */
export function tradeAssetDisplay(
  asset: { symbol: string; name: string; mint?: string | null },
  context: "trade" | "signal" = "trade",
) {
  const isWrappedSol = asset.mint === WRAPPED_SOL_MINT;
  return {
    symbol: context === "trade" && isWrappedSol ? "SOL" : asset.symbol,
    name: context === "trade" && isWrappedSol ? "Solana" : asset.name,
    isWrappedSol,
    detail:
      context === "trade" && isWrappedSol
        ? "Trades use wrapped SOL. Native SOL for network fees is separate."
        : undefined,
  };
}
