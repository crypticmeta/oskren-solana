import { describe, expect, it } from "vitest";
import {
  canConnect,
  createDefaultGraph,
  DEFAULT_NODE_POSITIONS,
  validateGraph,
} from "../src/client/rule-graph";

describe("MVP visual rule topology", () => {
  it("branches one condition into independent Buy and Sell terminals", () => {
    const graph = createDefaultGraph(true);
    expect(graph.nodes.map((node) => node.type)).toEqual([
      "signal",
      "condition",
      "buy",
      "sell",
    ]);
    expect(validateGraph(graph.nodes, graph.edges, true)).toEqual({
      valid: true,
    });
    expect(
      canConnect("condition", "buy", graph.nodes, graph.edges.slice(0, 1)),
    ).toBe(true);
    expect(
      canConnect("condition", "sell", graph.nodes, graph.edges.slice(0, 2)),
    ).toBe(true);
    expect(canConnect("buy", "sell", graph.nodes, [])).toBe(false);
    expect(canConnect("signal", "buy", graph.nodes, [])).toBe(false);
    expect(validateGraph(graph.nodes, graph.edges, false).valid).toBe(false);
  });

  it("requires both branches and rejects mixing a legacy action into a combined graph", () => {
    const graph = createDefaultGraph(true);
    expect(
      validateGraph(graph.nodes, graph.edges.slice(0, 2), true).valid,
    ).toBe(false);
    expect(
      validateGraph(
        graph.nodes.filter((node) => node.type !== "sell"),
        graph.edges.slice(0, 2),
        true,
      ).valid,
    ).toBe(false);
    expect(
      validateGraph(
        [...graph.nodes, { id: "action", type: "action" }],
        graph.edges,
      ).valid,
    ).toBe(false);
    expect(
      validateGraph(
        createDefaultGraph().nodes,
        createDefaultGraph().edges,
        true,
      ).valid,
    ).toBe(false);
  });
  it("accepts exactly the three ordered blocks independently of array or canvas order", () => {
    const graph = createDefaultGraph();
    expect(
      validateGraph([...graph.nodes].reverse(), [...graph.edges].reverse()),
    ).toEqual({ valid: true });
    graph.nodes[0].position = { x: 900, y: -200 };
    expect(validateGraph(graph.nodes, graph.edges).valid).toBe(true);
  });

  it("creates independent default layouts so dragging one graph cannot change another", () => {
    const first = createDefaultGraph();
    first.nodes[0].position.x = 999;
    first.edges[0].source = "action";
    const second = createDefaultGraph();
    expect(second.nodes[0].position).toEqual(DEFAULT_NODE_POSITIONS.signal);
    expect(validateGraph(second.nodes, second.edges).valid).toBe(true);
  });

  it("keeps empty, incomplete and disconnected graphs unsaveable", () => {
    const { nodes, edges } = createDefaultGraph();
    for (const graph of [
      { nodes: [], edges: [] },
      { nodes: nodes.slice(0, 2), edges: edges.slice(0, 1) },
      { nodes, edges: [] },
      { nodes, edges: edges.slice(0, 1) },
    ]) {
      expect(validateGraph(graph.nodes, graph.edges).valid).toBe(false);
      expect(validateGraph(graph.nodes, graph.edges).reason).toBeTruthy();
    }
  });

  it("permits building a valid path incrementally", () => {
    const { nodes, edges } = createDefaultGraph();
    expect(canConnect("signal", "condition", nodes, [])).toBe(true);
    expect(canConnect("condition", "action", nodes, edges.slice(0, 1))).toBe(
      true,
    );
    expect(canConnect("signal", "condition", nodes.slice(0, 2), [])).toBe(true);
    expect(validateGraph(nodes.slice(0, 2), edges.slice(0, 1)).valid).toBe(
      false,
    );
  });

  it.each([
    ["signal", "signal"],
    ["signal", "action"],
    ["condition", "signal"],
    ["action", "condition"],
    ["action", "signal"],
    ["missing", "condition"],
    [null, "condition"],
    ["signal", undefined],
  ])("rejects unsupported connection %s → %s", (source, target) => {
    const { nodes } = createDefaultGraph();
    expect(canConnect(source, target, nodes, [])).toBe(false);
  });

  it("rejects duplicate edges, fork attempts, cycles and dangling edges", () => {
    const { nodes, edges } = createDefaultGraph();
    expect(canConnect("signal", "condition", nodes, edges)).toBe(false);
    for (const extra of [
      { source: "signal", target: "condition" },
      { source: "signal", target: "action" },
      { source: "action", target: "signal" },
      { source: "signal", target: "missing" },
    ])
      expect(validateGraph(nodes, [...edges, extra]).valid).toBe(false);
  });

  it("requires unique block identities and exactly one block of each supported kind", () => {
    const { nodes, edges } = createDefaultGraph();
    expect(
      validateGraph([...nodes, { id: "another-signal", type: "signal" }], edges)
        .valid,
    ).toBe(false);
    expect(
      validateGraph([...nodes, { id: "signal", type: "condition" }], edges)
        .valid,
    ).toBe(false);
    expect(
      validateGraph([{ id: " ", type: "signal" }, ...nodes.slice(1)], edges)
        .valid,
    ).toBe(false);
    expect(
      validateGraph([{ ...nodes[0], type: "script" }, ...nodes.slice(1)], edges)
        .valid,
    ).toBe(false);
    expect(
      validateGraph([{ id: "signal" }, ...nodes.slice(1)], edges).valid,
    ).toBe(false);
  });

  it("rejects duplicate edge identities even if the source and target differ", () => {
    const { nodes, edges } = createDefaultGraph();
    expect(
      validateGraph(
        nodes,
        edges.map((edge) => ({ ...edge, id: "duplicate" })),
      ).valid,
    ).toBe(false);
  });

  it("matches arbitrary block identities rather than assuming IDs equal block kinds", () => {
    const nodes = [
      { id: "coin:btc", type: "signal" },
      { id: "check:price", type: "condition" },
      { id: "sell:basket", type: "action" },
    ];
    const edges = [
      { source: "coin:btc", target: "check:price" },
      { source: "check:price", target: "sell:basket" },
    ];
    expect(validateGraph(nodes, edges).valid).toBe(true);
    expect(canConnect("signal", "condition", nodes, [])).toBe(false);
  });
});
