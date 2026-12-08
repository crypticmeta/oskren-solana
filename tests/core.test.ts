import { describe, expect, it } from "vitest";
import {
  allocatePlan,
  basketInputSchema,
  calculateSaleAtomic,
  createReplayState,
  createReplayPrices,
  evaluateCondition,
  getAsset,
  planInputSchema,
  releaseAllocations,
  reserveAllocations,
  simulatePaperSale,
} from "../src/core";
import type { Condition, PriceObservation } from "../src/core";

const NOW = Date.parse("2026-12-05T06:00:00.000Z");
const condition: Condition = {
  signalId: "bitcoin",
  operator: "lte",
  threshold: "97000",
};
const observation = (
  changes: Partial<PriceObservation> = {},
): PriceObservation => ({
  assetId: "bitcoin",
  priceUsd: "97000",
  observedAt: new Date(NOW).toISOString(),
  fetchedAt: new Date(NOW).toISOString(),
  source: "replay",
  ...changes,
});

describe("deterministic cross-token condition evaluation", () => {
  it("includes equality for both operators, while distinguishing a false result", () => {
    expect(evaluateCondition(condition, observation(), NOW).outcome).toBe(
      "true",
    );
    expect(
      evaluateCondition({ ...condition, operator: "gte" }, observation(), NOW)
        .outcome,
    ).toBe("true");
    expect(
      evaluateCondition(
        condition,
        observation({ priceUsd: "97000.00000000001" }),
        NOW,
      ).outcome,
    ).toBe("false");
  });

  it("accepts the condition fields of a full plan without evaluating executable content", () => {
    const fullPlan = { ...condition, name: "My plan", status: "active" };
    expect(evaluateCondition(fullPlan, observation(), NOW).outcome).toBe(
      "true",
    );
    expect(
      evaluateCondition(
        { ...condition, threshold: "return true" },
        observation(),
        NOW,
      ).outcome,
    ).toBe("unknown");
  });

  it.each([null, "0", "-1", "NaN", "Infinity", "0xFF", "", "3 bananas"])(
    "does not trigger on invalid price %s",
    (priceUsd) => {
      expect(
        evaluateCondition(condition, observation({ priceUsd }), NOW).outcome,
      ).toBe("unknown");
    },
  );

  it("uses the provider timestamp even when a response was fetched just now", () => {
    expect(
      evaluateCondition(
        condition,
        observation({ observedAt: new Date(NOW - 120_000).toISOString() }),
        NOW,
      ).outcome,
    ).toBe("true");
    expect(
      evaluateCondition(
        condition,
        observation({ observedAt: new Date(NOW - 120_001).toISOString() }),
        NOW,
      ).outcome,
    ).toBe("unknown");
    expect(
      evaluateCondition(condition, observation({ observedAt: null }), NOW)
        .outcome,
    ).toBe("unknown");
    expect(
      evaluateCondition(
        condition,
        observation({ observedAt: new Date(NOW + 6_000).toISOString() }),
        NOW,
      ).outcome,
    ).toBe("unknown");
  });

  it("rejects missing observations and mismatched asset identity", () => {
    expect(evaluateCondition(condition, undefined, NOW).outcome).toBe(
      "unknown",
    );
    expect(
      evaluateCondition(condition, observation({ assetId: "solana" }), NOW)
        .outcome,
    ).toBe("unknown");
  });
});

describe("rule input boundaries", () => {
  const input = {
    name: "My plan",
    basketId: "speculative",
    basketVersion: 1,
    ...condition,
    sellBps: 5000,
  };

  it("permits only the documented condition and sale choices", () => {
    expect(planInputSchema.safeParse(input).success).toBe(true);
    expect(planInputSchema.safeParse({ ...input, sellBps: 4900 }).success).toBe(
      false,
    );
    expect(
      planInputSchema.safeParse({ ...input, threshold: "0" }).success,
    ).toBe(false);
    expect(
      planInputSchema.safeParse({ ...input, signalId: "BTC" }).success,
    ).toBe(false);
    expect(planInputSchema.safeParse({ ...input, mode: "live" }).success).toBe(
      false,
    );
  });

  it("rejects duplicate, unknown and native SOL basket sale targets", () => {
    expect(
      basketInputSchema.safeParse({ name: "Basket", assetIds: ["bonk"] })
        .success,
    ).toBe(true);
    for (const assetIds of [
      ["bonk", "bonk"],
      ["solana"],
      ["usd-coin"],
      ["unknown"],
      [],
    ]) {
      expect(
        basketInputSchema.safeParse({ name: "Basket", assetIds }).success,
      ).toBe(false);
    }
  });
});

