import { describe, expect, it } from "vitest";
import type { Basket, Plan } from "../src/core/types";
import {
  canEditPlan,
  parsePlanEditIntent,
  planEditHref,
  planEditIndexKey,
  planEditStorageKey,
  planHasStarted,
  planRevision,
  planExecutionMode,
  planToEditableFlow,
} from "../src/client/plan-edit";
import { templateToFlowGraph } from "../src/client/flow-templates";

const basket: Basket = {
  id: "basket",
  version: 1,
  name: "Tokens",
  assetIds: ["bonk"],
  createdAt: "2026-12-09",
};
function plan(changes: Partial<Plan> = {}): Plan {
  return {
    id: "plan",
    name: "Plan",
    signalId: "solana",
    operator: "lte",
    threshold: "50.0001",
    basketId: basket.id,
    basketVersion: 1,
    sellBps: 5000,
    status: "draft",
    executionMode: "wallet",
    createdAt: "2026-12-09",
    updatedAt: "2026-12-09",
    allocations: [],
    ...changes,
  };
}
describe("saved plan editing", () => {
  it("classifies any execution history as copy-only, including active completed branches", () => {
    expect(canEditPlan(plan({ status: "active" }), [])).toBe(true);
    expect(canEditPlan(plan({ status: "paused" }), [])).toBe(true);
    expect(canEditPlan(plan({ status: "completed" }), [])).toBe(false);
    expect(
      planHasStarted(plan({ status: "active" }), [{ planId: "plan" }]),
    ).toBe(true);
    expect(canEditPlan(plan({ actionRunIds: { buy: "" } }), [])).toBe(false);
    expect(canEditPlan(plan({ runId: "run" }), [])).toBe(false);
    expect(canEditPlan(plan(), [{ planId: "other" }])).toBe(true);
  });
  it("keeps reviewed vault parents immutable before and after funding", () => {
    expect(
      canEditPlan(plan({ executionModel: "vault", status: "draft" }), []),
    ).toBe(false);
    expect(
      canEditPlan(plan({ vaultGroupId: "group", status: "paused" }), []),
    ).toBe(false);
  });
  it("converts legacy values exactly and checks frozen basket versions", () => {
    const flow = planToEditableFlow(
      plan({
        direction: "both",
        entryBasketId: "entry",
        entryBasketVersion: 2,
        budgetUsdc: "12.123456",
      }),
      [
        basket,
        { ...basket, id: "entry", version: 2, assetIds: ["dogwifcoin"] },
      ],
    );
    expect(flow.nodes.find((node) => node.type === "condition")).toMatchObject({
      threshold: "50.0001",
    });
    expect(flow.nodes.find((node) => node.type === "buy")).toMatchObject({
      assetIds: ["dogwifcoin"],
      budgetUsdc: "12.123456",
    });
    expect(flow.nodes.find((node) => node.type === "sell")).toMatchObject({
      assetIds: ["bonk"],
      sellBps: 5000,
    });
    expect(() =>
      planToEditableFlow(plan({ basketVersion: 2 }), [basket]),
    ).toThrow("original token basket");
    expect(() =>
      planToEditableFlow(
        plan({
          direction: "both",
          entryBasketId: "entry",
          entryBasketVersion: 1,
        }),
        [basket],
      ),
    ).toThrow("original token basket");
  });
  it("clones the complete saved graph without share encoding or target substitution", () => {
    const flow = templateToFlowGraph({
      version: 3,
      signalId: "solana",
      operator: "gte",
      threshold: "100.123456",
      sellBps: 2500,
      direction: "entry",
      budgetUsdc: "7.000001",
      basket: { name: "Buy", assetIds: ["bonk"] },
    });
    for (let i = 0; i < 30; i++) {
      flow.nodes.push({
        id: `condition-${i}`,
        type: "condition",
        operator: "gte",
        threshold: "1.123456789",
        position: { x: i * 100, y: i * 100 },
      });
      flow.nodes.push({
        id: `buy-${i}`,
        type: "buy",
        assetIds: ["bonk"],
        budgetUsdc: "1.123456",
        position: { x: i * 100 + 50, y: i * 100 },
      });
      flow.edges.push(
        {
          id: `signal-condition-${i}`,
          source: "signal",
          target: `condition-${i}`,
        },
        {
          id: `condition-buy-${i}`,
          source: `condition-${i}`,
          target: `buy-${i}`,
        },
      );
    }
    const result = planToEditableFlow(plan({ flow }), []);
    expect(result).toEqual(flow);
    expect(result).not.toBe(flow);
    result.nodes[0].position = { x: 999, y: 999 };
    expect(flow.nodes[0].position).toEqual({ x: 0, y: 120 });
  });
  it("rejects ambiguous edit URLs and safely encodes opaque IDs", () => {
    expect(parsePlanEditIntent(new URLSearchParams())).toBeNull();
    expect(parsePlanEditIntent(new URLSearchParams("edit=p&copy=p"))).toBe(
      "invalid",
    );
    expect(parsePlanEditIntent(new URLSearchParams("edit=p&edit=q"))).toBe(
      "invalid",
    );
    expect(parsePlanEditIntent(new URLSearchParams("edit="))).toBe("invalid");
    expect(parsePlanEditIntent(new URLSearchParams("copy=p"))).toEqual({
      kind: "copy",
      id: "p",
    });
    expect(planEditHref("edit", "a&copy=b")).toBe("/rules?edit=a%26copy%3Db");
  });
  it("isolates recovery by owner, intent, plan and configuration revision", () => {
    const key = planEditStorageKey("owner", "edit", "p", 0);
    expect(planExecutionMode(plan())).toBe("wallet");
    expect(planExecutionMode(plan({ executionMode: undefined }))).toBe("paper");
    expect(planExecutionMode(plan({ executionMode: "paper" }))).toBe("paper");
    expect(planRevision(plan())).toBe(0);
    expect(planRevision(plan({ revision: 3 }))).toBe(3);
    expect(
      new Set([
        key,
        planEditStorageKey("other", "edit", "p", 0),
        planEditStorageKey("owner", "copy", "p", 0),
        planEditStorageKey("owner", "edit", "q", 0),
        planEditStorageKey("owner", "edit", "p", 1),
      ]).size,
    ).toBe(5);
    expect(planEditIndexKey("owner:a", "edit", "p")).not.toBe(
      planEditIndexKey("owner", "edit", "a:p"),
    );
  });
});
