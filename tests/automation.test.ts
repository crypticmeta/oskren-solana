import { describe, expect, it } from "vitest";
import {
  armAutomation,
  automationAssetIds,
  automationDefinitionSchema,
  automationPredicateSchema,
  controlAutomation,
  cancelAutomationIntent,
  createAutomationRuntime,
  evaluateAutomationPredicate,
  settleAutomationIntent,
  transitionAutomation,
  type AutomationContext,
  type AutomationDefinition,
  type AutomationPredicate,
  type AutomationRuntime,
} from "../src/core/automation";
import type { PriceObservation } from "../src/core/types";

const now = Date.UTC(2026, 11, 10, 12);
const at = (offset = 0) => new Date(now + offset).toISOString();
function price(value: string | null = "200", offset = 0): PriceObservation {
  return {
    assetId: "solana",
    priceUsd: value,
    source: "coingecko",
    observedAt: at(offset),
    fetchedAt: at(offset),
  };
}
function context(offset = 0, value = "200"): AutomationContext {
  return { nowMs: now + offset, prices: { solana: price(value, offset) } };
}
const threshold: AutomationPredicate = {
  type: "price",
  assetId: "solana",
  operator: "gte",
  threshold: "200",
};
function definition(input: Record<string, unknown> = {}): AutomationDefinition {
  return automationDefinitionSchema.parse({
    name: "Accumulate BONK",
    action: {
      type: "dca",
      direction: "buy",
      assetId: "bonk",
      installmentAtomic: "25000000",
      budgetAtomic: "100000000",
      intervalSeconds: 60,
    },
    ...input,
  });
}
function armed(): AutomationRuntime {
  return armAutomation(createAutomationRuntime("strategy", now), now);
}
function confirm(
  runtime: AutomationRuntime,
  offset = 0,
  received = "1000",
): AutomationRuntime {
  return settleAutomationIntent(
    runtime,
    runtime.pendingIntent!.id,
    { status: "confirmed", receivedAtomic: received },
    now + offset,
  );
}

describe("automation definition contracts", () => {
  it("supports singular buy/sell actions without a DCA scheduler", () => {
    for (const type of ["buy", "sell"])
      expect(
        definition({ action: { type, assetId: "bonk", amountAtomic: "10" } })
          .action.type,
      ).toBe(type);
  });
  it("does not assign any expiry and requires explicit repetition", () => {
    const value = definition();
    expect(value.expiresAt).toBeUndefined();
    expect(value.repeat).toBeUndefined();
  });
  it.each(["0", "-1", "1.1", "1e10", "01", "NaN", "18446744073709551616"])(
    "rejects invalid atomic amount %s without throwing",
    (amount) => {
      expect(() =>
        automationDefinitionSchema.safeParse({
          name: "Invalid",
          action: { type: "buy", assetId: "bonk", amountAtomic: amount },
        }),
      ).not.toThrow();
      expect(
        automationDefinitionSchema.safeParse({
          name: "Invalid",
          action: { type: "buy", assetId: "bonk", amountAtomic: amount },
        }).success,
      ).toBe(false);
    },
  );
  it("rejects unknown tokens, oversize installments, excessive lifetime budget and irrelevant exit actions", () => {
    expect(() =>
      definition({
        action: { type: "buy", assetId: "invented-token", amountAtomic: "1" },
      }),
    ).toThrow();
    expect(() =>
      definition({
        action: {
          type: "dca",
          direction: "buy",
          assetId: "bonk",
          installmentAtomic: "11",
          budgetAtomic: "10",
          intervalSeconds: 60,
        },
      }),
    ).toThrow();
    expect(() =>
      definition({
        action: {
          type: "buy",
          assetId: "bonk",
          amountAtomic: "18446744073709551615",
        },
        repeat: { maxCycles: 2, cooldownSeconds: 60 },
      }),
    ).toThrow();
    expect(() =>
      definition({
        action: { type: "sell", assetId: "bonk", amountAtomic: "1" },
        exit: { condition: threshold },
      }),
    ).toThrow();
  });
  it("rejects deep or overlarge condition graphs", () => {
    let nested: AutomationPredicate = threshold;
    for (let i = 0; i < 8; i++) nested = { type: "not", condition: nested };
    expect(automationPredicateSchema.safeParse(nested).success).toBe(false);
    const broad = {
      type: "and",
      conditions: Array.from({ length: 10 }, () => ({
        type: "or",
        conditions: Array.from({ length: 10 }, () => threshold),
      })),
    };
    expect(automationPredicateSchema.safeParse(broad).success).toBe(false);
  });
  it("requires market metric asset identity and scoped ledger P&L", () => {
    expect(
      automationPredicateSchema.safeParse({
        type: "metric",
        metric: "liquidityUsd",
        operator: "gte",
        threshold: "100",
      }).success,
    ).toBe(false);
    expect(
      automationPredicateSchema.safeParse({
        type: "metric",
        metric: "strategyPnlPct",
        assetId: "solana",
        operator: "gte",
        threshold: "10",
      }).success,
    ).toBe(false);
    expect(
      automationPredicateSchema.safeParse({
        type: "metric",
        metric: "unavailableMetric",
        assetId: "solana",
        operator: "gte",
        threshold: "10",
      }).success,
    ).toBe(false);
  });
  it("rejects malformed decimal thresholds without throwing", () => {
    expect(() =>
      automationPredicateSchema.safeParse({
        ...threshold,
        threshold: "not-a-price",
      }),
    ).not.toThrow();
    expect(
      automationPredicateSchema.safeParse({
        ...threshold,
        threshold: "not-a-price",
      }).success,
    ).toBe(false);
  });
  it("collects independent nested signal assets for market hydration", () => {
    const value = definition({
      start: {
        condition: {
          type: "and",
          conditions: [
            threshold,
            {
              type: "not",
              condition: {
                type: "metric",
                metric: "marketCapUsd",
                assetId: "bitcoin",
                operator: "gt",
                threshold: "1",
              },
            },
          ],
        },
      },
    });
    expect(new Set(automationAssetIds(value))).toEqual(
      new Set(["bonk", "bitcoin", "solana"]),
    );
  });
});

