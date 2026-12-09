import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import bs58 from "bs58";
import { createReplayState, type Plan } from "../src/core";
import { PlansView, ActivityView } from "../src/components/plan-views";
import { LandingRuleExample } from "../src/components/landing-rule-example";
import { landingExamples } from "../src/server/landing-examples";
import { templateToFlowGraph } from "../src/client/flow-templates";
import * as flowTemplates from "../src/client/flow-templates";
import {
  decodeRuleTemplate,
  encodeRuleTemplate,
} from "../src/client/rule-templates";
const command = async () => true;
function fixture() {
  const state = createReplayState("flow-ui");
  const now = new Date().toISOString();
  const flow = templateToFlowGraph({
    version: 4,
    signalId: "bitcoin",
    operator: "lte",
    threshold: "95000",
    sellBps: 5000,
    direction: "both",
    budgetUsdc: "1.123456",
    basket: { name: "Shadow", assetIds: ["bonk"] },
    entryBasket: { name: "Shadow", assetIds: ["bonk"] },
  });
  flow.nodes.push({
    id: "buy-again",
    type: "buy",
    assetIds: ["bonk"],
    budgetUsdc: "2.123456",
  });
  flow.edges.push({
    id: "condition-buy-again",
    source: "condition",
    target: "buy-again",
  });
  const plan: Plan = {
    id: "flow-plan",
    name: "Generated graph label",
    flow,
    signalId: "bitcoin",
    operator: "lte",
    threshold: "95000",
    sellBps: 5000,
    basketId: "flow:flow-plan",
    basketVersion: 1,
    status: "active",
    createdAt: now,
    updatedAt: now,
    allocations: [],
    executionMode: "paper",
    actionEvaluations: {
      "buy-again": {
        outcome: "unknown",
        reason: "Missing price",
        evaluatedAt: now,
      },
    },
  };
  state.plans = [plan];
  return { state, plan, now };
}
describe("authoritative graph presentation", () => {
  it("uses dynamic catalog names in the plan title and portable share settings", () => {
    const { state, plan } = fixture();
    // A canonical test mint with representative RAY display metadata, not a real-token identity claim.
    const mint = bs58.encode(new Uint8Array(32).fill(91));
    const id = `solana:${mint}`;
    state.assets.push({
      id,
      mint,
      name: "Raydium",
      symbol: "RAY",
      decimals: 6,
      canSell: true,
    });
    plan.flow!.nodes = plan.flow!.nodes.map((node) =>
      node.type === "signal"
        ? { ...node, assetId: id }
        : node.type === "buy" || node.type === "sell"
          ? { ...node, assetIds: [id] }
          : node,
    );
    const sharing = vi.spyOn(flowTemplates, "flowToRuleTemplate");
    try {
      const html = renderToStaticMarkup(
        createElement(PlansView, {
          state,
          command,
          busy: false,
          activate: () => {},
          edit: () => {},
        }),
      );
      const title = html.match(/<h2>(.*?)<\/h2>/)?.[1];
      expect(title).toContain("RAY ≤ $95,000.00");
      expect(title).toContain("Buy RAY with 1.123456 USDC");
      expect(title).not.toContain("Asset");
      expect(title).not.toContain("token");
      const template = sharing.mock.results.at(-1)!.value;
      expect(template.basket).toEqual({ name: "RAY", assetIds: [id] });
      expect(template.entryBasket).toEqual({ name: "RAY", assetIds: [id] });
      const decoded = decodeRuleTemplate(encodeRuleTemplate(template))!;
      expect(decoded.flow).toEqual(plan.flow);
      expect(decoded.signalId).toBe(id);
    } finally {
      sharing.mockRestore();
    }
  });
  it("shows repeated same-token actions with their own amounts and pending states without fake legacy baskets", () => {
    const { state } = fixture();
    const html = renderToStaticMarkup(
      createElement(PlansView, {
        state,
        command,
        busy: false,
        activate: () => {},
        edit: () => {},
      }),
    );
    expect(
      html.match(/class="plan-action trade-action-card trade-action-entry"/g),
    ).toHaveLength(2);
    expect(html).toContain("1.123456 USDC");
    expect(html).toContain("2.123456 USDC");
    expect(html).toContain("50% of activation holdings");
    expect(html).toContain("Waiting for prices");
    expect(html).toContain("Monitoring");
    expect(html).not.toContain("saved basket");
    expect(html).not.toContain("Shadow");
    expect(html).toContain("Share");
  });
  it("links only the consumed action to its own result while remaining actions continue monitoring", () => {
    const { state, plan, now } = fixture();
    plan.actionRunIds = { buy: "run-buy" };
    state.runs = [
      {
        id: "run-buy",
        planId: plan.id,
        actionNodeId: "buy",
        direction: "entry",
        executionMode: "paper",
        status: "simulated",
        createdAt: now,
        updatedAt: now,
        trigger: {
          outcome: "true",
          reason: "Connected condition met",
          evaluatedAt: now,
        },
        items: [],
      },
    ];
    const html = renderToStaticMarkup(
      createElement(PlansView, {
        state,
        command,
        busy: false,
        activate: () => {},
        edit: () => {},
      }),
    );
    expect(html.match(/href="\/activity#run-run-buy"/g)).toHaveLength(1);
    expect(html).toContain("simulated");
    expect(html).toContain("Monitoring");
    const activity = renderToStaticMarkup(
      createElement(ActivityView, {
        state,
        command,
        busy: false,
        refresh: async () => {},
      }),
    );
    expect(activity).toContain("<h2>Buy BONK</h2>");
    expect(activity).toContain('id="run-run-buy"');
    expect(activity).toContain("Connected condition met");
    expect(activity).not.toContain("saved basket");
  });
  it("keeps a fixed illustrative Buy/Sell branch without action-mode tabs", () => {
    const html = renderToStaticMarkup(
      createElement(LandingRuleExample, landingExamples()),
    );
    expect(html).not.toContain("Example trade action");
    expect(html).not.toContain("landing-example-tabs");
    expect(html).toContain("landing-action-branches is-combined");
    expect(html).toContain("Illustrative price");
    expect(html).toContain("Buy uses existing USDC");
    expect(html).toContain("Example USDC budget");
    expect(html).toContain("Example percentage to sell");
    expect(html).toContain("Try this rule in Demo");
  });
});
