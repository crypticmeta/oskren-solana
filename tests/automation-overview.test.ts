import { describe, expect, it } from "vitest";
import { summarizeAutomations } from "../src/components/automation-overview";
import { createAutomationRuntime } from "../src/core/automation";
import type { Plan } from "../src/core/types";
function plan(
  id: string,
  status: Plan["status"],
  executionMode?: Plan["executionMode"],
): Plan {
  return {
    id,
    name: id,
    status,
    executionMode,
    signalId: "solana",
    operator: "gte",
    threshold: "50",
    basketId: "b",
    basketVersion: 1,
    sellBps: 10000,
    createdAt: "2026-12-15",
    updatedAt: "2026-12-15",
    allocations: [],
  };
}
function strategy(id: string, sourcePlanId?: string) {
  return {
    sourcePlanId,
    runtime: {
      ...createAutomationRuntime(id),
      status: "armed" as const,
      blockedReason: sourcePlanId ? "Awaiting market data" : null,
    },
  };
}
describe("automation overview parent grouping", () => {
  it("counts multi-allocation parents once alongside standalone plans, scoped by mode", () => {
    const result = summarizeAutomations(
      [strategy("a", "parent"), strategy("b", "parent"), strategy("single")],
      [
        plan("parent", "active", "wallet"),
        plan("draft", "draft", "wallet"),
        plan("demo", "active"),
      ],
      "wallet",
    );
    expect(result).toMatchObject({ active: 2, drafts: 1, blocked: 1 });
  });
  it("keeps temporarily orphaned children visible as one parent during refresh", () => {
    const result = summarizeAutomations(
      [strategy("a", "parent"), strategy("b", "parent")],
      [],
      "wallet",
    );
    expect(result).toMatchObject({ active: 1, blocked: 1 });
  });
  it("treats legacy plans without a mode as Demo", () => {
    const plans = [plan("legacy", "draft")];
    expect(summarizeAutomations([], plans, "paper").drafts).toBe(1);
    expect(summarizeAutomations([], plans, "wallet").drafts).toBe(0);
  });
});
