import { describe, expect, it } from "vitest";
import {
  flowGraphSchema,
  flowDraftSchema,
  flowRuleLabel,
  validateFlowStructure,
  canConnectFlow,
  evaluateFlow,
  type FlowGraph,
  type FlowNode,
} from "../src/core/flow";
import type { Prices } from "../src/core/types";
const now = Date.UTC(2026, 11, 6);
function graph(logic: "and" | "or" = "or"): FlowGraph {
  return {
    version: 1,
    nodes: [
      { id: "s1", type: "signal", assetId: "bitcoin" },
      { id: "s2", type: "signal", assetId: "solana" },
      { id: "c1", type: "condition", operator: "lte", threshold: "100" },
      { id: "c2", type: "condition", operator: "gte", threshold: "100" },
      { id: "logic", type: logic },
      { id: "buy1", type: "buy", assetIds: ["bonk"], budgetUsdc: "1" },
      { id: "sell1", type: "sell", assetIds: ["bonk"], sellBps: 5000 },
    ],
    edges: [
      ...[
        ["s1", "c1"],
        ["s2", "c2"],
        ["c1", "logic"],
        ["c2", "logic"],
        ["logic", "buy1"],
        ["logic", "sell1"],
      ].map(([source, target], index) => ({ id: `e${index}`, source, target })),
    ],
  };
}
function prices(
  first = "90",
  second: string | null = "110",
  stale = false,
): Prices {
  return Object.fromEntries(
    [
      ["bitcoin", first],
      ["solana", second],
    ].map(([assetId, priceUsd]) => [
      assetId,
      {
        assetId,
        priceUsd,
        source: "coingecko",
        observedAt: new Date(
          now - (stale && assetId === "solana" ? 121000 : 0),
        ).toISOString(),
        fetchedAt: new Date(now).toISOString(),
      },
    ]),
  ) as Prices;
}
describe("freeform flow structure", () => {
  it("supports repeated actions for the same token and independently connected branches", () => {
    const value = graph();
    value.nodes.push({
      id: "buy2",
      type: "buy",
      assetIds: ["bonk"],
      budgetUsdc: "2",
    });
    value.edges.push({ id: "another", source: "c1", target: "buy2" });
    expect(flowGraphSchema.safeParse(value).success).toBe(true);
    expect(Object.keys(evaluateFlow(value, prices(), now).actions)).toEqual([
      "buy1",
      "sell1",
      "buy2",
    ]);
  });
  it("allows incomplete editing but rejects missing inputs and dead nodes on save", () => {
    const value = graph();
    value.edges = value.edges.filter((edge) => edge.target !== "sell1");
    expect(validateFlowStructure(value.nodes, value.edges, false).valid).toBe(
      true,
    );
    expect(flowDraftSchema.safeParse(value).success).toBe(true);
    expect(flowGraphSchema.safeParse(value).success).toBe(false);
    value.edges.push({ id: "sell", source: "logic", target: "sell1" });
    value.nodes.push({ id: "unused", type: "signal", assetId: "bitcoin" });
    expect(
      validateFlowStructure(value.nodes, value.edges, true).errors.join(),
    ).toContain("Every block");
  });
  it("rejects cycles, duplicate IDs and invalid port directions even while editing", () => {
    const value = graph();
    expect(canConnectFlow("buy1", "c1", value.nodes, value.edges)).toBe(false);
    expect(canConnectFlow("s1", "buy1", value.nodes, value.edges)).toBe(false);
    expect(canConnectFlow("c2", "c1", value.nodes, value.edges)).toBe(false);
    expect(canConnectFlow("logic", "logic", value.nodes, value.edges)).toBe(
      false,
    );
    expect(canConnectFlow("c1", "logic", value.nodes, value.edges)).toBe(false);
    const nodes: FlowNode[] = [
      { id: "n1", type: "not" },
      { id: "n2", type: "not" },
    ];
    expect(
      validateFlowStructure(
        nodes,
        [
          { id: "one", source: "n1", target: "n2" },
          { id: "two", source: "n2", target: "n1" },
        ],
        false,
      ).valid,
    ).toBe(false);
    expect(
      validateFlowStructure(
        [...value.nodes, value.nodes[0]],
        value.edges,
        false,
      ).valid,
    ).toBe(false);
  });
  it("permits adding further boolean branches but respects single-input ports", () => {
    const value = graph();
    value.nodes.push({
      id: "c3",
      type: "condition",
      operator: "lte",
      threshold: "10",
    });
    expect(canConnectFlow("c3", "logic", value.nodes, value.edges)).toBe(true);
    expect(canConnectFlow("s1", "c2", value.nodes, value.edges)).toBe(false);
  });
  it("rejects unsupported assets, invalid quantities, unsafe positions and graph limits", () => {
    for (const replacement of [
      { id: "buy1", type: "buy", assetIds: ["bitcoin"], budgetUsdc: "1" },
      { id: "buy1", type: "buy", assetIds: ["bonk", "bonk"], budgetUsdc: "1" },
      { id: "buy1", type: "buy", assetIds: ["bonk"], budgetUsdc: "10001" },
      { id: "buy1", type: "buy", assetIds: ["bonk"], budgetUsdc: "0.0000001" },
      {
        id: "buy1",
        type: "buy",
        assetIds: ["bonk"],
        budgetUsdc: "1",
        position: { x: Infinity, y: 0 },
      },
    ]) {
      const value = graph();
      value.nodes[5] = replacement as FlowNode;
      expect(flowGraphSchema.safeParse(value).success).toBe(false);
    }
    const value = graph();
    value.nodes.push({ id: "bad", type: "signal", assetId: "unsupported" });
    expect(flowGraphSchema.safeParse(value).success).toBe(false);
    expect(
      validateFlowStructure(
        Array.from({ length: 101 }, (_, i) => ({
          id: `s${i}`,
          type: "signal" as const,
          assetId: "bitcoin",
        })),
        [],
        false,
      ).valid,
    ).toBe(false);
    expect(
      validateFlowStructure(
        [{ id: "constructor", type: "signal", assetId: "bitcoin" }],
        [],
        false,
      ).valid,
    ).toBe(false);
  });
});
describe("freeform flow evaluation", () => {
  it("evaluates each action and condition using existing exact decimal comparisons", () => {
    const result = evaluateFlow(graph("and"), prices("100", "100"), now);
    expect(result.actions.buy1.outcome).toBe("true");
    expect(result.actions.sell1.outcome).toBe("true");
    expect(result.nodes.c1.observedPriceUsd).toBe("100");
    expect(
      evaluateFlow(graph("and"), prices("100.000000000000000001", "100"), now)
        .actions.buy1.outcome,
    ).toBe("false");
  });
  it("keeps Kleene OR true visible but prevents actions using a stale ancestor", () => {
    const result = evaluateFlow(graph("or"), prices("90", "110", true), now);
    expect(result.nodes.logic.outcome).toBe("true");
    expect(result.actions.buy1.outcome).toBe("unknown");
    expect(result.actions.sell1.outcome).toBe("unknown");
  });
  it("keeps Kleene AND false visible with unknown input and guards its actions", () => {
    const result = evaluateFlow(graph("and"), prices("110", null), now);
    expect(result.nodes.logic.outcome).toBe("false");
    expect(result.actions.buy1.outcome).toBe("unknown");
  });
  it("handles NOT unknown, true and false without turning missing prices into triggers", () => {
    const value = graph();
    value.nodes = value.nodes.filter((node) => !["s2", "c2"].includes(node.id));
    value.nodes[2] = { id: "logic", type: "not" };
    value.edges = value.edges.filter(
      (edge) => !["s2", "c2"].includes(edge.source),
    );
    expect(evaluateFlow(value, prices("90"), now).actions.buy1.outcome).toBe(
      "false",
    );
    expect(evaluateFlow(value, prices("110"), now).actions.buy1.outcome).toBe(
      "true",
    );
    expect(evaluateFlow(value, {}, now).actions.buy1.outcome).toBe("unknown");
  });
  it("does not let one branch's missing observation block independent fresh actions", () => {
    const value = graph();
    value.edges = value.edges.filter((edge) => edge.target !== "sell1");
    value.edges.push({ id: "independent", source: "c1", target: "sell1" });
    const result = evaluateFlow(value, prices("90", null), now);
    expect(result.actions.buy1.outcome).toBe("unknown");
    expect(result.actions.sell1.outcome).toBe("true");
  });
});

