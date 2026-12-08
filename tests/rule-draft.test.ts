import { describe, expect, it } from "vitest";
import {
  parseRuleDraft,
  type RuleEditorSnapshot,
} from "../src/client/rule-draft";
import { createDefaultGraph, validateGraph } from "../src/client/rule-graph";

function snapshot(): RuleEditorSnapshot {
  const graph = createDefaultGraph();
  return {
    version: 1,
    values: {
      signalId: "bitcoin",
      operator: "lte",
      threshold: "95000",
      basketId: "speculative",
      sellBps: 5000,
    },
    graph: {
      nodes: graph.nodes,
      edges: graph.edges.map((edge, index) => ({
        ...edge,
        id: `edge-${index}`,
      })),
    },
  };
}

describe("local rule editor recovery", () => {
  it("recovers one condition with both actions and unfinished Entry edits", () => {
    const draft = snapshot();
    draft.values = {
      ...draft.values,
      direction: "both",
      entryBasketId: "buy-basket",
      budgetUsdc: "123.456789",
    };
    expect(parseRuleDraft(JSON.stringify(draft))).toEqual(draft);
    draft.values.budgetUsdc = "0.";
    draft.values.entryBasketId = "";
    expect(parseRuleDraft(JSON.stringify(draft))).toEqual(draft);
  });

  it("restores the four-block Buy/Sell branch while preserving a single shared condition", () => {
    const graph = createDefaultGraph(true);
    const draft: RuleEditorSnapshot = {
      ...snapshot(),
      values: {
        ...snapshot().values,
        direction: "both",
        entryBasketId: "entry-basket",
        budgetUsdc: "25.123456",
      },
      graph: {
        nodes: graph.nodes.map((node) => ({
          ...node,
          position: { x: node.position.x + 17.5, y: node.position.y - 12 },
        })),
        edges: graph.edges.map((edge, index) => ({
          ...edge,
          id: `branch-${index}`,
        })),
      },
    };
    const recovered = parseRuleDraft(JSON.stringify(draft));
    expect(recovered).toEqual(draft);
    expect(
      recovered!.graph.nodes.filter((node) => node.type === "condition"),
    ).toHaveLength(1);
    expect(
      validateGraph(recovered!.graph.nodes, recovered!.graph.edges, true),
    ).toEqual({ valid: true });
    // A reversed branch cannot gain authority by being recovered from local storage.
    const invalid = structuredClone(draft);
    invalid.graph.edges[2] = { id: "sell-buy", source: "sell", target: "buy" };
    expect(parseRuleDraft(JSON.stringify(invalid))).toBeNull();
    // A temporarily disconnected leg remains editable without becoming executable.
    draft.graph.edges.pop();
    const unfinished = parseRuleDraft(JSON.stringify(draft));
    expect(unfinished).toEqual(draft);
    expect(
      validateGraph(unfinished!.graph.nodes, unfinished!.graph.edges, true)
        .valid,
    ).toBe(false);
  });

  it("restores the values, positions and graph without losing tiny decimal precision", () => {
    const draft = snapshot();
    draft.values.threshold = "0.000000000000000001";
    draft.graph.nodes[0].position = { x: -223.75, y: 999.125 };
    expect(parseRuleDraft(JSON.stringify(draft))).toEqual(draft);
  });

  it("recovers existing named drafts while discarding the obsolete name", () => {
    const draft = snapshot();
    draft.values.threshold = "0.";
    draft.graph.nodes[1].position = { x: 80, y: 400 };
    const legacy = {
      ...draft,
      values: { ...draft.values, name: "My unsaved rule" },
    };
    expect(parseRuleDraft(JSON.stringify(legacy))).toEqual(draft);
    expect(parseRuleDraft(JSON.stringify(legacy))?.values).not.toHaveProperty(
      "name",
    );
    expect(
      parseRuleDraft(
        JSON.stringify({ ...legacy, values: { ...legacy.values, name: "" } }),
      ),
    ).toEqual(draft);
  });

  it.each(["", "0.", "-", "a temporary edit", "  1,234.  "])(
    "preserves unfinished threshold text %j for further editing",
    (threshold) => {
      const draft = snapshot();
      draft.values.threshold = threshold;
      draft.values.basketId = "";
      expect(parseRuleDraft(JSON.stringify(draft))?.values).toEqual(
        draft.values,
      );
    },
  );

  it("recovers incomplete and empty canvases without treating them as executable graphs", () => {
    const draft = snapshot();
    draft.graph.nodes = draft.graph.nodes.slice(0, 2);
    draft.graph.edges = draft.graph.edges.slice(0, 1);
    const recovered = parseRuleDraft(JSON.stringify(draft));
    expect(recovered).toEqual(draft);
    expect(
      validateGraph(recovered!.graph.nodes, recovered!.graph.edges).valid,
    ).toBe(false);
    draft.graph = { nodes: [], edges: [] };
    expect(parseRuleDraft(JSON.stringify(draft))).toEqual(draft);
  });

  it.each([null, "", "{", "null", "[]", '"text"', "1", " ".repeat(16_385)])(
    "rejects missing, malformed or oversized JSON",
    (raw) => {
      expect(parseRuleDraft(raw)).toBeNull();
    },
  );

  it("enforces the byte limit for multibyte input too", () => {
    const encoded = JSON.stringify(snapshot());
    // JSON.parse keeps the final duplicate key, so the decoded snapshot is otherwise valid.
    const padded = encoded.replace(
      '"values":{',
      '"values":{"threshold":' + JSON.stringify("🌱".repeat(4_000)) + ",",
    );
    expect(padded.length).toBeLessThan(16_384);
    expect(new TextEncoder().encode(padded).byteLength).toBeGreaterThan(16_384);
    expect(JSON.parse(padded)).toEqual(snapshot());
    expect(parseRuleDraft(padded)).toBeNull();
  });

  it("rejects stale versions, unknown fields and values outside the supported MVP", () => {
    const draft = snapshot();
    for (const invalid of [
      { ...draft, version: 0 },
      { ...draft, version: 2 },
      { ...draft, execute: true },
      { ...draft, values: { ...draft.values, signalId: "BTC" } },
      { ...draft, values: { ...draft.values, operator: "eval" } },
      { ...draft, values: { ...draft.values, sellBps: 4900 } },
      { ...draft, values: { ...draft.values, threshold: "1".repeat(81) } },
      { ...draft, values: { ...draft.values, name: "a".repeat(81) } },
      { ...draft, values: { ...draft.values, name: 123 } },
      { ...draft, values: { ...draft.values, ownerId: "private" } },
    ])
      expect(parseRuleDraft(JSON.stringify(invalid))).toBeNull();
  });

  it("rejects unknown and duplicate block types or identities", () => {
    for (const replacement of [
      { ...snapshot().graph.nodes[0], type: "script" },
      { ...snapshot().graph.nodes[0], type: "action" },
      { ...snapshot().graph.nodes[0], id: "condition" },
      { ...snapshot().graph.nodes[0], id: " " },
    ]) {
      const draft = snapshot();
      expect(
        parseRuleDraft(
          JSON.stringify({
            ...draft,
            graph: {
              ...draft.graph,
              nodes: [replacement, ...draft.graph.nodes.slice(1)],
            },
          }),
        ),
      ).toBeNull();
    }
  });

  it("rejects off-canvas or nonfinite coordinates", () => {
    for (const x of [10_001, -10_001, Number.POSITIVE_INFINITY, Number.NaN]) {
      const draft = snapshot();
      draft.graph.nodes[0].position.x = x;
      expect(parseRuleDraft(JSON.stringify(draft))).toBeNull();
    }
  });

  it("rejects disconnected identities, reverse edges, shortcuts and duplicates", () => {
    for (const replacement of [
      { id: "first", source: "signal", target: "missing" },
      { id: "first", source: "condition", target: "signal" },
      { id: "first", source: "signal", target: "action" },
      { id: "first", source: "signal", target: "signal" },
    ]) {
      const draft = snapshot();
      draft.graph.edges[0] = replacement;
      expect(parseRuleDraft(JSON.stringify(draft))).toBeNull();
    }
    const draft = snapshot();
    draft.graph.edges[1] = { ...draft.graph.edges[0], id: "different-id" };
    expect(parseRuleDraft(JSON.stringify(draft))).toBeNull();
    draft.graph.edges = snapshot().graph.edges;
    draft.graph.edges[1].id = draft.graph.edges[0].id;
    expect(parseRuleDraft(JSON.stringify(draft))).toBeNull();
  });

  it("rejects excessive graph size before attempting recovery", () => {
    const draft = snapshot();
    draft.graph.nodes.push({
      id: "fourth",
      type: "signal",
      position: { x: 0, y: 0 },
    });
    expect(parseRuleDraft(JSON.stringify(draft))).toBeNull();
    draft.graph = snapshot().graph;
    draft.graph.edges.push({
      id: "third",
      source: "signal",
      target: "condition",
    });
    expect(parseRuleDraft(JSON.stringify(draft))).toBeNull();
  });
});
