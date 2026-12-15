import type { AppState } from "../core/types";
import { AppError } from "./errors";

/** Historical simulation records stay stored but are not part of the public product. */
export function publicLiveState(state: AppState): AppState {
  const plans = state.plans.filter((plan) => plan.executionMode === "wallet");
  const planIds = new Set(plans.map((plan) => plan.id));
  const runs = state.runs.filter(
    (run) => run.executionMode === "wallet" && planIds.has(run.planId),
  );
  const runIds = new Set(runs.map((run) => run.id));
  return {
    ...state,
    portfolio:
      state.portfolio?.source === "wallet" && !state.portfolio.paperModified
        ? state.portfolio
        : null,
    prices: Object.fromEntries(
      Object.entries(state.prices).filter(
        ([, value]) => value.source === "coingecko",
      ),
    ),
    market: { ...state.market, mode: "live" },
    plans,
    runs,
    activity: state.activity.filter((event) =>
      event.planId
        ? planIds.has(event.planId)
        : event.runId
          ? runIds.has(event.runId)
          : !/^(market\.live-upgrade|replay|reset)/.test(event.type),
    ),
  };
}

export function publicLiveResponse(value: unknown): unknown {
  if (
    value &&
    typeof value === "object" &&
    "ownerId" in value &&
    "plans" in value &&
    Array.isArray(value.plans) &&
    "runs" in value &&
    "market" in value
  )
    return publicLiveState(value as AppState);
  return value;
}

export function requirePublicLiveInput(value: unknown) {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (
    input.mode === "paper" ||
    input.executionMode === "paper" ||
    ["reset", "replayTick"].includes(String(input.type)) ||
    (input.type === "setMarketMode" && input.mode !== "live")
  )
    throw new AppError(
      410,
      "Simulation is no longer available. Create a plan using your connected wallet.",
    );
  if (
    ("executionMode" in input && input.executionMode !== "wallet") ||
    ("mode" in input &&
      input.mode !== "wallet" &&
      !(input.type === "setMarketMode" && input.mode === "live"))
  )
    throw new AppError(400, "Choose Live wallet execution.");
}

export function requireLivePlanOperation(state: AppState, value: unknown) {
  if (!value || typeof value !== "object") return;
  const input = value as Record<string, unknown>;
  if (typeof input.planId === "string") {
    const plan = state.plans.find((plan) => plan.id === input.planId);
    if (plan && plan.executionMode !== "wallet")
      throw new AppError(410, "This historical simulation is read-only.");
  }
  if (typeof input.runId === "string") {
    const run = state.runs.find((run) => run.id === input.runId);
    if (run && run.executionMode !== "wallet")
      throw new AppError(410, "This historical simulation is read-only.");
  }
}
