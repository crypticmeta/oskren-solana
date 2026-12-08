import {
  ASSETS,
  type Asset,
  allocateEntryPlan,
  allocatePlan,
  type AppState,
  type Basket,
  type ExitItem,
  type Plan,
  type PlanAllocation,
  type Portfolio,
} from "../core";
import { flowGraphSchema, type FlowGraph, type FlowNode } from "../core/flow";
import { AppError } from "./errors";

export type FlowAction = Extract<FlowNode, { type: "buy" | "sell" }>;

/** Revalidate persisted graphs at every execution boundary, not only draft creation. */
export function checkedFlow(flow: FlowGraph): FlowGraph {
  const parsed = flowGraphSchema.safeParse(flow);
  if (!parsed.success)
    throw new AppError(
      409,
      "This flow is incomplete or invalid. Create a valid draft before activating it.",
    );
  return parsed.data;
}
export function flowActions(flow: FlowGraph): FlowAction[] {
  return flow.nodes.filter(
    (node): node is FlowAction => node.type === "buy" || node.type === "sell",
  );
}

/** Freeze each action against the same activation snapshot; reserve the aggregate later. */
export function allocateFlow(
  flow: FlowGraph,
  portfolio: Portfolio,
  catalog: readonly Asset[] = ASSETS,
): PlanAllocation[] {
  return flowActions(checkedFlow(flow)).flatMap((node) => {
    const basket: Basket = {
      id: node.id,
      name: node.id,
      version: 1,
      assetIds: node.assetIds,
      createdAt: portfolio.snapshotAt,
    };
    const direction = node.type === "buy" ? "entry" : "exit";
    const allocations =
      node.type === "buy"
        ? allocateEntryPlan(basket, portfolio, node.budgetUsdc, catalog)
        : allocatePlan(basket, portfolio, node.sellBps, catalog);
    if (!allocations.some((allocation) => BigInt(allocation.saleAtomic) > 0n))
      throw new Error(`Action ${node.id} has no available trade amount.`);
    return allocations.map((allocation) => ({
      ...allocation,
      direction,
      actionNodeId: node.id,
    }));
  });
}

export function matchesAllocation(
  item: ExitItem,
  allocation: PlanAllocation,
  plan: Plan,
): boolean {
  return (
    item.actionNodeId === allocation.actionNodeId &&
    item.assetId === allocation.assetId &&
    item.quantityAtomic === allocation.saleAtomic &&
    (item.inputAssetId || item.assetId) ===
      (allocation.inputAssetId || allocation.assetId) &&
    (item.direction || plan.direction || "exit") ===
      (allocation.direction || plan.direction || "exit")
  );
}

/** Completed items have already released their reservation; untriggered actions have not. */
export function remainingFlowAllocations(
  state: AppState,
  plan: Plan,
): PlanAllocation[] {
  const runs = state.runs.filter((run) => run.planId === plan.id);
  return plan.allocations.filter(
    (allocation) =>
      !runs.some((run) =>
        run.items.some(
          (item) =>
            matchesAllocation(item, allocation, plan) &&
            ["simulated", "confirmed"].includes(item.status),
        ),
      ),
  );
}

/** Action runs, not the legacy latest-run pointer, define a graph's one-shot history. */
export function triggeredFlowActions(state: AppState, plan: Plan): Set<string> {
  const ids = new Set(Object.keys(plan.actionRunIds || {}));
  for (const run of state.runs) {
    if (run.planId !== plan.id) continue;
    for (const item of run.items)
      if (item.actionNodeId) ids.add(item.actionNodeId);
  }
  return ids;
}

/** A flow keeps monitoring untouched branches while earlier runs settle or fail. */
export function updateFlowPlanStatus(
  state: AppState,
  plan: Plan,
  monitoringPaused = plan.status === "paused",
): void {
  if (!plan.flow || plan.status === "cancelled") return;
  const triggered = triggeredFlowActions(state, plan);
  if (flowActions(plan.flow).some((action) => !triggered.has(action.id))) {
    plan.status = monitoringPaused ? "paused" : "active";
    return;
  }
  const runs = state.runs.filter((run) => run.planId === plan.id);
  const items = runs.flatMap((run) => run.items);
  if (
    items.some((item) =>
      [
        "queued",
        "simulating",
        "awaiting_approval",
        "submitted",
        "outcome_unknown",
      ].includes(item.status),
    )
  ) {
    plan.status = "triggered";
  } else if (items.some((item) => item.status === "failed")) {
    plan.status = items.some((item) =>
      ["simulated", "confirmed"].includes(item.status),
    )
      ? "partial"
      : "failed";
  } else if (
    items.length &&
    items.every((item) => ["simulated", "confirmed"].includes(item.status))
  ) {
    plan.status = "completed";
  }
}
