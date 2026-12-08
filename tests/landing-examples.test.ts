import { describe, expect, it } from "vitest";
import { landingExamples } from "../src/server/landing-examples";
import { decodeRuleTemplate } from "../src/client/rule-templates";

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
        budgetUsdc: budget,
        basket: { assetIds: ["bonk"] },
      });
    }
    for (const [sellBps, link] of Object.entries(examples.exitLinks)) {
      expect(decode(link)).toMatchObject({
        version: 3,
        direction: "exit",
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
          signalId: "bitcoin",
          operator: "lte",
          threshold: "95000",
          direction: "both",
          budgetUsdc: budget,
          sellBps: Number(sellBps),
          basket: { name: "JUP", assetIds: ["jupiter-exchange-solana"] },
          entryBasket: { name: "BONK", assetIds: ["bonk"] },
        });
        expect(template).not.toHaveProperty("executionMode");
        expect(template).not.toHaveProperty("activate");
        combinations++;
      }
    }
    expect(combinations).toBe(9);
    expect(examples.combinedSellToken.id).toBe("jupiter-exchange-solana");
  });
});
