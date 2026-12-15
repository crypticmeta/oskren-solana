import { describe, expect, it } from "vitest";
import { ruleLabel } from "../src/core/rule-label";

describe("combined rule description", () => {
  it("describes one condition followed by both actions and the exact USDC budget", () => {
    expect(
      ruleLabel(
        {
          signalId: "bitcoin",
          operator: "lte",
          threshold: "95000",
          direction: "both",
          budgetUsdc: "123.456789",
          sellBps: 5000,
        },
        "Sell tokens",
        "Buy tokens",
      ),
    ).toBe(
      "BTC ≤ $95,000.00 → Buy Buy tokens with 123.456789 USDC AND Sell 50% of Sell tokens → USDC",
    );
  });
  it("describes the exact threshold used by execution", () => {
    for (const threshold of ["10.004", "0.000000000000000001"]) {
      const text = ruleLabel(
        { signalId: "bitcoin", operator: "gte", threshold, sellBps: 2500 },
        "Holdings",
      );
      expect(text).toContain(`≥ $${threshold}`);
    }
  });
  it("keeps unfinished editor values readable without inventing a budget or target", () => {
    expect(
      ruleLabel(
        {
          signalId: "bitcoin",
          operator: "gte",
          threshold: "0.",
          direction: "both",
          budgetUsdc: "",
          sellBps: 2500,
        },
        "",
      ),
    ).toBe(
      "BTC ≥ your price → Buy your buy basket with your USDC budget AND Sell 25% of your sell basket → USDC",
    );
  });
});
