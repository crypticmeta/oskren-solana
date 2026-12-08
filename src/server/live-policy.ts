import type { AppState, Plan } from "../core";
import { evaluateCondition } from "../core";
import { observationMaxAgeSeconds } from "./config";
import { AppError } from "./errors";
import { checkedFlow } from "./flow-plan";

// RPC getGenesisHash returns the complete hash, not CAIP-2's shortened chain reference.
export const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export function hasUnresolvedTransactions(state: AppState) {
  return state.runs.some((run) =>
    run.items.some(
      (item) =>
        item.status === "submitted" || item.status === "outcome_unknown",
    ),
  );
}
export function requireWalletExecution(state: AppState) {
  if (
    !state.walletAddress ||
    state.portfolio?.source !== "wallet" ||
    state.portfolio.walletAddress !== state.walletAddress
  )
    throw new AppError(
      409,
      "Verify your wallet and import its real balances before using wallet execution.",
    );
  if (
    state.walletImport &&
    (state.walletImport.address !== state.walletAddress ||
      state.walletImport.status !== "ready")
  )
    throw new AppError(
      409,
      "Wait for your wallet balances to finish importing before using Live.",
    );
  if (state.portfolio.paperModified || state.portfolio.paperUsdcAtomic !== "0")
    throw new AppError(
      409,
      "This snapshot has been used for paper trades. Import fresh real wallet balances before using wallet execution.",
    );
  if (state.market.mode !== "live" || state.market.error)
    throw new AppError(
      409,
      "Wallet execution requires available live CoinGecko observations.",
    );
  return state.walletAddress;
}
export function requireLiveSignal(state: AppState, signalId: string) {
  const observation = state.prices[signalId];
  if (
    observation?.source !== "coingecko" ||
    evaluateCondition(
      { signalId, operator: "gte", threshold: "1" },
      observation,
      Date.now(),
      observationMaxAgeSeconds(),
    ).outcome === "unknown"
  )
    throw new AppError(
      409,
      "Wait for a fresh live observation of the selected signal before activating wallet execution.",
    );
}

/** Every graph signal must be fresh before a Live flow can reserve real balances. */
export function requirePlanLiveSignals(state: AppState, plan: Plan): void {
  if (!plan.flow) return requireLiveSignal(state, plan.signalId);
  for (const node of checkedFlow(plan.flow).nodes)
    if (node.type === "signal") requireLiveSignal(state, node.assetId);
}