describe("fresh, source-scoped tri-state predicates", () => {
  it("compares independent signal prices and blocks stale, missing and mismatched observations", () => {
    expect(evaluateAutomationPredicate(threshold, context())).toBe("true");
    expect(evaluateAutomationPredicate(threshold, context(0, "199"))).toBe(
      "false",
    );
    expect(
      evaluateAutomationPredicate(threshold, { nowMs: now, prices: {} }),
    ).toBe("unknown");
    expect(
      evaluateAutomationPredicate(threshold, {
        nowMs: now,
        prices: { solana: price("200", -121000) },
      }),
    ).toBe("unknown");
    expect(
      evaluateAutomationPredicate(threshold, {
        nowMs: now,
        prices: { solana: { ...price(), assetId: "bitcoin" } },
      }),
    ).toBe("unknown");
    expect(
      evaluateAutomationPredicate(threshold, {
        ...context(),
        maxObservationAgeSeconds: 0,
      }),
    ).toBe("unknown");
  });
  it("never turns unknown into true through NOT", () => {
    expect(
      evaluateAutomationPredicate(
        { type: "not", condition: threshold },
        { nowMs: now, prices: {} },
      ),
    ).toBe("unknown");
    expect(
      evaluateAutomationPredicate(
        {
          type: "and",
          conditions: [threshold, { type: "not", condition: threshold }],
        },
        context(),
      ),
    ).toBe("false");
  });
  it("uses three-valued Boolean semantics", () => {
    const missing: AutomationPredicate = { ...threshold, assetId: "bitcoin" };
    expect(
      evaluateAutomationPredicate(
        { type: "or", conditions: [threshold, missing] },
        context(),
      ),
    ).toBe("true");
    expect(
      evaluateAutomationPredicate(
        { type: "and", conditions: [threshold, missing] },
        context(),
      ),
    ).toBe("unknown");
    expect(
      evaluateAutomationPredicate(
        {
          type: "and",
          conditions: [{ type: "not", condition: threshold }, missing],
        },
        context(),
      ),
    ).toBe("false");
  });
  it("requires history at the requested window instead of inventing price changes", () => {
    const change: AutomationPredicate = {
      type: "price_change",
      assetId: "solana",
      operator: "gte",
      threshold: "10",
      windowSeconds: 3600,
    };
    expect(evaluateAutomationPredicate(change, context())).toBe("unknown");
    expect(
      evaluateAutomationPredicate(change, {
        ...context(),
        priceHistory: { solana: [price("100", -3600000)] },
      }),
    ).toBe("true");
    expect(
      evaluateAutomationPredicate(change, {
        ...context(),
        priceHistory: { solana: [price("100", -3800000)] },
      }),
    ).toBe("unknown");
    expect(
      evaluateAutomationPredicate(change, {
        ...context(),
        priceHistory: {
          solana: [{ ...price("100", -3600000), source: "replay" }],
        },
      }),
    ).toBe("unknown");
  });
  it("enforces data freshness and authoritative source per metric", () => {
    const predicate: AutomationPredicate = {
      type: "metric",
      metric: "liquidityUsd",
      assetId: "solana",
      operator: "gte",
      threshold: "1000000",
    };
    expect(evaluateAutomationPredicate(predicate, context())).toBe("unknown");
    expect(
      evaluateAutomationPredicate(predicate, {
        ...context(),
        metrics: {
          "liquidityUsd:solana": {
            value: "2000000",
            observedAt: at(),
            source: "dexscreener",
          },
        },
      }),
    ).toBe("true");
    expect(
      evaluateAutomationPredicate(predicate, {
        ...context(),
        metrics: {
          "liquidityUsd:solana": {
            value: "2000000",
            observedAt: at(),
            source: "coingecko",
          },
        },
      }),
    ).toBe("unknown");
    expect(
      evaluateAutomationPredicate(predicate, {
        ...context(),
        metrics: {
          "liquidityUsd:solana": {
            value: "2000000",
            observedAt: at(-121000),
            source: "dexscreener",
          },
        },
      }),
    ).toBe("unknown");
    const pnl: AutomationPredicate = {
      type: "metric",
      metric: "strategyPnlPct",
      operator: "lte",
      threshold: "-10",
    };
    expect(
      evaluateAutomationPredicate(pnl, {
        ...context(),
        metrics: {
          strategyPnlPct: { value: "-15", observedAt: at(), source: "ledger" },
        },
      }),
    ).toBe("true");
  });
  it("supports UTC date/day/time windows including overnight ranges", () => {
    expect(
      evaluateAutomationPredicate(
        {
          type: "schedule",
          after: at(-1),
          before: at(1),
          weekdays: [4],
          startMinuteUtc: 700,
          endMinuteUtc: 800,
        },
        context(),
      ),
    ).toBe("true");
    expect(
      evaluateAutomationPredicate(
        { type: "schedule", before: at() },
        context(),
      ),
    ).toBe("false");
    expect(
      evaluateAutomationPredicate(
        { type: "schedule", startMinuteUtc: 1380, endMinuteUtc: 60 },
        context(12 * 3600000),
      ),
    ).toBe("true");
  });
});

