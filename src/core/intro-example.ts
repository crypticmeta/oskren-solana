/** Shared introductory settings, never a market quote or permission to trade. */
export const INTRO_EXAMPLE = {
  version: 4 as const,
  signalId: "solana",
  operator: "gte" as const,
  threshold: "200",
  direction: "both" as const,
  budgetUsdc: "50",
  sellBps: 2500 as const,
  basket: { name: "BONK", assetIds: ["bonk"] },
  entryBasket: { name: "JUP", assetIds: ["jupiter-exchange-solana"] },
};