describe("flow labels", () => {
  it("names the actual Boolean condition and every action without changing graph data", () => {
    const value = graph("and");
    const before = JSON.stringify(value);
    const label = flowRuleLabel(value);
    expect(label).toContain("BTC ≤ $100.00 AND SOL ≥ $100.00");
    expect(label).toContain("Buy BONK with 1 USDC");
    expect(label).toContain("Sell 50% of BONK");
    expect(JSON.stringify(value)).toBe(before);
  });
  it("bounds shared-DAG descriptions and reports omitted action count", () => {
    const value = graph();
    for (let i = 0; i < 60; i++) {
      value.nodes.push({
        id: `extra${i}`,
        type: "buy",
        assetIds: ["bonk"],
        budgetUsdc: "2",
      });
      value.edges.push({
        id: `link${i}`,
        source: "logic",
        target: `extra${i}`,
      });
    }
    const label = flowRuleLabel(value);
    expect(label.length).toBeLessThanOrEqual(240);
    expect(label).toMatch(/\+\d+ more$/);
    expect(value.nodes.filter((node) => node.type === "buy")).toHaveLength(61);
  });
  it("labels incomplete drafts without inventing a threshold or budget", () => {
    const value: FlowGraph = {
      version: 1,
      nodes: [
        { id: "c", type: "condition", operator: "lte", threshold: "" },
        { id: "a", type: "buy", assetIds: [], budgetUsdc: "" },
      ],
      edges: [{ id: "edge", source: "c", target: "a" }],
    };
    expect(flowRuleLabel(value)).toContain("your price");
    expect(flowRuleLabel(value)).toContain("your USDC budget");
  });
});
