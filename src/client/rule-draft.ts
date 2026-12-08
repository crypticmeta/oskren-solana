import { z } from "zod";
import { flowDraftSchema, type FlowGraph, type FlowNode } from "../core/flow";
import type { Basket } from "../core/types";
import { ASSET_IDS } from "../core/registry";
import { canConnect, RULE_NODE_KINDS, type RuleNodeKind } from "./rule-graph";

export interface RuleDraftValues {
  signalId: string;
  operator: "lte" | "gte";
  threshold: string;
  basketId: string;
  sellBps: 2500 | 5000 | 10000;
  direction?: "entry" | "exit" | "both";
  entryBasketId?: string;
  budgetUsdc?: string;
}

export interface RuleEditorSnapshot {
  version: 1;
  values: RuleDraftValues;
  graph: {
    nodes: {
      id: string;
      type: RuleNodeKind;
      position: { x: number; y: number };
    }[];
    edges: { id: string; source: string; target: string }[];
  };
}

const MAX_DRAFT_BYTES = 16_384;
const identity = z
  .string()
  .min(1)
  .max(120)
  .refine((value) => value.trim().length > 0);
const coordinate = z.number().finite().min(-10_000).max(10_000);
const snapshotSchema = z
  .object({
    version: z.literal(1),
    values: z
      .object({
        name: z.string().max(80).optional(),
        signalId: z.enum(ASSET_IDS),
        operator: z.enum(["lte", "gte"]),
        // An unfinished edit is recoverable text, not a validated executable threshold.
        threshold: z.string().max(80),
        basketId: z.string().max(120),
        sellBps: z.union([z.literal(2500), z.literal(5000), z.literal(10000)]),
        direction: z.enum(["entry", "exit", "both"]).optional(),
        entryBasketId: z.string().max(120).optional(),
        budgetUsdc: z.string().max(80).optional(),
      })
      .strict()
      .transform(({ name: _legacyName, ...values }) => values),
    graph: z
      .object({
        nodes: z
          .array(
            z
              .object({
                id: identity,
                type: z.enum(RULE_NODE_KINDS),
                position: z.object({ x: coordinate, y: coordinate }).strict(),
              })
              .strict(),
          )
          .max(4),
        edges: z
          .array(
            z
              .object({
                id: identity,
                source: identity,
                target: identity,
              })
              .strict(),
          )
          .max(3),
      })
      .strict(),
  })
  .strict();

/** Local recovery is untrusted editor state; saving still requires normal rule validation. */
export function parseRuleDraft(raw: string | null): RuleEditorSnapshot | null {
  if (
    !raw ||
    raw.length > MAX_DRAFT_BYTES ||
    new TextEncoder().encode(raw).byteLength > MAX_DRAFT_BYTES
  ) {
    return null;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = snapshotSchema.safeParse(decoded);
  if (!parsed.success) return null;
  const snapshot = parsed.data;
  const { nodes, edges } = snapshot.graph;
  if (
    new Set(nodes.map((node) => node.id)).size !== nodes.length ||
    new Set(nodes.map((node) => node.type)).size !== nodes.length ||
    new Set(edges.map((edge) => edge.id)).size !== edges.length
  )
    return null;

  // Incomplete graphs can be restored. Their existing edges must still form part of the MVP path.
  const accepted: typeof edges = [];
  for (const edge of edges) {
    if (!canConnect(edge.source, edge.target, nodes, accepted)) return null;
    accepted.push(edge);
  }
  return snapshot;
}

export interface FlowEditorSnapshot {
  version: 2;
  flow: FlowGraph;
}
const flowSnapshotSchema = z
  .object({ version: z.literal(2), flow: flowDraftSchema })
  .strict();

/** Local recovery may retain unfinished values, but never unsafe topology or private fields. */
export function parseFlowDraft(
  raw: string | null,
  baskets: Pick<Basket, "id" | "assetIds">[] = [],
): FlowEditorSnapshot | null {
  if (!raw || new TextEncoder().encode(raw).byteLength > 262_144) return null;
  try {
    const parsed = flowSnapshotSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    return null;
  }
  const legacy = parseRuleDraft(raw);
  if (!legacy) return null;
  const { values } = legacy;
  const nodes: FlowNode[] = legacy.graph.nodes.map((node) => {
    const base = { id: node.id, position: node.position };
    if (node.type === "signal")
      return { ...base, type: "signal", assetId: values.signalId };
    if (node.type === "condition")
      return {
        ...base,
        type: "condition",
        operator: values.operator,
        threshold: values.threshold,
      };
    const buying =
      node.type === "buy" ||
      (node.type === "action" && values.direction === "entry");
    const basketId =
      buying && values.direction === "both"
        ? values.entryBasketId
        : values.basketId;
    const assetIds = [
      ...(baskets.find((basket) => basket.id === basketId)?.assetIds || []),
    ];
    return buying
      ? { ...base, type: "buy", assetIds, budgetUsdc: values.budgetUsdc || "" }
      : { ...base, type: "sell", assetIds, sellBps: values.sellBps };
  });
  const restored = flowSnapshotSchema.safeParse({
    version: 2,
    flow: { version: 1, nodes, edges: legacy.graph.edges },
  });
  return restored.success ? restored.data : null;
}
