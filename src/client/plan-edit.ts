import type { Basket, ExitRun, Plan } from "../core/types";
import { flowGraphSchema, type FlowGraph } from "../core/flow";
import { templateToFlowGraph } from "./flow-templates";

export type PlanEditKind = "edit" | "copy";
export function planExecutionMode(plan: Plan): "paper" | "wallet" {
  return plan.executionMode ?? "paper";
}
export function planRevision(plan: Plan): number {
  return plan.revision ?? 0;
}
export function planHasStarted(
  plan: Plan,
  runs: readonly Pick<ExitRun, "planId">[],
): boolean {
  return (
    !!plan.runId ||
    !!Object.keys(plan.actionRunIds ?? {}).length ||
    runs.some((run) => run.planId === plan.id)
  );
}
export function canEditPlan(
  plan: Plan,
  runs: readonly Pick<ExitRun, "planId">[],
): boolean {
  return (
    plan.executionModel !== "vault" &&
    !plan.vaultGroupId &&
    ["draft", "active", "paused"].includes(plan.status) &&
    !planHasStarted(plan, runs)
  );
}
export function planEditHref(kind: PlanEditKind, id: string): string {
  return `/rules?${kind}=${encodeURIComponent(id)}`;
}
export function parsePlanEditIntent(
  params: Pick<URLSearchParams, "getAll" | "has">,
): { kind: PlanEditKind; id: string } | null | "invalid" {
  if (!params.has("edit") && !params.has("copy")) return null;
  const edit = params.getAll("edit"),
    copy = params.getAll("copy");
  if (edit.length + copy.length !== 1) return "invalid";
  const id = edit[0] ?? copy[0];
  if (!id || !id.trim() || id.length > 120) return "invalid";
  return { kind: edit.length ? "edit" : "copy", id };
}
export function planEditStorageKey(
  owner: string,
  kind: PlanEditKind,
  id: string,
  revision: number,
): string {
  return `oskren:plan-editor:v1:${encodeURIComponent(owner)}:${kind}:${encodeURIComponent(id)}:${revision}`;
}
export function planEditIndexKey(
  owner: string,
  kind: PlanEditKind,
  id: string,
): string {
  return `oskren:plan-editor-current:v1:${encodeURIComponent(owner)}:${kind}:${encodeURIComponent(id)}`;
}
/** Saved graphs are full configuration, not share links with a smaller size limit. */
export function planToEditableFlow(
  plan: Plan,
  baskets: readonly Basket[],
): FlowGraph {
  if (plan.flow) return flowGraphSchema.parse(plan.flow);
  const basket = baskets.find(
    (item) => item.id === plan.basketId && item.version === plan.basketVersion,
  );
  const both = plan.direction === "both";
  const entryBasket = both
    ? baskets.find(
        (item) =>
          item.id === plan.entryBasketId &&
          item.version === plan.entryBasketVersion,
      )
    : undefined;
  if (!basket || (both && !entryBasket))
    throw new Error(
      "The original token basket is unavailable. This plan cannot be opened without changing its targets.",
    );
  return templateToFlowGraph({
    version: both ? 4 : 3,
    signalId: plan.signalId,
    operator: plan.operator,
    threshold: plan.threshold,
    sellBps: plan.sellBps,
    direction: plan.direction ?? "exit",
    ...(plan.budgetUsdc ? { budgetUsdc: plan.budgetUsdc } : {}),
    basket: { name: basket.name, assetIds: [...basket.assetIds] },
    ...(entryBasket
      ? {
          entryBasket: {
            name: entryBasket.name,
            assetIds: [...entryBasket.assetIds],
          },
        }
      : {}),
  });
}
