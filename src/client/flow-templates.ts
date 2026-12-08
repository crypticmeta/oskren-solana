import type { Asset } from "../core/types";
import { flowGraphSchema, type FlowGraph, type FlowNode } from "../core/flow";
import { ASSETS, getAsset } from "../core/registry";
import { encodeRuleTemplate, type RuleTemplate } from "./rule-templates";

/** Legacy templates describe a single condition; version five carries its complete graph. */
export function templateToFlowGraph(template: RuleTemplate): FlowGraph {
  if (template.version === 5) return flowGraphSchema.parse(template.flow);
  const buy = template.direction === "entry" || template.direction === "both";
  const sell = template.direction !== "entry";
  const nodes: FlowNode[] = [
    {
      id: "signal",
      type: "signal",
      assetId: template.signalId,
      position: { x: 0, y: 120 },
    },
    {
      id: "condition",
      type: "condition",
      operator: template.operator,
      threshold: template.threshold,
      position: { x: 300, y: 120 },
    },
  ];
  const edges = [
    { id: "signal-condition", source: "signal", target: "condition" },
  ];
  if (buy) {
    nodes.push({
      id: "buy",
      type: "buy",
      assetIds: [
        ...(template.direction === "both"
          ? template.entryBasket!.assetIds
          : template.basket.assetIds),
      ],
      budgetUsdc: template.budgetUsdc || "",
      position: { x: 600, y: sell ? 0 : 120 },
    });
    edges.push({ id: "condition-buy", source: "condition", target: "buy" });
  }
  if (sell) {
    nodes.push({
      id: "sell",
      type: "sell",
      assetIds: [...template.basket.assetIds],
      sellBps: template.sellBps,
      position: { x: 600, y: buy ? 240 : 120 },
    });
    edges.push({ id: "condition-sell", source: "condition", target: "sell" });
  }
  return flowGraphSchema.parse({ version: 1, nodes, edges });
}

function shadowTemplate(
  flow: FlowGraph,
  catalog: readonly Asset[] = ASSETS,
): RuleTemplate {
  const condition = flow.nodes.find(
    (node) => node.type === "condition",
  )! as Extract<FlowNode, { type: "condition" }>;
  const input = flow.edges.find((edge) => edge.target === condition.id)!;
  const signal = flow.nodes.find(
    (node) => node.id === input.source,
  )! as Extract<FlowNode, { type: "signal" }>;
  const buys = flow.nodes.filter(
    (node): node is Extract<FlowNode, { type: "buy" }> => node.type === "buy",
  );
  const sells = flow.nodes.filter(
    (node): node is Extract<FlowNode, { type: "sell" }> => node.type === "sell",
  );
  const basket = (ids: string[]) => ({
    name: ids.map((id) => getAsset(id, catalog)?.symbol || "token").join(" + "),
    assetIds: [...ids],
  });
  return {
    version: 5,
    signalId: signal.assetId,
    operator: condition.operator,
    threshold: condition.threshold,
    sellBps: sells[0]?.sellBps || 5000,
    direction:
      buys.length && sells.length ? "both" : buys.length ? "entry" : "exit",
    basket: basket((sells[0] || buys[0]).assetIds),
    ...(buys.length ? { budgetUsdc: buys[0].budgetUsdc } : {}),
    ...(buys.length && sells.length
      ? { entryBasket: basket(buys[0].assetIds) }
      : {}),
    flow,
  };
}

/** Sharing never silently drops blocks to satisfy the URL budget. */
export function flowShareError(
  flow: FlowGraph,
  catalog: readonly Asset[] = ASSETS,
): string | null {
  if (!flowGraphSchema.safeParse(flow).success)
    return "Complete the flow before sharing.";
  try {
    encodeRuleTemplate(shadowTemplate(flow, catalog));
    return null;
  } catch {
    return "This flow is too large to share as a link.";
  }
}

export function flowToRuleTemplate(
  flow: FlowGraph,
  catalog: readonly Asset[] = ASSETS,
): RuleTemplate | null {
  const parsed = flowGraphSchema.safeParse(flow);
  if (!parsed.success) return null;
  const template = shadowTemplate(parsed.data, catalog);
  try {
    encodeRuleTemplate(template);
    return template;
  } catch {
    return null;
  }
}
