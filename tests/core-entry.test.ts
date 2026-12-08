import { describe, expect, it } from "vitest";
import {
  allocateEntryPlan,
  createDemoState,
  createReplayState,
  entryBudgetSchema,
  planInputSchema,
  prepareEntryFunding,
  releaseAllocations,
  reserveAllocations,
  ruleLabel,
  simulatePaperPurchase,
} from "../src/core";

describe("Entry budgeting and funding", () => {
  it("requires a positive budget with exact six-place USDC precision and a 10,000 USDC cap", () => {
    for (const value of ["0.000001", "100", "10000.000000"])
      expect(entryBudgetSchema.safeParse(value).success).toBe(true);
    for (const value of [
      "0",
      "-1",
      "0.0000001",
      "1.0000000",
      "10000.000001",
      "NaN",
      "bad",
      "1e3",
      "Infinity",
    ])
      expect(entryBudgetSchema.safeParse(value).success).toBe(false);
    const rule = {
      basketId: "basket",
      basketVersion: 1,
      signalId: "bitcoin",
      operator: "lte",
      threshold: "95000",
      sellBps: 5000,
    };
    expect(planInputSchema.safeParse(rule).success).toBe(true);
    expect(entryBudgetSchema.safeParse(undefined).success).toBe(false);
    expect(
      planInputSchema.safeParse({
        ...rule,
        direction: "entry",
        budgetUsdc: "1",
      }).success,
    ).toBe(true);
  });

  it("divides and reserves the exact USDC budget across the frozen basket, assigning the remainder in order", () => {
    const state = createReplayState("entry");
    const before = structuredClone(state.portfolio!);
    const allocations = allocateEntryPlan(
      state.baskets[0],
      state.portfolio!,
      "1.000001",
    );
    expect(allocations.map((a) => a.saleAtomic)).toEqual([
      "333334",
      "333334",
      "333333",
    ]);
    expect(allocations.every((a) => a.inputAssetId === "usd-coin")).toBe(true);
    const reserved = reserveAllocations(state.portfolio!, allocations);
    expect(reserved.reserved).toEqual({ "usd-coin": "1000001" });
    const partial = releaseAllocations(reserved, [allocations[1]]);
    expect(partial.reserved["usd-coin"]).toBe("666667");
    expect(
      releaseAllocations(partial, [allocations[0], allocations[2]]).reserved[
        "usd-coin"
      ],
    ).toBe("0");
    expect(state.portfolio).toEqual(before);
    expect(() => releaseAllocations(partial, allocations)).toThrow(/more than/);
  });

  it("supports a single target and rejects dust, duplicate targets and insufficient unreserved cash", () => {
    const state = createReplayState("entry");
    const basket = state.baskets[0];
    expect(
      allocateEntryPlan(
        { ...basket, assetIds: ["bonk"] },
        state.portfolio!,
        "0.000001",
      )[0].saleAtomic,
    ).toBe("1");
    expect(() =>
      allocateEntryPlan(basket, state.portfolio!, "0.000002"),
    ).toThrow(/at least one/);
    expect(() =>
      allocateEntryPlan(
        { ...basket, assetIds: ["bonk", "bonk"] },
        state.portfolio!,
        "1",
      ),
    ).toThrow(/membership/);
    expect(() =>
      allocateEntryPlan(
        { ...basket, assetIds: ["bitcoin"] },
        state.portfolio!,
        "1",
      ),
    ).toThrow(/target/);
    const held = { ...state.portfolio!, reserved: { "usd-coin": "999000000" } };
    expect(() => allocateEntryPlan(basket, held, "1.000001")).toThrow(
      /Insufficient/,
    );
    expect(() =>
      reserveAllocations(
        held,
        allocateEntryPlan(basket, state.portfolio!, "2"),
      ),
    ).toThrow(/Insufficient/);
  });

  it("consolidates practice proceeds once without mutating the original cash snapshot", () => {
    const portfolio = createDemoState("funding").portfolio!;
    portfolio.paperUsdcAtomic = "1234567";
    const before = structuredClone(portfolio);
    const prepared = prepareEntryFunding(portfolio);
    expect(prepared.balances["usd-coin"]).toBe("1001234567");
    expect(prepared.paperUsdcAtomic).toBe("0");
    expect(prepared.paperModified).toBe(true);
    expect(prepareEntryFunding(prepared)).toEqual(prepared);
    expect(portfolio).toEqual(before);
  });
});

describe("paper Entry price boundaries", () => {
  it("uses both live token and USDC prices and floors received units without rounding up", () => {
    const now = Date.now();
    const prices = createReplayState("prices", now).prices;
    for (const observation of Object.values(prices))
      observation.source = "coingecko";
    prices["jupiter-exchange-solana"].priceUsd = "3";
    prices["usd-coin"].priceUsd = "0.9";
    expect(
      simulatePaperPurchase("jupiter-exchange-solana", "1000001", prices, now),
    ).toEqual({
      ok: true,
      receivedAtomic: "300000",
      spentUsdcAtomic: "1000001",
      tokenPriceUsd: "3",
      usdcPriceUsd: "0.9",
      tokenObservedAt: new Date(now).toISOString(),
      usdcObservedAt: new Date(now).toISOString(),
    });
    expect(
      simulatePaperPurchase("jupiter-exchange-solana", "1", prices, now).ok,
    ).toBe(false);
  });

  it("does not value a purchase from stale, missing, wrong-identity or mixed-source observations", () => {
    const now = Date.now();
    for (const mutation of ["stale", "missing", "identity", "mixed"] as const) {
      const prices = createReplayState("prices", now).prices;
      if (mutation === "stale")
        prices.bonk.observedAt = new Date(now - 121000).toISOString();
      if (mutation === "missing") delete prices["usd-coin"];
      if (mutation === "identity") prices.bonk.assetId = "bitcoin";
      if (mutation === "mixed") prices.bonk.source = "coingecko";
      expect(simulatePaperPurchase("bonk", "1000000", prices, now).ok).toBe(
        false,
      );
    }
  });

  it("rejects unsupported targets and invalid or oversized spends", () => {
    const prices = createReplayState("prices").prices;
    for (const value of ["0", "-1", "1.5", "NaN", "10000000001"])
      expect(simulatePaperPurchase("bonk", value, prices).ok).toBe(false);
    expect(simulatePaperPurchase("bitcoin", "1000000", prices).ok).toBe(false);
  });

  it("rejects estimated receipts outside the core atomic balance range", () => {
    const prices = createReplayState("tiny-price").prices;
    prices.bonk.priceUsd = "1e-100";
    expect(simulatePaperPurchase("bonk", "1000000", prices)).toEqual({
      ok: false,
      reason: "The estimated token amount is too large. Try a smaller budget.",
    });
  });

  it("uses Buy and Sell in visible labels while preserving internal directions", () => {
    const rule = {
      signalId: "bitcoin",
      operator: "lte" as const,
      threshold: "95000",
      sellBps: 5000,
    };
    expect(ruleLabel(rule, "Speculative")).toBe(
      "BTC ≤ $95,000.00 → Sell 50% of Speculative → USDC",
    );
    expect(
      ruleLabel(
        { ...rule, direction: "entry", budgetUsdc: "100" },
        "Speculative",
      ),
    ).toBe("BTC ≤ $95,000.00 → Buy Speculative with 100 USDC");
    expect(
      ruleLabel(
        { ...rule, direction: "entry", budgetUsdc: "25.123456" },
        "BONK",
      ),
    ).toBe("BTC ≤ $95,000.00 → Buy BONK with 25.123456 USDC");
  });
});
