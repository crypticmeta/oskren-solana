import type { AppState } from "@/core/types";
import { walletImportIsReading } from "@/core/wallet-import";
import { walletConnectionError, walletRecoveryAction } from "./wallet";

export interface WalletRestingView {
  step: "choose" | "connected" | "error";
  title: string;
  error: string;
  errorAction: "retry" | "choose" | "plans" | "market" | "check";
  retry: "connect" | "import" | "check";
  retryLabel: string;
}

const UNSETTLED_STATUSES = new Set([
  "active",
  "paused",
  "triggered",
  "partial",
  "failed",
]);

/** Restoring a dialog must not turn a verified address into a loaded snapshot. */
export function deriveWalletRestingView(
  state: AppState | null | undefined,
  providerAvailable: boolean,
): WalletRestingView {
  const initial: WalletRestingView = {
    step: "choose",
    title: "Connect wallet",
    error: "",
    errorAction: "retry",
    retry: "connect",
    retryLabel: "Try again",
  };
  if (!state?.walletAddress) return initial;

  const address = state.walletAddress;
  const currentImport =
    state.walletImport?.address === address ? state.walletImport : undefined;
  if (walletImportIsReading(currentImport))
    return {
      ...initial,
      step: "error",
      title: "Loading balances",
      error: "Balances are still loading. Check their status shortly.",
      errorAction: "check",
      retry: "check",
      retryLabel: "Check status",
    };
  if (!providerAvailable)
    return {
      ...initial,
      step: "error",
      title: "Reconnect wallet",
      error: "Reconnect the wallet linked to this workspace.",
      errorAction: "choose",
      retryLabel: "Choose a wallet",
    };

  const ready =
    currentImport?.status === "ready" &&
    state.portfolio?.source === "wallet" &&
    state.portfolio.walletAddress === address;
  if (ready) return { ...initial, step: "connected", title: "Your wallet" };

  const failed = currentImport?.status === "error";
  const recovery: WalletRestingView = {
    ...initial,
    step: "error",
    title: failed ? "Balances unavailable" : "Load balances",
    error: "Your wallet is verified. Load your balances to continue.",
    retry: "import",
    retryLabel: failed ? "Retry balances" : "Load balances",
  };
  if (state.plans.some((plan) => UNSETTLED_STATUSES.has(plan.status)))
    return {
      ...recovery,
      error:
        "Finish or cancel your unfinished plans before loading new balances.",
      errorAction: "plans",
      retryLabel: "View plans",
    };
  if (state.market.mode !== "live")
    return {
      ...recovery,
      error: "Switch to live prices before loading wallet balances.",
      errorAction: "market",
      retryLabel: "Enable live prices",
    };
  if (!failed) return recovery;

  // Persisted strings are untrusted display input. Only the existing safe
  // classifier may turn them into user-facing copy and a recovery destination.
  const cause = new Error(currentImport.error || "");
  const action = walletRecoveryAction(cause);
  // Current authoritative flags above take precedence over a historical refusal.
  // Once that blocker clears, retry the import instead of sending users in a loop.
  if (action.kind === "plans" || action.kind === "market")
    return {
      ...recovery,
      error: walletConnectionError(undefined, "importing"),
    };
  return {
    ...recovery,
    title: action.kind === "choose" ? "Reconnect wallet" : recovery.title,
    error: walletConnectionError(cause, "importing"),
    errorAction: action.kind,
    retry: action.kind === "choose" ? "connect" : "import",
    retryLabel:
      action.kind === "choose"
        ? "Choose a wallet"
        : action.kind === "check"
          ? "Check status"
          : "Retry balances",
  };
}