describe("persistent automation lifecycle and scheduling", () => {
  it("leaves drafts inert and starts an armed strategy without needing browser state", () => {
    expect(
      transitionAutomation(
        definition(),
        createAutomationRuntime("x", now),
        context(),
      ).intents,
    ).toEqual([]);
    const result = transitionAutomation(definition(), armed(), context());
    expect(result.runtime.status).toBe("running");
    expect(result.intents).toMatchObject([
      {
        kind: "buy",
        assetId: "bonk",
        inputAtomic: "25000000",
        reason: "installment",
        cycle: 1,
      },
    ]);
  });
  it("creates a single buy intent and completes only after confirmation", () => {
    const def = definition({
      action: { type: "buy", assetId: "bonk", amountAtomic: "100" },
    });
    const result = transitionAutomation(def, armed(), context());
    expect(result.intents[0].reason).toBe("action");
    expect(result.runtime.status).toBe("running");
    const settled = confirm(result.runtime);
    expect(settled.status).toBe("completed");
    expect(transitionAutomation(def, settled, context(600000)).intents).toEqual(
      [],
    );
  });
  it("creates a single bounded sell intent in token atomic units", () => {
    const def = definition({
      action: { type: "sell", assetId: "bonk", amountAtomic: "333" },
    });
    expect(
      transitionAutomation(def, armed(), context()).intents[0],
    ).toMatchObject({ kind: "sell", inputAtomic: "333", assetId: "bonk" });
  });
  it("does not mutate its input and emits no duplicate while an intent is pending", () => {
    const original = armed();
    const result = transitionAutomation(definition(), original, context());
    expect(original.pendingIntent).toBeNull();
    expect(
      transitionAutomation(definition(), result.runtime, context()).intents,
    ).toEqual([]);
    expect(
      transitionAutomation(definition(), result.runtime, context(3600000))
        .runtime.pendingIntent?.id,
    ).toBe(result.intents[0].id);
  });
  it("waits for a start crossing and does not treat an initially true condition as a crossing", () => {
    const def = definition({ start: { condition: threshold, mode: "rising" } });
    let result = transitionAutomation(def, armed(), context());
    expect(result.intents).toEqual([]);
    result = transitionAutomation(def, result.runtime, context(1000, "199"));
    result = transitionAutomation(def, result.runtime, context(2000, "201"));
    expect(result.intents).toHaveLength(1);
  });
  it("does not manufacture a crossing after missing data", () => {
    const def = definition({ start: { condition: threshold, mode: "rising" } });
    let result = transitionAutomation(def, armed(), context(0, "199"));
    result = transitionAutomation(def, result.runtime, {
      nowMs: now + 1000,
      prices: {},
    });
    result = transitionAutomation(def, result.runtime, context(2000, "201"));
    expect(result.runtime.status).toBe("armed");
    expect(result.intents).toEqual([]);
  });
  it("requires a crossing to remain continuously satisfied for the sustain period", () => {
    const def = definition({
      start: { condition: threshold, mode: "rising", sustainSeconds: 2 },
    });
    let result = transitionAutomation(def, armed(), context(0, "199"));
    result = transitionAutomation(def, result.runtime, context(1000, "201"));
    expect(result.intents).toEqual([]);
    result = transitionAutomation(def, result.runtime, context(2000, "201"));
    expect(result.intents).toEqual([]);
    result = transitionAutomation(def, result.runtime, context(3000, "201"));
    expect(result.intents).toHaveLength(1);
  });
  it("resets the sustain clock if observations become unknown", () => {
    const def = definition({
      start: { condition: threshold, sustainSeconds: 2 },
    });
    let result = transitionAutomation(def, armed(), context());
    result = transitionAutomation(def, result.runtime, {
      nowMs: now + 1000,
      prices: {},
    });
    result = transitionAutomation(def, result.runtime, context(2000));
    expect(result.intents).toEqual([]);
    result = transitionAutomation(def, result.runtime, context(4000));
    expect(result.intents).toHaveLength(1);
  });
  it("restarts a two-minute sustain window after an evaluation outage despite fresh current data", () => {
    const def = definition({
      start: { condition: threshold, sustainSeconds: 120 },
    });
    let result = transitionAutomation(def, armed(), context());
    result = transitionAutomation(def, result.runtime, context(10000));
    // A persisted checkpoint is restored after the worker was absent for two minutes.
    result = transitionAutomation(
      def,
      JSON.parse(JSON.stringify(result.runtime)),
      context(130000),
    );
    expect(result.intents).toEqual([]);
    expect(result.runtime.triggers.start?.since).toBe(at(130000));
    for (let elapsed = 145000; elapsed < 250000; elapsed += 15000) {
      result = transitionAutomation(def, result.runtime, context(elapsed));
      expect(result.intents).toEqual([]);
    }
    result = transitionAutomation(def, result.runtime, context(250000));
    expect(result.intents).toHaveLength(1);
  });
  it.each(["rising", "falling"] as const)(
    "does not invent a %s crossing across an evaluation outage",
    (mode) => {
      const def = definition({ start: { condition: threshold, mode } });
      const before = mode === "rising" ? "199" : "201";
      const after = mode === "rising" ? "201" : "199";
      let result = transitionAutomation(def, armed(), context(0, before));
      result = transitionAutomation(
        def,
        result.runtime,
        context(120000, after),
      );
      expect(result.intents).toEqual([]);
      result = transitionAutomation(
        def,
        result.runtime,
        context(121000, before),
      );
      result = transitionAutomation(
        def,
        result.runtime,
        context(122000, after),
      );
      expect(result.intents).toHaveLength(1);
    },
  );
  it("does not count a pre-outage rising-edge sustain candidate as continuously observed", () => {
    const def = definition({
      start: { condition: threshold, mode: "rising", sustainSeconds: 120 },
    });
    let result = transitionAutomation(def, armed(), context(0, "199"));
    result = transitionAutomation(def, result.runtime, context(1000, "201"));
    expect(result.runtime.triggers.start?.pendingEdge).toBe(true);
    result = transitionAutomation(def, result.runtime, context(130000, "201"));
    expect(result.runtime.triggers.start?.pendingEdge).toBe(false);
    expect(result.intents).toEqual([]);
  });
  it("evaluates the installment condition independently and recovers automatically when data is fresh", () => {
    const def = definition({ runWhile: threshold });
    let result = transitionAutomation(def, armed(), { nowMs: now, prices: {} });
    expect(result.runtime.status).toBe("running");
    expect(result.runtime.blockedReason).toContain("missing or stale");
    result = transitionAutomation(def, result.runtime, context(1000, "199"));
    expect(result.runtime.blockedReason).toContain("Waiting");
    result = transitionAutomation(def, result.runtime, context(2000, "201"));
    expect(result.intents).toHaveLength(1);
  });
  it("skips missed installments after restart instead of bursting purchases", () => {
    let result = transitionAutomation(definition(), armed(), context());
    const settled = confirm(result.runtime);
    result = transitionAutomation(
      definition(),
      JSON.parse(JSON.stringify(settled)),
      context(10 * 60000 + 1000),
    );
    expect(result.intents).toHaveLength(1);
    expect(result.intents[0].dueAt).toBe(at(10 * 60000));
    const after = confirm(result.runtime, 10 * 60000 + 1000);
    expect(
      transitionAutomation(definition(), after, context(10 * 60000 + 1000))
        .intents,
    ).toEqual([]);
    expect(after.nextDueAt).toBe(at(11 * 60000));
  });
  it("caps the last installment at remaining budget and completes", () => {
    const def = definition({
      action: {
        type: "dca",
        direction: "buy",
        assetId: "bonk",
        installmentAtomic: "60",
        budgetAtomic: "100",
        intervalSeconds: 60,
      },
    });
    let result = transitionAutomation(def, armed(), context());
    result = transitionAutomation(def, confirm(result.runtime), context(60000));
    expect(result.intents[0].inputAtomic).toBe("40");
    result = transitionAutomation(
      def,
      confirm(result.runtime, 60000),
      context(61000),
    );
    expect(result.runtime.status).toBe("completed");
    expect(result.runtime.spentAtomic).toBe("100");
    expect(result.intents).toEqual([]);
  });
  it("honours an explicit maximum purchase count", () => {
    const def = definition({
      action: {
        type: "dca",
        direction: "buy",
        assetId: "bonk",
        installmentAtomic: "10",
        budgetAtomic: "100",
        intervalSeconds: 60,
        maxInstallments: 1,
      },
    });
    const result = transitionAutomation(def, armed(), context());
    expect(
      transitionAutomation(def, confirm(result.runtime), context(60000)).runtime
        .status,
    ).toBe("completed");
  });
  it("gives stop precedence over a simultaneously satisfied start", () => {
    const def = definition({
      start: { condition: threshold },
      stop: { condition: threshold },
    });
    const result = transitionAutomation(def, armed(), context());
    expect(result.runtime.status).toBe("stopped");
    expect(result.intents).toEqual([]);
  });
  it("pauses and resumes by conditions without creating another strategy instance", () => {
    const def = definition({
      pause: { condition: threshold },
      resume: { condition: { type: "not", condition: threshold } },
    });
    let result = transitionAutomation(def, armed(), context(0, "199"));
    result.runtime = confirm(result.runtime);
    result = transitionAutomation(def, result.runtime, context(60000, "201"));
    expect(result.runtime.status).toBe("paused");
    expect(result.intents).toEqual([]);
    result = transitionAutomation(def, result.runtime, context(61000, "199"));
    expect(result.runtime.id).toBe("strategy");
    expect(result.runtime.cycle).toBe(1);
    expect(result.intents).toHaveLength(1);
  });
  it("does not let condition-based resume override a manual pause", () => {
    const def = definition({ resume: { condition: threshold } });
    let result = transitionAutomation(def, armed(), context());
    result.runtime = controlAutomation(
      confirm(result.runtime),
      "pause",
      now + 1000,
    );
    result = transitionAutomation(def, result.runtime, context(60000));
    expect(result.runtime.status).toBe("paused");
    expect(result.intents).toEqual([]);
    result.runtime = controlAutomation(result.runtime, "resume", now + 60001);
    expect(
      transitionAutomation(def, result.runtime, context(60001)).intents,
    ).toHaveLength(1);
  });
  it("resumes an unsent singular trade without requiring a second start crossing", () => {
    const def = definition({
      action: { type: "buy", assetId: "bonk", amountAtomic: "100" },
      start: { condition: threshold, mode: "rising" },
    });
    let result = transitionAutomation(def, armed(), context(0, "199"));
    result = transitionAutomation(def, result.runtime, context(1000, "201"));
    const pendingId = result.intents[0].id;
    result.runtime = cancelAutomationIntent(
      controlAutomation(result.runtime, "pause", now + 1001),
      pendingId,
      now + 1001,
    );
    result.runtime = controlAutomation(result.runtime, "resume", now + 1002);
    expect(result.runtime.status).toBe("running");
    expect(
      transitionAutomation(def, result.runtime, context(1002, "201")).intents,
    ).toHaveLength(1);
  });
  it("applies a condition pause before returning an existing pending intent", () => {
    const def = definition({ pause: { condition: threshold } });
    let result = transitionAutomation(def, armed(), context(0, "199"));
    expect(result.runtime.pendingIntent).not.toBeNull();
    result = transitionAutomation(def, result.runtime, context(1000, "201"));
    expect(result.runtime.status).toBe("paused");
    expect(result.runtime.pauseOrigin).toBe("condition");
    expect(result.runtime.pendingIntent).not.toBeNull();
  });
  it("does not submit an initial trade when a pause condition already holds", () => {
    const def = definition({
      pause: { condition: threshold },
      resume: { condition: { type: "not", condition: threshold } },
    });
    let result = transitionAutomation(def, armed(), context(0, "201"));
    expect(result.runtime.status).toBe("paused");
    expect(result.intents).toEqual([]);
    result = transitionAutomation(def, result.runtime, context(1000, "199"));
    expect(result.runtime.status).toBe("running");
    expect(result.intents).toHaveLength(1);
  });
  it("keeps an automatic pause when pause and resume conditions conflict", () => {
    const def = definition({
      pause: { condition: threshold },
      resume: { condition: threshold },
    });
    let result = transitionAutomation(def, armed(), context(0, "199"));
    result.runtime = confirm(result.runtime);
    result = transitionAutomation(def, result.runtime, context(60000, "201"));
    result = transitionAutomation(def, result.runtime, context(61000, "201"));
    expect(result.runtime.status).toBe("paused");
    expect(result.intents).toEqual([]);
  });
  it("stopping preserves holdings and reconciles an already pending purchase", () => {
    const result = transitionAutomation(definition(), armed(), context());
    const stopped = controlAutomation(result.runtime, "stop", now + 1);
    expect(stopped.pendingIntent).not.toBeNull();
    const settled = confirm(stopped, 2);
    expect(settled.status).toBe("stopped");
    expect(settled.positionAtomic).toBe("1000");
    expect(
      transitionAutomation(definition(), settled, context(60000)).intents,
    ).toEqual([]);
  });
  it("clears a conclusively unsent cancelled intent without inventing spend", () => {
    const result = transitionAutomation(definition(), armed(), context());
    const stopped = controlAutomation(result.runtime, "stop", now + 1);
    const cancelled = cancelAutomationIntent(
      stopped,
      result.intents[0].id,
      now + 2,
    );
    expect(cancelled.status).toBe("stopped");
    expect(cancelled.pendingIntent).toBeNull();
    expect(cancelled.spentAtomic).toBe("0");
    expect(
      cancelAutomationIntent(result.runtime, "wrong-id", now + 2).pendingIntent,
    ).not.toBeNull();
  });
  it("exits only the strategy's accumulated position when a separate exit condition fires", () => {
    const def = definition({ exit: { condition: threshold } });
    let result = transitionAutomation(def, armed(), context(0, "199"));
    result.runtime = confirm(result.runtime, 0, "12345");
    result = transitionAutomation(def, result.runtime, context(1000, "201"));
    expect(result.runtime.status).toBe("stopped");
    expect(result.intents[0]).toMatchObject({
      kind: "sell",
      reason: "exit",
      inputAtomic: "12345",
    });
    result.runtime = confirm(result.runtime, 1000, "100");
    expect(result.runtime.positionAtomic).toBe("0");
    expect(result.runtime.spentAtomic).toBe("25000000");
    expect(result.runtime.exitRequested).toBe(false);
  });
  it("does not repeatedly retry a failed exit without explicit recovery", () => {
    const def = definition({ exit: { condition: threshold } });
    let result = transitionAutomation(def, armed(), context(0, "199"));
    result = transitionAutomation(
      def,
      confirm(result.runtime),
      context(1000, "201"),
    );
    result.runtime = settleAutomationIntent(
      result.runtime,
      result.intents[0].id,
      { status: "failed" },
      now + 1001,
    );
    result = transitionAutomation(def, result.runtime, context(2000, "201"));
    expect(result.intents).toEqual([]);
    result.runtime = controlAutomation(result.runtime, "resume", now + 2001);
    expect(
      transitionAutomation(def, result.runtime, context(2001, "201")).intents,
    ).toHaveLength(1);
  });
  it("does not count a failed or unknown transaction as spent", () => {
    const result = transitionAutomation(definition(), armed(), context());
    // Unknown transactions remain pending: only a definite failure/confirmation may settle.
    expect(
      transitionAutomation(definition(), result.runtime, context(60000))
        .intents,
    ).toEqual([]);
    const failed = settleAutomationIntent(
      result.runtime,
      result.intents[0].id,
      { status: "failed" },
      now,
    );
    expect(failed.spentAtomic).toBe("0");
    expect(failed.status).toBe("paused");
    expect(failed.pauseOrigin).toBe("execution");
  });
  it("settles idempotently and rejects an input debit beyond the reserved amount", () => {
    const result = transitionAutomation(definition(), armed(), context());
    const settled = confirm(result.runtime);
    expect(
      settleAutomationIntent(
        settled,
        result.intents[0].id,
        { status: "confirmed", receivedAtomic: "1000" },
        now,
      ),
    ).toEqual(settled);
    expect(() =>
      settleAutomationIntent(
        result.runtime,
        result.intents[0].id,
        { status: "confirmed", spentAtomic: "999999999" },
        now,
      ),
    ).toThrow("exceeds");
  });
  it("supports explicit repeating single trades while enforcing a lifetime budget", () => {
    const def = definition({
      action: { type: "buy", assetId: "bonk", amountAtomic: "100" },
      repeat: { maxCycles: 3, cooldownSeconds: 60 },
      lifetimeBudgetAtomic: "150",
    });
    let result = transitionAutomation(def, armed(), context());
    result.runtime = confirm(result.runtime);
    expect(
      transitionAutomation(def, result.runtime, context(59999)).intents,
    ).toEqual([]);
    result = transitionAutomation(def, result.runtime, context(60000));
    expect(result.runtime.cycle).toBe(2);
    expect(result.intents[0].inputAtomic).toBe("50");
    result.runtime = confirm(result.runtime, 60000);
    expect(
      transitionAutomation(def, result.runtime, context(120000)).intents,
    ).toEqual([]);
  });
  it("can run beyond the former seven-day browser expiry", () => {
    const def = definition({
      action: {
        type: "dca",
        direction: "buy",
        assetId: "bonk",
        installmentAtomic: "1",
        budgetAtomic: "100",
        intervalSeconds: 86400,
      },
    });
    const first = transitionAutomation(def, armed(), context());
    const next = transitionAutomation(
      def,
      JSON.parse(JSON.stringify(confirm(first.runtime))),
      context(30 * 86400000),
    );
    expect(next.intents).toHaveLength(1);
    expect(next.runtime.status).toBe("running");
  });
  it("applies an end date only when explicitly configured", () => {
    const result = transitionAutomation(
      definition({ expiresAt: at(60000) }),
      armed(),
      context(60000),
    );
    expect(result.runtime.status).toBe("stopped");
    expect(result.intents).toEqual([]);
  });
});

