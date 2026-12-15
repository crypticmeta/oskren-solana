import { describe, expect, it } from "vitest";
import type { FlowGraph } from "../src/core/flow";
import { flowFingerprint } from "../src/client/flow-fingerprint";
import { templateToFlowGraph } from "../src/client/flow-templates";
import { INTRO_EXAMPLE } from "../src/core/intro-example";

function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, item]) => [key, reverseKeys(item)]),
    );
  return value;
}

describe("graph autosave identity across JSON serialization", () => {
  it("recognizes reordered nested JSONB object keys without modifying the graph", () => {
    const graph = templateToFlowGraph(INTRO_EXAMPLE);
    graph.nodes[0].position = { x: 0, y: 120 };
    const before = structuredClone(graph);
    const reordered = reverseKeys(graph) as FlowGraph;
    expect(JSON.stringify(graph)).not.toBe(JSON.stringify(reordered));
    expect(flowFingerprint(graph)).toBe(flowFingerprint(reordered));
    expect(graph).toEqual(before);
  });

  it("retains exact trading thresholds and budgets as meaningful changes", () => {
    const graph = templateToFlowGraph(INTRO_EXAMPLE);
    const threshold = structuredClone(graph);
    const condition = threshold.nodes.find(
      (node) => node.type === "condition",
    )!;
    if (condition.type === "condition") condition.threshold = "200.000001";
    expect(flowFingerprint(threshold)).not.toBe(flowFingerprint(graph));
    const allocation = structuredClone(graph);
    const buy = allocation.nodes.find((node) => node.type === "buy")!;
    if (buy.type === "buy") buy.budgetUsdc = "50.000001";
    expect(flowFingerprint(allocation)).not.toBe(flowFingerprint(graph));
  });

  it("retains topology, editor positions and array order", () => {
    const graph = templateToFlowGraph(INTRO_EXAMPLE);
    const disconnected = structuredClone(graph);
    disconnected.edges.pop();
    expect(flowFingerprint(disconnected)).not.toBe(flowFingerprint(graph));
    const moved = structuredClone(graph);
    moved.nodes[0].position = { x: 1, y: 121 };
    expect(flowFingerprint(moved)).not.toBe(flowFingerprint(graph));
    const reordered = structuredClone(graph);
    reordered.nodes.reverse();
    expect(flowFingerprint(reordered)).not.toBe(flowFingerprint(graph));
  });
});
