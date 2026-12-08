import type { FlowNode } from "../core/flow";

const labels = {
  signal: "Signal",
  condition: "Price condition",
  and: "AND",
  or: "OR",
  not: "NOT",
  buy: "Buy",
  sell: "Sell",
};

/** Validation identities locate blocks internally; editing guidance uses visible block names. */
export function flowValidationHint(
  reason: string | undefined,
  nodes: readonly FlowNode[],
): string | undefined {
  if (!reason) return reason;
  const node = nodes.find((item) => reason.startsWith(`${item.id} `));
  if (!node) return reason;
  const detail = reason.slice(node.id.length);
  const label = labels[node.type];
  if (detail === " needs exactly one input.")
    return node.type === "condition"
      ? "Connect a Signal to this Price condition."
      : `Connect one condition to this ${label} block.`;
  if (detail === " needs at least two boolean inputs.")
    return `Connect at least two conditions to this ${label} block.`;
  return label + detail;
}
