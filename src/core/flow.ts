import { z } from "zod";
import { ASSETS, isAssetId, getAsset } from "./registry";
import { positiveDecimalSchema, entryBudgetSchema } from "./validation";
import { exactPrice, usdcAmount } from "./money";
import { evaluateCondition, MAX_OBSERVATION_AGE_SECONDS } from "./engine";
import type { Asset, EvaluationResult, Prices } from "./types";

const idSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
  .refine(
    (value) => !["__proto__", "prototype", "constructor"].includes(value),
    "Reserved graph ID",
  );
const positionSchema = z
  .object({
    x: z.number().finite().min(-100000).max(100000),
    y: z.number().finite().min(-100000).max(100000),
  })
  .strict();
const common = { id: idSchema, position: positionSchema.optional() };
const targets = z.array(z.string()).max(5);
const shapeSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...common,
      type: z.literal("signal"),
      assetId: z.string().max(120),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal("condition"),
      operator: z.enum(["lte", "gte"]),
      threshold: z.string().max(80),
    })
    .strict(),
  z.object({ ...common, type: z.literal("and") }).strict(),
  z.object({ ...common, type: z.literal("or") }).strict(),
  z.object({ ...common, type: z.literal("not") }).strict(),
  z
    .object({
      ...common,
      type: z.literal("buy"),
      assetIds: targets,
      budgetUsdc: z.string().max(80),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal("sell"),
      assetIds: targets,
      sellBps: z.union([z.literal(2500), z.literal(5000), z.literal(10000)]),
    })
    .strict(),
]);
const edgeSchema = z
  .object({ id: idSchema, source: idSchema, target: idSchema })
  .strict();
export type FlowNode = z.infer<typeof shapeSchema>;
export type FlowEdge = z.infer<typeof edgeSchema>;
export interface FlowGraph {
  version: 1;
  nodes: FlowNode[];
  edges: FlowEdge[];
}
export interface GraphValidation {
  valid: boolean;
  errors: string[];
  reason?: string;
}
const isBoolean = (node: FlowNode) =>
  ["condition", "and", "or", "not"].includes(node.type);
const isAction = (node: FlowNode) =>
  node.type === "buy" || node.type === "sell";

/** Incomplete editing may leave values and branches unfinished, never structurally unsafe. */
export function validateFlowStructure(
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
  complete = true,
): GraphValidation {
  const errors: string[] = [];
  const shapes = z.array(shapeSchema).max(100).safeParse(nodes);
  const links = z.array(edgeSchema).max(200).safeParse(edges);
  if (!shapes.success || !links.success)
    return {
      valid: false,
      errors: [
        "Graph node or edge fields are invalid, or the graph exceeds its size limit.",
      ],
      reason:
        "Graph node or edge fields are invalid, or the graph exceeds its size limit.",
    };
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (byId.size !== nodes.length) errors.push("Each block needs a unique ID.");
  const incoming = new Map(nodes.map((node) => [node.id, [] as string[]]));
  const outgoing = new Map(nodes.map((node) => [node.id, [] as string[]]));
  const edgeIds = new Set<string>();
  const pairs = new Set<string>();
  for (const edge of edges) {
    const pair = edge.source + ":" + edge.target;
    if (edgeIds.has(edge.id) || pairs.has(pair))
      errors.push("Connections must have unique IDs and endpoints.");
    edgeIds.add(edge.id);
    pairs.add(pair);
    const source = byId.get(edge.source),
      target = byId.get(edge.target);
    if (!source || !target) {
      errors.push("A connection refers to a missing block.");
      continue;
    }
    if (source.id === target.id)
      errors.push("A block cannot connect to itself.");
    if (
      !(target.type === "condition"
        ? source.type === "signal"
        : (isBoolean(target) || isAction(target)) && isBoolean(source))
    )
      errors.push(`Invalid connection from ${source.type} to ${target.type}.`);
    incoming.get(target.id)!.push(source.id);
    outgoing.get(source.id)!.push(target.id);
  }
  for (const node of nodes) {
    const count = incoming.get(node.id)!.length;
    const one = ["condition", "not", "buy", "sell"].includes(node.type);
    if (one && (count > 1 || (complete && count !== 1)))
      errors.push(`${node.id} needs exactly one input.`);
    if (complete && ["and", "or"].includes(node.type) && count < 2)
      errors.push(`${node.id} needs at least two boolean inputs.`);
    if (complete) {
      if (node.type === "signal" && !isAssetId(node.assetId))
        errors.push(`${node.id} needs a supported signal.`);
      if (
        node.type === "condition" &&
        !positiveDecimalSchema.safeParse(node.threshold).success
      )
        errors.push(`${node.id} needs a positive price threshold.`);
      if (
        isAction(node) &&
        "assetIds" in node &&
        (!node.assetIds.length ||
          new Set(node.assetIds).size !== node.assetIds.length ||
          node.assetIds.some(
            (id) =>
              !isAssetId(id) ||
              (!id.startsWith("solana:") && getAsset(id)?.canSell !== true),
          ))
      )
        errors.push(`${node.id} needs unique supported trade targets.`);
      if (
        node.type === "buy" &&
        !entryBudgetSchema.safeParse(node.budgetUsdc).success
      )
        errors.push(`${node.id} needs a valid USDC budget.`);
    }
  }
  const remaining = new Map(
    [...incoming].map(([id, parents]) => [id, parents.length]),
  );
  const ready = [...remaining]
    .filter(([, count]) => count === 0)
    .map(([id]) => id);
  let visited = 0;
  while (ready.length) {
    const id = ready.pop()!;
    visited++;
    for (const next of outgoing.get(id) || []) {
      remaining.set(next, remaining.get(next)! - 1);
      if (remaining.get(next) === 0) ready.push(next);
    }
  }
  if (visited !== byId.size)
    errors.push("Rules cannot contain connection cycles.");
  if (complete) {
    const actions = nodes.filter(isAction);
    if (!actions.length) errors.push("Add at least one Buy or Sell action.");
    const reachesAction = new Set<string>();
    const queue = actions.map((node) => node.id);
    while (queue.length) {
      const id = queue.pop()!;
      if (reachesAction.has(id)) continue;
      reachesAction.add(id);
      queue.push(...incoming.get(id)!);
    }
    if (nodes.some((node) => !reachesAction.has(node.id)))
      errors.push("Every block must contribute to an action.");
  }
  return {
    valid: errors.length === 0,
    errors: [...new Set(errors)],
    reason: errors[0],
  };
}

