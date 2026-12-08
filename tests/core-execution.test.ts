import { describe, expect, it } from "vitest";
import {
  allocatePlan,
  createReplayState,
  createReplayPrices,
  evaluateCondition,
  reserveAllocations,
  type AppState,
  type ExitRun,
  type Plan,
} from "../src/core";
import { settleRun } from "../src/server/engine";

function triggeredState(): { state: AppState; plan: Plan; run: ExitRun } {
  const now = Date.now();
  const at = new Date(now).toISOString();
  const state = createReplayState("execution-test", now);
  const basket = state.baskets[0];
  const allocations = allocatePlan(basket, state.portfolio!, 5000);
  state.portfolio = reserveAllocations(state.portfolio!, allocations);
  const plan: Plan = {
    id: "plan",
    name: "Cross-token paper exit",
    basketId: basket.id,
    basketVersion: 1,
    signalId: "bitcoin",
    operator: "lte",
    threshold: "97000",
    sellBps: 5000,
    status: "triggered",
    createdAt: at,
    updatedAt: at,
    activatedAt: at,
    allocations,
    runId: "run",
  };
  const run: ExitRun = {
    id: "run",
    planId: plan.id,
    status: "queued",
    createdAt: at,
    updatedAt: at,
    trigger: evaluateCondition(plan, state.prices.bitcoin, now),
    items: allocations.map((allocation, index) => ({
      id: `item-${index}`,
      assetId: allocation.assetId,
      quantityAtomic: allocation.saleAtomic,
      status: "queued",
      attempts: [],
    })),
  };
  state.plans = [plan];
  state.runs = [run];
  return { state, plan, run };
}

describe("paper execution item accounting", () => {
  it("fails closed when a combined run lacks per-item directions, preserving all reserved funds", () => {
    const { state, plan, run } = triggeredState();
    plan.direction = "both";
    run.direction = "both";
    const before = structuredClone(state.portfolio);
    settleRun(state, run);
    expect(state.portfolio).toEqual(before);
    expect(run.status).toBe("failed");
    expect(
      run.items.every(
        (item) => item.status === "failed" && item.error?.includes("direction"),
      ),
    ).toBe(true);
  });
  it("does not debit or credit a previously simulated item again", () => {
    const { state, plan, run } = triggeredState();
    settleRun(state, run);
    expect(plan.status).toBe("completed");
    expect(state.portfolio!.paperUsdcAtomic).toBe("3035250000");
    const firstResult = structuredClone(state.portfolio);
    settleRun(state, run);
    expect(state.portfolio).toEqual(firstResult);
    expect(run.items.every((item) => item.attempts.length === 1)).toBe(true);
  });

  it("retains only the failed item's reservation and retries without repeating successes", () => {
    const { state, plan, run } = triggeredState();
    state.prices.bonk.priceUsd = null;
    settleRun(state, run);
    expect(plan.status).toBe("partial");
    expect(state.portfolio!.balances.bonk).toBe("8500000000000");
    expect(state.portfolio!.reserved.bonk).toBe("4250000000000");
    expect(state.portfolio!.reserved["jupiter-exchange-solana"]).toBe("0");
    const success = run.items.find(
      (item) => item.assetId === "jupiter-exchange-solana",
    )!;
    expect(success.attempts).toHaveLength(1);

    state.prices = createReplayPrices();
    run.items.find((item) => item.assetId === "bonk")!.status = "queued";
    settleRun(state, run);
    expect(plan.status).toBe("completed");
    expect(state.portfolio!.paperUsdcAtomic).toBe("3035250000");
    expect(state.portfolio!.reserved.bonk).toBe("0");
    expect(success.attempts).toHaveLength(1);
    expect(
      run.items
        .find((item) => item.assetId === "bonk")!
        .attempts.map((attempt) => attempt.outcome),
    ).toEqual(["failed", "simulated"]);
  });

  it("cannot settle an exit after its plan was cancelled", () => {
    const { state, plan, run } = triggeredState();
    plan.status = "cancelled";
    state.portfolio!.reserved = {};
    const before = structuredClone(state.portfolio);
    settleRun(state, run);
    expect(run.status).toBe("cancelled");
    expect(state.portfolio).toEqual(before);
    expect(run.items.every((item) => item.attempts.length === 0)).toBe(true);
  });
});
