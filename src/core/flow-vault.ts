import { flowGraphSchema, type FlowGraph } from "./flow";
import {
  automationDefinitionSchema,
  type AutomationDefinition,
} from "./automation";
import type { Asset, PlanAllocation } from "./types";

export interface FlowVaultMember {
  actionNodeId: string;
  assetId: string;
  definition: AutomationDefinition;
}

/** Consume the server's frozen allocations; never recalculate budgets from labels or prices. */
export function compileFlowVaultMembers(
  flow: FlowGraph,
  allocations: readonly PlanAllocation[],
  catalog: readonly Asset[],
  name: string,
): FlowVaultMember[] {
  const graph = flowGraphSchema.parse(flow);
  const actions = graph.nodes.filter(
    (node) => node.type === "buy" || node.type === "sell",
  );
  const seen = new Set<string>();
  const members: FlowVaultMember[] = [];
  for (const allocation of allocations) {
    const action = actions.find((node) => node.id === allocation.actionNodeId);
    const asset = catalog.find((asset) => asset.id === allocation.assetId);
    if (
      !action ||
      !asset?.canSell ||
      !asset.mint ||
      (asset.tokenProgram !== undefined &&
        asset.tokenProgram !== "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") ||
      !action.assetIds.includes(asset.id)
    )
      throw new Error(
        "The frozen allocation does not match a supported graph action.",
      );
    const key = `${action.id}:${asset.id}`;
    if (seen.has(key))
      throw new Error("A graph action has duplicate frozen allocations.");
    seen.add(key);
    if (
      !/^\d+$/.test(allocation.saleAtomic) ||
      !/^\d+$/.test(allocation.allocatedAtomic) ||
      BigInt(allocation.saleAtomic) > BigInt(allocation.allocatedAtomic) ||
      BigInt(allocation.saleAtomic) > 18446744073709551615n
    )
      throw new Error("The frozen allocation amount is invalid.");
    const buying = action.type === "buy";
    if (
      allocation.direction !== (buying ? "entry" : "exit") ||
      (allocation.inputAssetId || allocation.assetId) !==
        (buying ? "usd-coin" : asset.id)
    )
      throw new Error(
        "The frozen allocation uses the wrong direction or funding asset.",
      );
    if (BigInt(allocation.saleAtomic) === 0n) continue;
    members.push({
      actionNodeId: action.id,
      assetId: asset.id,
      definition: automationDefinitionSchema.parse({
        version: 1,
        name: `${name.trim() || "Visual rule"} · ${buying ? "Buy" : "Sell"} ${asset.symbol}`.slice(
          0,
          80,
        ),
        action: {
          type: buying ? "buy" : "sell",
          assetId: asset.id,
          amountAtomic: allocation.saleAtomic,
        },
        start: {
          condition: {
            type: "flow_action",
            flow: graph,
            actionNodeId: action.id,
          },
          mode: "level",
        },
      }),
    });
  }
  for (const action of actions) {
    if (
      action.assetIds.some((assetId) => !seen.has(`${action.id}:${assetId}`)) ||
      !members.some((member) => member.actionNodeId === action.id)
    )
      throw new Error(
        "Every graph action needs its complete frozen allocation and a positive trade amount.",
      );
    if (action.type === "buy") {
      const [whole, fraction = ""] = action.budgetUsdc.trim().split(".");
      const budgetAtomic =
        BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
      const fundedAtomic = allocations
        .filter((member) => member.actionNodeId === action.id)
        .reduce(
          (sum, member) => sum + BigInt(member.saleAtomic),
          0n,
        );
      if (fundedAtomic !== budgetAtomic)
        throw new Error(
          "The frozen Buy allocation does not match its graph budget.",
        );
    }
  }
  return members;
}
