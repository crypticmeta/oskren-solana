import { describe, expect, it } from "vitest";
import { createReplayState, type Plan } from "../src/core";
import {
  publicLiveResponse,
  publicLiveState,
  requireLivePlanOperation,
  requirePublicLiveInput,
} from "../src/server/public-live";

function fixture() {
  const state = createReplayState("public-owner");
  const now = new Date().toISOString();
  const base: Omit<Plan, "id" | "executionMode"> = {
    name: "Rule",
    signalId: "solana",
    operator: "gte",
    threshold: "50",
    basketId: "speculative",
    basketVersion: 1,
    sellBps: 2500,
    status: "draft",
    createdAt: now,
    updatedAt: now,
    allocations: [],
  };
  state.plans = [
    { ...base, id: "old", executionMode: "paper" },
    { ...base, id: "real", executionMode: "wallet" },
  ];
  state.activity = [
    {
      id: "old-event",
      at: now,
      type: "plan.created",
      message: "Historical",
      planId: "old",
    },
    {
      id: "real-event",
      at: now,
      type: "plan.created",
      message: "Real",
      planId: "real",
    },
  ];
  return state;
}
describe("public Live product boundary", () => {
  it("hides simulation holdings, observations and records without deleting stored history", () => {
    const state = fixture(),
      view = publicLiveState(state);
    expect(view.portfolio).toBeNull();
    expect(view.prices).toEqual({});
    expect(view.market.mode).toBe("live");
    expect(view.plans.map((p) => p.id)).toEqual(["real"]);
    expect(view.activity.map((e) => e.id)).toEqual(["real-event"]);
    expect(state.plans).toHaveLength(2);
    expect(state.portfolio?.source).toBe("replay");
  });
  it("preserves an actual wallet snapshot and rejects tainted simulated copies", () => {
    const state = fixture();
    state.portfolio!.source = "wallet";
    expect(publicLiveState(state).portfolio).toEqual(state.portfolio);
    state.portfolio!.paperModified = true;
    expect(publicLiveState(state).portfolio).toBeNull();
  });
  it("projects state-shaped HTTP responses while preserving budget DTOs", () => {
    expect(
      (publicLiveResponse(fixture()) as ReturnType<typeof publicLiveState>)
        .plans,
    ).toHaveLength(1);
    const budget = { budgets: [], requests: [] };
    expect(publicLiveResponse(budget)).toBe(budget);
  });
  it.each([
    { executionMode: "paper" },
    { mode: "paper" },
    { type: "reset" },
    { type: "replayTick" },
    { type: "setMarketMode", mode: "replay" },
  ])("rejects retired simulation writes %j", (input) => {
    expect(() => requirePublicLiveInput(input)).toThrow(
      "Simulation is no longer available",
    );
  });
  it("rejects malformed modes instead of silently coercing them", () => {
    expect(() => requirePublicLiveInput({ mode: "invalid" })).toThrow(
      "Choose Live",
    );
    expect(() => requirePublicLiveInput({ executionMode: "invalid" })).toThrow(
      "Choose Live",
    );
    expect(() =>
      requirePublicLiveInput({ type: "setMarketMode", mode: "live" }),
    ).not.toThrow();
  });
  it("keeps historical plans read-only and permits real plan controls", () => {
    const state = fixture();
    expect(() =>
      requireLivePlanOperation(state, { type: "activate", planId: "old" }),
    ).toThrow("read-only");
    expect(() =>
      requireLivePlanOperation(state, { type: "activate", planId: "real" }),
    ).not.toThrow();
  });
});
