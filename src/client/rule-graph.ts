export const RULE_NODE_KINDS = [
  "signal",
  "condition",
  "action",
  "buy",
  "sell",
] as const;
export type RuleNodeKind = (typeof RULE_NODE_KINDS)[number];

/** One signal and condition feed either a legacy action or independent Buy/Sell legs. */
export interface RuleGraphNode {
  id: string;
  type?: string;
  position?: { x: number; y: number };
}
export interface RuleGraphEdge {
  id?: string;
  source: string;
  target: string;
}
export type GraphValidation = { valid: boolean; reason?: string };

export const DEFAULT_NODE_POSITIONS: Record<
  RuleNodeKind,
  { x: number; y: number }
> = {
  signal: { x: 0, y: 120 },
  condition: { x: 300, y: 120 },
  action: { x: 600, y: 120 },
  buy: { x: 600, y: 0 },
  sell: { x: 600, y: 240 },
};

export function ruleNodeKinds(combined = false): readonly RuleNodeKind[] {
  return combined
    ? ["signal", "condition", "buy", "sell"]
    : ["signal", "condition", "action"];
}

function validateStructure(
  nodes: readonly RuleGraphNode[],
  edges: readonly RuleGraphEdge[],
): GraphValidation {
  const byId = new Map<string, RuleGraphNode>();
  const kinds = new Set<string>();
  for (const node of nodes) {
    if (!node.id.trim())
      return { valid: false, reason: "Every block needs an identity." };
    if (byId.has(node.id))
      return { valid: false, reason: "Block identities must be unique." };
    if (!RULE_NODE_KINDS.some((kind) => kind === node.type))
      return {
        valid: false,
        reason: "Use only signal, condition, Buy and Sell action blocks.",
      };
    if (kinds.has(node.type!))
      return { valid: false, reason: `Use one ${node.type} block per rule.` };
    kinds.add(node.type!);
    byId.set(node.id, node);
  }
  if (kinds.has("action") && (kinds.has("buy") || kinds.has("sell")))
    return {
      valid: false,
      reason: "Use either one action or the separate Buy and Sell branches.",
    };
  const pairs = new Set<string>();
  const edgeIds = new Set<string>();
  const incoming = new Set<string>();
  const outgoing = new Map<string, number>();
  for (const edge of edges) {
    const source = byId.get(edge.source),
      target = byId.get(edge.target);
    if (!source || !target)
      return { valid: false, reason: "Connect existing blocks only." };
    if (edge.source === edge.target)
      return { valid: false, reason: "A block cannot connect to itself." };
    if (edge.id !== undefined && edgeIds.has(edge.id))
      return { valid: false, reason: "Connection identities must be unique." };
    if (edge.id !== undefined) edgeIds.add(edge.id);
    const pair = JSON.stringify([edge.source, edge.target]);
    if (pairs.has(pair))
      return { valid: false, reason: "These blocks are already connected." };
    pairs.add(pair);
    const ordered =
      (source.type === "signal" && target.type === "condition") ||
      (source.type === "condition" &&
        ["action", "buy", "sell"].includes(target.type!));
    if (!ordered)
      return {
        valid: false,
        reason:
          "Connect Signal → Condition, then Condition → each action. Actions cannot feed other actions.",
      };
    const count = outgoing.get(edge.source) || 0;
    const limit = source.type === "condition" && !kinds.has("action") ? 2 : 1;
    if (incoming.has(edge.target) || count >= limit)
      return {
        valid: false,
        reason:
          "Each action accepts one condition. Only the condition can branch to Buy and Sell.",
      };
    incoming.add(edge.target);
    outgoing.set(edge.source, count + 1);
  }
  return { valid: true };
}

export function validateGraph(
  nodes: readonly RuleGraphNode[],
  edges: readonly RuleGraphEdge[],
  combined?: boolean,
): GraphValidation {
  const structure = validateStructure(nodes, edges);
  if (!structure.valid) return structure;
  const both =
    combined ??
    nodes.some((node) => node.type === "buy" || node.type === "sell");
  const kinds = ruleNodeKinds(both);
  if (
    nodes.length !== kinds.length ||
    !kinds.every((kind) => nodes.some((node) => node.type === kind))
  )
    return {
      valid: false,
      reason: both
        ? "Add one Signal, one Condition, one Buy and one Sell block."
        : "Add one signal, one condition, and one action block.",
    };
  if (edges.length !== (both ? 3 : 2))
    return {
      valid: false,
      reason: both
        ? "Connect Signal → Condition, then branch the same condition to both Buy and Sell."
        : "Connect all three blocks: signal → condition → action.",
    };
  return { valid: true };
}

export function canConnect(
  sourceId: string | null | undefined,
  targetId: string | null | undefined,
  nodes: readonly RuleGraphNode[],
  edges: readonly RuleGraphEdge[],
): boolean {
  if (!sourceId || !targetId) return false;
  return validateStructure(nodes, [
    ...edges,
    { source: sourceId, target: targetId },
  ]).valid;
}

export function createDefaultGraph(combined = false): {
  nodes: (RuleGraphNode & {
    type: RuleNodeKind;
    position: { x: number; y: number };
  })[];
  edges: RuleGraphEdge[];
} {
  return {
    nodes: ruleNodeKinds(combined).map((type) => ({
      id: type,
      type,
      position: { ...DEFAULT_NODE_POSITIONS[type] },
    })),
    edges: [
      { id: "signal-condition", source: "signal", target: "condition" },
      ...(combined
        ? [
            { id: "condition-buy", source: "condition", target: "buy" },
            { id: "condition-sell", source: "condition", target: "sell" },
          ]
        : [{ id: "condition-action", source: "condition", target: "action" }]),
    ],
  };
}