const graphShapeSchema = z
  .object({
    version: z.literal(1),
    nodes: z.array(shapeSchema).max(100),
    edges: z.array(edgeSchema).max(200),
  })
  .strict();

export const flowDraftSchema = graphShapeSchema.superRefine(
  (graph, context) => {
    for (const message of validateFlowStructure(graph.nodes, graph.edges, false)
      .errors)
      context.addIssue({ code: "custom", message });
  },
);
export const flowGraphSchema = graphShapeSchema.superRefine(
  (graph, context) => {
    for (const message of validateFlowStructure(graph.nodes, graph.edges, true)
      .errors)
      context.addIssue({ code: "custom", message });
  },
);

export function canConnectFlow(
  source: string,
  target: string,
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
): boolean {
  let id = "connection-candidate";
  while (edges.some((edge) => edge.id === id)) id += "x";
  return validateFlowStructure(nodes, [...edges, { id, source, target }], false)
    .valid;
}

/** Boolean blocks use Kleene logic; no action can fire with an untrusted ancestor price. */
export function evaluateFlow(
  graph: FlowGraph,
  prices: Prices,
  now = Date.now(),
  maxAge = MAX_OBSERVATION_AGE_SECONDS,
): {
  actions: Record<string, EvaluationResult>;
  nodes: Record<string, EvaluationResult>;
} {
  const parsed = flowGraphSchema.parse(graph);
  const byId = new Map(parsed.nodes.map((node) => [node.id, node]));
  const incoming = new Map(
    parsed.nodes.map((node) => [node.id, [] as string[]]),
  );
  for (const edge of parsed.edges) incoming.get(edge.target)!.push(edge.source);
  const results: Record<string, EvaluationResult> = Object.create(null);
  const trusted = new Map<string, boolean>();
  const evaluatedAt = new Date(Number.isFinite(now) ? now : 0).toISOString();
  const evaluate = (id: string): EvaluationResult => {
    if (results[id]) return results[id];
    const node = byId.get(id)!;
    const parents = incoming.get(id)!.map(evaluate);
    let result: EvaluationResult;
    if (node.type === "signal") {
      result = evaluateCondition(
        {
          signalId: node.assetId,
          operator: "gte",
          threshold: "1",
        },
        prices[node.assetId],
        now,
        maxAge,
      );
      // A signal reports observation availability; comparison belongs to its condition.
      if (result.outcome !== "unknown")
        result = {
          ...result,
          outcome: "true",
          reason: "Price observation is available",
        };
      trusted.set(id, result.outcome !== "unknown");
    } else if (node.type === "condition") {
      const signal = byId.get(incoming.get(id)![0])! as Extract<
        FlowNode,
        { type: "signal" }
      >;
      result = evaluateCondition(
        {
          signalId: signal.assetId,
          operator: node.operator,
          threshold: node.threshold,
        },
        prices[signal.assetId],
        now,
        maxAge,
      );
      trusted.set(id, result.outcome !== "unknown");
    } else {
      const validParents = incoming
        .get(id)!
        .every((parent) => trusted.get(parent));
      trusted.set(id, validParents);
      const outcomes = parents.map((parent) => parent.outcome);
      let outcome: EvaluationResult["outcome"];
      if (node.type === "and")
        outcome = outcomes.includes("false")
          ? "false"
          : outcomes.includes("unknown")
            ? "unknown"
            : "true";
      else if (node.type === "or")
        outcome = outcomes.includes("true")
          ? "true"
          : outcomes.includes("unknown")
            ? "unknown"
            : "false";
      else if (node.type === "not")
        outcome =
          outcomes[0] === "unknown"
            ? "unknown"
            : outcomes[0] === "true"
              ? "false"
              : "true";
      else outcome = validParents ? outcomes[0] : "unknown";
      result = {
        outcome,
        reason:
          isAction(node) && !validParents
            ? "An upstream price is unavailable or stale"
            : `${node.type.toUpperCase()} evaluates to ${outcome}`,
        evaluatedAt,
      };
    }
    results[id] = result;
    return result;
  };
  for (const node of parsed.nodes) evaluate(node.id);
  return {
    nodes: results,
    actions: Object.fromEntries(
      parsed.nodes.filter(isAction).map((node) => [node.id, results[node.id]]),
    ),
  };
}