describe("unknown safety-control observations", () => {
  it.each(["pause", "stop", "exit"] as const)(
    "waits for fresh %s observations before another accumulation",
    (key) => {
      const def = definition({
        [key]: {
          condition: {
            type: "price",
            assetId: "bitcoin",
            operator: "lte",
            threshold: "1",
          },
        },
      });
      const runtime = { ...armed(), positionAtomic: "1000" };
      const missing = transitionAutomation(def, runtime, context());
      expect(missing.intents).toEqual([]);
      expect(missing.runtime.blockedReason).toContain(`fresh ${key}`);
      const stale = transitionAutomation(def, missing.runtime, {
        ...context(2000),
        prices: {
          solana: price("200", 2000),
          bitcoin: { ...price("2", -121000), assetId: "bitcoin" },
        },
      });
      expect(stale.intents).toEqual([]);
      const recovered = transitionAutomation(def, stale.runtime, {
        ...context(4000),
        prices: {
          solana: price("200", 4000),
          bitcoin: { ...price("2", 4000), assetId: "bitcoin" },
        },
      });
      expect(recovered.intents).toHaveLength(1);
      expect(recovered.runtime.blockedReason).toBeNull();
    },
  );
  it("allows the first acquisition before an exit-only P&L condition becomes applicable", () => {
    const def = definition({
      exit: {
        condition: {
          type: "metric",
          metric: "strategyPnlPct",
          operator: "lte",
          threshold: "-10",
        },
      },
    });
    expect(transitionAutomation(def, armed(), context()).intents).toHaveLength(
      1,
    );
    const acquired = { ...armed(), positionAtomic: "1000" };
    const blocked = transitionAutomation(def, acquired, context());
    expect(blocked.intents).toEqual([]);
    expect(blocked.runtime.blockedReason).toContain("fresh exit");
  });
  it("does not block an explicitly requested exit on unknown accumulation controls", () => {
    const trigger = {
      condition: {
        type: "price",
        assetId: "bitcoin",
        operator: "lte",
        threshold: "1",
      },
    };
    const def = definition({ pause: trigger, stop: trigger, exit: trigger });
    const runtime: AutomationRuntime = {
      ...armed(),
      status: "stopped",
      positionAtomic: "1000",
      exitRequested: true,
    };
    const result = transitionAutomation(def, runtime, context());
    expect(result.intents).toHaveLength(1);
    expect(result.intents[0]).toMatchObject({
      kind: "sell",
      reason: "exit",
      inputAtomic: "1000",
    });
  });
});

