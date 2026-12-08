import { afterEach, describe, expect, it, vi } from "vitest";
import {
  flowToRuleTemplate,
  templateToFlowGraph,
  flowShareError,
} from "../src/client/flow-templates";
import {
  decodeRuleTemplate,
  encodeRuleTemplate,
  type RuleTemplate,
} from "../src/client/rule-templates";
import { parseFlowDraft } from "../src/client/rule-draft";
import { createDefaultGraph } from "../src/client/rule-graph";
import { flowCardDetails, renderRuleCard } from "../src/server/rule-card";
import type { FlowGraph } from "../src/core/flow";
const legacy: RuleTemplate = {
  version: 4,
  signalId: "bitcoin",
  operator: "lte",
  threshold: "95000.123456",
  sellBps: 5000,
  direction: "both",
  budgetUsdc: "12.123456",
  basket: { name: "Private sell", assetIds: ["bonk"] },
  entryBasket: { name: "Private buy", assetIds: ["dogwifcoin"] },
};
function graph(): FlowGraph {
  const result = templateToFlowGraph(legacy);
  result.nodes.push(
    { id: "s2", type: "signal", assetId: "solana" },
    { id: "c2", type: "condition", operator: "gte", threshold: "123.0001" },
    { id: "logic", type: "and" },
  );
  result.edges = result.edges.filter(
    (e) => e.source !== "condition" || e.target === "signal",
  );
  result.edges.push(
    { id: "s2-c2", source: "s2", target: "c2" },
    { id: "c1-logic", source: "condition", target: "logic" },
    { id: "c2-logic", source: "c2", target: "logic" },
    { id: "logic-buy", source: "logic", target: "buy" },
    { id: "logic-sell", source: "logic", target: "sell" },
  );
  return result;
}
afterEach(() => vi.unstubAllGlobals());
describe("portable freeform rules", () => {
  it("roundtrips full topology and exact settings without private basket names", () => {
    const flow = graph();
    const template = flowToRuleTemplate(flow)!;
    expect(template.version).toBe(5);
    expect(
      templateToFlowGraph(decodeRuleTemplate(encodeRuleTemplate(template))!),
    ).toEqual(flow);
    expect(JSON.stringify(template)).not.toContain("Private");
    expect(flowShareError(flow)).toBeNull();
  });
  it("keeps legacy Buy/Sell targets and positions when converting", () => {
    const flow = templateToFlowGraph(legacy);
    expect(flow.nodes.find((n) => n.type === "buy")).toMatchObject({
      assetIds: ["dogwifcoin"],
      budgetUsdc: "12.123456",
      position: { x: 600, y: 0 },
    });
    expect(flow.nodes.find((n) => n.type === "sell")).toMatchObject({
      assetIds: ["bonk"],
      sellBps: 5000,
    });
  });
  it("rejects private fields, invalid topology, and incomplete shared graphs", () => {
    const template = flowToRuleTemplate(graph())!;
    const encoded = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    expect(
      decodeRuleTemplate(encoded({ ...template, walletAddress: "private" })),
    ).toBeNull();
    expect(
      decodeRuleTemplate(
        encoded({
          ...template,
          flow: {
            ...template.flow,
            nodes: template.flow!.nodes.map((n) => ({
              ...n,
              balance: "private",
            })),
          },
        }),
      ),
    ).toBeNull();
    const flow = graph();
    flow.edges.push({ id: "bad", source: "buy", target: "signal" });
    expect(flowToRuleTemplate(flow)).toBeNull();
    expect(flowShareError(flow)).toBe("Complete the flow before sharing.");
  });
  it("never truncates large valid graphs to fit a share URL", () => {
    const flow = templateToFlowGraph(legacy);
    for (let i = 0; i < 35; i++) {
      flow.nodes.push({
        id: `buy_${i}`,
        type: "buy",
        assetIds: ["bonk", "dogwifcoin", "jupiter-exchange-solana"],
        budgetUsdc: "123.123456",
        position: { x: 600 + i, y: i },
      });
      flow.edges.push({
        id: `edge_${i}`,
        source: "condition",
        target: `buy_${i}`,
      });
    }
    const before = JSON.stringify(flow);
    expect(flowToRuleTemplate(flow)).toBeNull();
    expect(flowShareError(flow)).toContain("too large");
    expect(JSON.stringify(flow)).toBe(before);
  });
  it("recovers incomplete v2 local drafts but rejects cycles and private fields", () => {
    const flow = graph();
    flow.nodes = flow.nodes.map((n) =>
      n.type === "condition" ? { ...n, threshold: "0." } : n,
    );
    flow.edges.pop();
    expect(parseFlowDraft(JSON.stringify({ version: 2, flow }))?.flow).toEqual(
      flow,
    );
    expect(flowToRuleTemplate(flow)).toBeNull();
    expect(
      parseFlowDraft(JSON.stringify({ version: 2, flow, ownerId: "private" })),
    ).toBeNull();
    flow.edges.push({ id: "cycle", source: "logic", target: "condition" });
    expect(parseFlowDraft(JSON.stringify({ version: 2, flow }))).toBeNull();
  });
  it("migrates old local drafts without losing exact edits or positions", () => {
    const old = createDefaultGraph();
    const raw = JSON.stringify({
      version: 1,
      values: {
        signalId: "bitcoin",
        operator: "lte",
        threshold: "0.",
        basketId: "saved",
        sellBps: 5000,
      },
      graph: { nodes: old.nodes, edges: old.edges },
    });
    const migrated = parseFlowDraft(raw, [
      { id: "saved", assetIds: ["bonk"] },
    ])!;
    expect(
      migrated.flow.nodes.find((n) => n.type === "condition"),
    ).toMatchObject({ threshold: "0." });
    expect(migrated.flow.nodes.find((n) => n.type === "sell")).toMatchObject({
      assetIds: ["bonk"],
    });
    expect(migrated.flow.nodes[0].position).toEqual(old.nodes[0].position);
    expect(
      parseFlowDraft(raw)!.flow.nodes.find((n) => n.type === "sell"),
    ).toMatchObject({ assetIds: [] });
  });
  it("summarizes the real multi-condition graph and renders a standard PNG", async () => {
    const flow = graph();
    const details = flowCardDetails(flow);
    expect(details.conditionCount).toBe(2);
    expect(details.actionCount).toBe(2);
    expect(details.summary).toContain("AND");
    expect(details.summary).toContain("123.0001");
    expect(details.actions.map((a) => a.label)).toEqual([
      "Buy with 12.123456 USDC",
      "Sell 50%",
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("No token image")),
    );
    const response = await renderRuleCard(flowToRuleTemplate(flow)!);
    const png = Buffer.from(await response.arrayBuffer());
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