describe("atomic allocations and reservations", () => {
  it("never rounds a sale up and handles quantities above Number safe integer precision", () => {
    expect(calculateSaleAtomic("3", 2500)).toBe("0");
    expect(calculateSaleAtomic("11", 5000)).toBe("5");
    expect(calculateSaleAtomic("18446744073709551615", 10000)).toBe(
      "18446744073709551615",
    );
    expect(calculateSaleAtomic("18446744073709551615", 2500)).toBe(
      "4611686018427387903",
    );
    expect(() => calculateSaleAtomic("-1", 5000)).toThrow();
  });

  it("freezes sale quantities without changing the original portfolio", () => {
    const state = createReplayState("owner", NOW);
    const portfolio = state.portfolio!;
    const allocations = allocatePlan(state.baskets[0], portfolio, 5000);
    expect(
      allocations.find((entry) => entry.assetId === "jupiter-exchange-solana")
        ?.saleAtomic,
    ).toBe("1200000000");
    const reserved = reserveAllocations(portfolio, allocations);
    expect(portfolio.reserved).toEqual({});
    expect(reserved.reserved.bonk).toBe("4250000000000");
    const released = releaseAllocations(reserved, [allocations[0]]);
    expect(released.reserved[allocations[0].assetId]).toBe("0");
    expect(released.reserved.bonk).toBe("4250000000000");
  });

  it("rejects overreservation and repeated release without mutating the ledger", () => {
    const state = createReplayState("owner", NOW);
    const portfolio = state.portfolio!;
    const allocations = allocatePlan(state.baskets[0], portfolio, 10000);
    const reserved = reserveAllocations(portfolio, allocations);
    expect(() => reserveAllocations(reserved, allocations)).toThrow(
      "Insufficient",
    );
    expect(() => allocatePlan(state.baskets[0], reserved, 2500)).toThrow(
      "Insufficient",
    );
    const released = releaseAllocations(reserved, allocations);
    expect(() => releaseAllocations(released, allocations)).toThrow(
      "Cannot release",
    );
    expect(portfolio.reserved).toEqual({});
  });
});

describe("paper valuation", () => {
  it("can act on a different asset than the condition and accounts for USDC/USD", () => {
    const prices = createReplayPrices(NOW);
    prices["usd-coin"].priceUsd = "0.98";
    expect(evaluateCondition(condition, prices.bitcoin, NOW).outcome).toBe(
      "true",
    );
    const sale = simulatePaperSale(
      "jupiter-exchange-solana",
      "1000000",
      prices,
      NOW,
    );
    expect(sale.ok).toBe(true);
    if (sale.ok) {
      expect(sale.proceedsUsdcAtomic).toBe("836734");
      expect(sale.tokenPriceUsd).toBe("0.82");
      expect(sale.usdcPriceUsd).toBe("0.98");
    }
  });

  it("accepts scientific-notation provider prices without using floating point", () => {
    const prices = createReplayPrices(NOW);
    prices.bonk.priceUsd = "2.4e-5";
    const sale = simulatePaperSale("bonk", "100000000000", prices, NOW);
    expect(sale.ok && sale.proceedsUsdcAtomic).toBe("24000000");
  });

  it("fails only the affected target when a price is missing or stale", () => {
    const prices = createReplayPrices(NOW);
    prices.bonk.priceUsd = null;
    expect(simulatePaperSale("bonk", "100000000", prices, NOW).ok).toBe(false);
    expect(simulatePaperSale("dogwifcoin", "1000000", prices, NOW).ok).toBe(
      true,
    );
    prices["usd-coin"].observedAt = new Date(NOW - 121_000).toISOString();
    expect(simulatePaperSale("dogwifcoin", "1000000", prices, NOW).ok).toBe(
      false,
    );
  });

  it("rejects native SOL, zero quantities, dust proceeds, and mixed data sources", () => {
    const prices = createReplayPrices(NOW);
    expect(simulatePaperSale("solana", "1000000000", prices, NOW).ok).toBe(
      false,
    );
    expect(simulatePaperSale("bonk", "0", prices, NOW).ok).toBe(false);
    expect(simulatePaperSale("bonk", "1", prices, NOW).ok).toBe(false);
    prices.bonk.source = "coingecko";
    expect(simulatePaperSale("bonk", "100000000", prices, NOW)).toEqual({
      ok: false,
      reason: "Cannot mix replay and live observations in a paper valuation",
    });
  });

  it("marks all demo prices and the demo portfolio as replay", () => {
    const state = createReplayState("owner", NOW);
    expect(state.portfolio?.source).toBe("replay");
    expect(
      Object.values(state.prices).every((price) => price.source === "replay"),
    ).toBe(true);
    expect(getAsset("bonk")?.decimals).toBe(5);
  });
});