/** A compact description is presentation only; the complete graph remains authoritative. */
export function flowRuleLabel(
  graph: FlowGraph,
  catalog: readonly Asset[] = ASSETS,
): string {
  const parsed = flowDraftSchema.safeParse(graph);
  if (!parsed.success) return "Incomplete rule";
  const byId = new Map(parsed.data.nodes.map((node) => [node.id, node]));
  const incoming = new Map(
    parsed.data.nodes.map((node) => [node.id, [] as string[]]),
  );
  for (const edge of parsed.data.edges)
    incoming.get(edge.target)!.push(edge.source);
  const memo = new Map<string, string>();
  const bounded = (value: string, limit: number) =>
    value.length <= limit ? value : value.slice(0, limit - 1) + "…";
  const expression = (id: string): string => {
    if (memo.has(id)) return memo.get(id)!;
    const node = byId.get(id)!;
    const parents = incoming.get(id)!;
    let text: string;
    if (node.type === "signal")
      text = getAsset(node.assetId, catalog)?.symbol || "Asset";
    else if (node.type === "condition")
      text = `${parents[0] ? expression(parents[0]) : "Asset"} ${node.operator === "lte" ? "≤" : "≥"} ${positiveDecimalSchema.safeParse(node.threshold).success ? exactPrice(node.threshold) : "your price"}`;
    else if (node.type === "not")
      text = `NOT (${parents[0] ? expression(parents[0]) : "condition"})`;
    else if (node.type === "and" || node.type === "or")
      text = `(${parents.length ? parents.map(expression).join(node.type === "and" ? " AND " : " OR ") : "Connect conditions"})`;
    else text = parents[0] ? expression(parents[0]) : "Connect condition";
    const result = bounded(text, 120);
    memo.set(id, result);
    return result;
  };
  const actions = parsed.data.nodes.filter(
    (node) => node.type === "buy" || node.type === "sell",
  );
  if (!actions.length) return "Add a Buy or Sell action";
  const parts: string[] = [];
  for (let index = 0; index < actions.length; index++) {
    const node = actions[index];
    if (node.type !== "buy" && node.type !== "sell") continue;
    const targets =
      node.assetIds
        .map((id) => getAsset(id, catalog)?.symbol || "token")
        .join(", ") || "tokens";
    const action =
      node.type === "buy"
        ? `Buy ${targets} with ${entryBudgetSchema.safeParse(node.budgetUsdc).success ? usdcAmount(node.budgetUsdc) + " USDC" : "your USDC budget"}`
        : `Sell ${node.sellBps / 100}% of ${targets} → USDC`;
    const part = `${expression(node.id)} → ${action}`;
    const candidate = [...parts, part].join("; ");
    const reserve =
      index < actions.length - 1
        ? `; +${actions.length - index - 1} more`.length
        : 0;
    if (candidate.length + reserve > 240) {
      if (!parts.length)
        return (
          bounded(part, 240 - reserve) +
          (reserve ? `; +${actions.length - 1} more` : "")
        );
      return parts.join("; ") + `; +${actions.length - index} more`;
    }
    parts.push(part);
  }
  return parts.join("; ");
}