describe("P&L safety applicability before the first acquisition", () => {
  const pnl: AutomationPredicate = {
    type: "metric",
    metric: "strategyPnlPct",
    operator: "gte",
    threshold: "50",
  };
  const market: AutomationPredicate = {
    type: "price",
    assetId: "bitcoin",
    operator: "lte",
    threshold: "1",
  };
  it("permits acquisition before a P&L stop exists without manufacturing a zero P&L", () => {
    const def = definition({ stop: { condition: pnl } });
    const result = transitionAutomation(def, armed(), context());
    expect(result.runtime.triggers.stop?.outcome).toBe("unknown");
    expect(result.intents).toHaveLength(1);
  });
  it("still blocks an OR market safety branch with unavailable data", () => {
    const def = definition({
      stop: { condition: { type: "or", conditions: [pnl, market] } },
    });
    const result = transitionAutomation(def, armed(), context());
    expect(result.intents).toEqual([]);
    expect(result.runtime.blockedReason).toContain("fresh stop");
  });
  it("does not turn an inapplicable P&L into an active NOT stop", () => {
    const def = definition({
      stop: { condition: { type: "not", condition: pnl } },
    });
    const result = transitionAutomation(def, armed(), context());
    expect(result.runtime.triggers.stop?.outcome).toBe("unknown");
    expect(result.intents).toHaveLength(1);
  });
});
