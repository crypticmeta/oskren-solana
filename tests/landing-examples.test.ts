import { describe, expect, it } from "vitest";
import { landingExamples } from "../src/server/landing-examples";
import { decodeRuleTemplate } from "../src/client/rule-templates";
import { templateToFlowGraph } from "../src/client/flow-templates";

function decode(link: string) {
  const url = new URL(link);
  expect(url.origin).toBe("https://app.oskren.space");
  expect(url.pathname).toBe("/rules");
  expect(url.search).toBe("?mode=demo");
  return decodeRuleTemplate(new URLSearchParams(url.hash.slice(1)).get("rule"));
}

describe("landing example links", () => {
  it("keeps legacy single-action examples Demo-only with their chosen exact values", () => {
    const examples = landingExamples();
    for (const [budget, link] of Object.entries(examples.entryLinks)) {
      expect(decode(link)).toMatchObject({
        version: 3,
        direction: "entry",
        signalId: "bitcoin",
        operator: "lte",
        threshold: "95000",
        budgetUsdc: budget,
        basket: { assetIds: ["bonk"] },
      });
    }
    for (const [sellBps, link] of Object.entries(examples.exitLinks)) {
      expect(decode(link)).toMatchObject({
        version: 3,
        direction: "exit",
        signalId: "bitcoin",
        operator: "lte",
        threshold: "95000",
        sellBps: Number(sellBps),
      });
    }
  });

  it("encodes every combined control pairing as one condition with independent Buy and Sell targets", () => {
    const examples = landingExamples();
    let combinations = 0;
    for (const [budget, links] of Object.entries(examples.combinedLinks)) {
      for (const [sellBps, link] of Object.entries(links)) {
        const template = decode(link);
        expect(template).toEqual({
          version: 4,
          signalId: "solana",
          operator: "gte",
          threshold: "200",
          direction: "both",
          budgetUsdc: budget,
          sellBps: Number(sellBps),
          basket: { name: "BONK", assetIds: ["bonk"] },
          entryBasket: { name: "JUP", assetIds: ["jupiter-exchange-solana"] },
        });
        expect(template).not.toHaveProperty("executionMode");
        expect(template).not.toHaveProperty("activate");
        expect(template).not.toHaveProperty("walletAddress");
        expect(template).not.toHaveProperty("spendingAuthority");
        combinations++;
      }
    }
    expect(combinations).toBe(12);
    expect(examples.signal).toMatchObject({
      id: "solana",
      name: "Solana",
      symbol: "SOL",
    });
    expect(examples.thresholdUsd).toBe("200");
    expect(examples.buyToken.id).toBe("jupiter-exchange-solana");
    expect(examples.combinedSellToken.id).toBe("bonk");
  });

  it("opens the displayed 50 USDC and 25% example as the same independent graph actions", () => {
    const examples = landingExamples();
    const template = decode(examples.combinedLinks["50"]["2500"]);
    expect(template).not.toBeNull();
    const flow = templateToFlowGraph(template!);
    expect(flow.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "signal",
          assetId: examples.signal.id,
        }),
        expect.objectContaining({
          type: "condition",
          operator: "gte",
          threshold: examples.thresholdUsd,
        }),
        expect.objectContaining({
          type: "buy",
          assetIds: [examples.buyToken.id],
          budgetUsdc: "50",
        }),
        expect.objectContaining({
          type: "sell",
          assetIds: [examples.combinedSellToken.id],
          sellBps: 2500,
        }),
      ]),
    );
    const condition = flow.nodes.find((node) => node.type === "condition")!;
    const actions = flow.nodes.filter(
      (node) => node.type === "buy" || node.type === "sell",
    );
    expect(actions).toHaveLength(2);
    for (const action of actions)
      expect(flow.edges).toContainEqual(
        expect.objectContaining({ source: condition.id, target: action.id }),
      );
  });
});
