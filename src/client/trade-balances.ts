import type { AppState } from "@/core/types";

export function availableTradeBalances(
  state: AppState,
  mode: "paper" | "wallet",
): Record<string, string> {
  const portfolio = state.portfolio;
  if (
    !portfolio ||
    (mode === "wallet" &&
      (!state.walletAddress ||
        state.walletImport?.status !== "ready" ||
        state.walletImport.address !== state.walletAddress ||
        portfolio.source !== "wallet" ||
        portfolio.walletAddress !== state.walletAddress ||
        portfolio.paperModified))
  )
    return {};
  return Object.fromEntries(
    state.assets.flatMap((asset) => {
      const balance = portfolio.balances[asset.id],
        reserved = portfolio.reserved[asset.id] || "0";
      if (
        !asset.canSell ||
        !asset.mint ||
        asset.id === "usd-coin" ||
        portfolio.tokenRestrictions?.[asset.id] ||
        !/^\d+$/.test(balance || "") ||
        !/^\d+$/.test(reserved)
      )
        return [];
      const available = BigInt(balance) - BigInt(reserved);
      return available > 0n ? [[asset.id, available.toString()]] : [];
    }),
  );
}
