import { describe, expect, it } from "vitest";
import { ASSETS } from "../src/core/registry";
import {
  automationDefinitionFromDraft,
  automationVaultTransferDisplay,
  automationAmountLabel,
  automationDefinitionFingerprint,
  automationDraftFromDefinition,
  automationHumanToAtomic,
  createAutomationFormDraft,
} from "../src/components/automation-panel";
import type { AutomationFormDraft } from "../src/components/automation-panel";

const state = { assets: [...ASSETS] };
function draft(): AutomationFormDraft {
  return {
    ...createAutomationFormDraft(state),
    name: "Conditional trade",
    assetId: "bonk",
    amount: "25",
  };
}
describe("automation form serialisation", () => {
  it("defaults to a single buy, without expiry or repeated cycles", () => {
    const value = automationDefinitionFromDraft(draft(), state);
    expect(value.action).toEqual({
      type: "buy",
      assetId: "bonk",
      amountAtomic: "25000000",
    });
    expect(value.expiresAt).toBeUndefined();
    expect(value.repeat).toBeUndefined();
    expect(value.start).toBeUndefined();
    expect(value.execution).toEqual({
      slippageBps: 50,
      maxFeeLamports: 1000000,
    });
  });
  it("converts small and large atomic amounts without floating point rounding", () => {
    expect(automationHumanToAtomic("0.000000001", 9)).toBe("1");
    expect(automationHumanToAtomic("18446744073.709551615", 9)).toBe(
      "18446744073709551615",
    );
    expect(() => automationHumanToAtomic("18446744073.709551616", 9)).toThrow();
    expect(() => automationHumanToAtomic("0.0000000001", 9)).toThrow(
      "decimal places",
    );
    expect(() => automationHumanToAtomic("1e3", 6)).toThrow();
  });
  it("uses target token decimals for a singular sell", () => {
    const value = automationDefinitionFromDraft(
      { ...draft(), kind: "sell", amount: "1.23456" },
      state,
    );
    const asset = ASSETS.find((item) => item.id === "bonk")!;
    expect(value.action).toEqual({
      type: "sell",
      assetId: "bonk",
      amountAtomic: automationHumanToAtomic("1.23456", asset.decimals),
    });
  });
  it("makes DCA an explicit choice with a bounded budget and optional count", () => {
    const value = automationDefinitionFromDraft(
      {
        ...draft(),
        kind: "dca",
        budget: "500",
        intervalMinutes: "30",
        maxInstallments: "20",
      },
      state,
    );
    expect(value.action).toEqual({
      type: "dca",
      direction: "buy",
      assetId: "bonk",
      installmentAtomic: "25000000",
      budgetAtomic: "500000000",
      intervalSeconds: 1800,
      maxInstallments: 20,
    });
  });
  it("serialises independent signal identities, AND/OR/NOT and sustained crossings", () => {
    const source = draft();
    source.startMode = "rising";
    source.sustainSeconds = "120";
    source.groups.start = {
      enabled: true,
      join: "or",
      conditions: [
        {
          kind: "price",
          assetId: "solana",
          operator: "gte",
          threshold: "200",
          after: "",
          before: "",
          not: false,
        },
        {
          kind: "marketCapUsd",
          assetId: "bitcoin",
          operator: "lte",
          threshold: "1000000",
          after: "",
          before: "",
          not: true,
        },
      ],
    };
    const value = automationDefinitionFromDraft(source, state);
    expect(value.start).toMatchObject({
      mode: "rising",
      sustainSeconds: 120,
      condition: {
        type: "or",
        conditions: [
          { type: "price", assetId: "solana" },
          {
            type: "not",
            condition: {
              type: "metric",
              metric: "marketCapUsd",
              assetId: "bitcoin",
            },
          },
        ],
      },
    });
  });
  it("keeps stop and acquired-position exit separate", () => {
    const source = draft();
    source.groups.stop.enabled = true;
    source.groups.stop.conditions[0].threshold = "190";
    let value = automationDefinitionFromDraft(source, state);
    expect(value.stop).toBeDefined();
    expect(value.exit).toBeUndefined();
    source.groups.exit.enabled = true;
    source.groups.exit.conditions[0].threshold = "180";
    value = automationDefinitionFromDraft(source, state);
    expect(value.exit).toBeDefined();
    // A hidden buy-only exit option must not leak into a subsequently selected sell action.
    value = automationDefinitionFromDraft({ ...source, kind: "sell" }, state);
    expect(value.exit).toBeUndefined();
  });
  it("requires actual schedule values and serialises their UTC identity", () => {
    const source = draft();
    source.groups.start.enabled = true;
    source.groups.start.conditions[0].kind = "schedule";
    expect(() => automationDefinitionFromDraft(source, state)).toThrow();
    source.groups.start.conditions[0].after = "2027-01-01T10:30";
    expect(
      automationDefinitionFromDraft(source, state).start?.condition,
    ).toEqual({ type: "schedule", after: "2027-01-01T10:30:00.000Z" });
  });
  it("makes repetition finite and validates slippage and fee limits", () => {
    const source = {
      ...draft(),
      repeat: true,
      maxCycles: "3",
      cooldownMinutes: "60",
      slippagePercent: "0.25",
    };
    const value = automationDefinitionFromDraft(source, state);
    expect(value.repeat).toEqual({ maxCycles: 3, cooldownSeconds: 3600 });
    expect(value.execution?.slippageBps).toBe(25);
    expect(() =>
      automationDefinitionFromDraft({ ...source, slippagePercent: "5" }, state),
    ).toThrow();
    expect(() =>
      automationDefinitionFromDraft({ ...source, maxFeeSol: "10" }, state),
    ).toThrow();
  });
  it("round-trips UI-authored drafts without changing trading permissions", () => {
    const source = {
      ...draft(),
      kind: "dca" as const,
      direction: "sell" as const,
      amount: "10",
      budget: "100",
      repeat: true,
      maxCycles: "3",
      cooldownMinutes: "30",
      expiresAt: "2027-01-01T10:00",
    };
    source.groups.start.enabled = true;
    source.groups.start.conditions[0].threshold = "200";
    const definition = automationDefinitionFromDraft(source, state);
    expect(
      automationDefinitionFromDraft(
        automationDraftFromDefinition(definition, state),
        state,
      ),
    ).toEqual(definition);
  });
  it("refuses to silently drop extra execution limits when loading a draft", () => {
    const definition = automationDefinitionFromDraft(draft(), state);
    definition.execution!.minBuyRateAtomic = "1";
    expect(() => automationDraftFromDefinition(definition, state)).toThrow(
      "additional execution limits",
    );
  });
  it("rejects empty names and unavailable target identities", () => {
    expect(() =>
      automationDefinitionFromDraft({ ...draft(), name: "" }, state),
    ).toThrow();
    expect(() =>
      automationDefinitionFromDraft({ ...draft(), assetId: "bitcoin" }, state),
    ).toThrow("supported Solana");
  });
  it("keeps JSONB-reordered definitions clean while detecting changed trading settings", () => {
    const source = draft();
    source.groups.start.enabled = true;
    source.groups.start.conditions[0].threshold = "200";
    const definition = automationDefinitionFromDraft(source, state);
    function reorder(value: unknown): unknown {
      if (Array.isArray(value)) return value.map(reorder);
      if (value && typeof value === "object")
        return Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, item]) => [key, reorder(item)]),
        );
      return value;
    }
    const fromDatabase = reorder(definition);
    expect(JSON.stringify(fromDatabase)).not.toBe(JSON.stringify(definition));
    expect(automationDefinitionFingerprint(fromDatabase)).toBe(
      automationDefinitionFingerprint(definition),
    );
    expect(
      automationDefinitionFingerprint(
        automationDefinitionFromDraft({ ...source, amount: "26" }, state),
      ),
    ).not.toBe(automationDefinitionFingerprint(definition));
  });
  it("keeps owner-review token amounts exact across mint decimal scales", () => {
    expect(automationAmountLabel("1", 18)).toBe("0.000000000000000001");
    expect(automationAmountLabel("18446744073709551615", 0)).toBe(
      "18,446,744,073,709,551,615",
    );
    expect(automationAmountLabel("123456789123456789", 18)).toBe(
      "0.123456789123456789",
    );
    expect(automationAmountLabel("1234567123456", 6)).toBe("1,234,567.123456");
  });
});

describe("vault transfer token identity", () => {
  const wrapped = {
    id: "solana:So11111111111111111111111111111111111111112",
    symbol: "WSOL",
    name: "Wrapped SOL",
    mint: "So11111111111111111111111111111111111111112",
    decimals: 9,
    canSell: true,
  };
  const tokens = { assets: [...ASSETS, wrapped] };
  it("keeps Buy funding in USDC while explaining wrapped SOL withdrawal", () => {
    const definition = automationDefinitionFromDraft(
      { ...draft(), assetId: wrapped.id },
      tokens,
    );
    expect(
      automationVaultTransferDisplay(definition, "initialize", tokens),
    ).toEqual({ symbol: "USDC", note: undefined });
    expect(
      automationVaultTransferDisplay(definition, "withdraw_usdc", tokens),
    ).toEqual({ symbol: "USDC", note: undefined });
    expect(
      automationVaultTransferDisplay(definition, "withdraw_token", tokens),
    ).toEqual({
      symbol: "SOL",
      note: "Returned as wrapped SOL in your wallet.",
    });
  });
  it.each(["sell", "dca"] as const)(
    "explains that %s allocation uses only wrapped holdings",
    (kind) => {
      const definition = automationDefinitionFromDraft(
        {
          ...draft(),
          kind,
          direction: "sell",
          assetId: wrapped.id,
          budget: "100",
          intervalMinutes: "30",
        },
        tokens,
      );
      const display = automationVaultTransferDisplay(
        definition,
        "initialize",
        tokens,
      );
      expect(display.symbol).toBe("SOL");
      expect(display.note).toContain("Only your wrapped SOL balance");
    },
  );
  it("does not alias a different mint merely labelled WSOL", () => {
    const impostor = {
      assets: [
        ...ASSETS,
        { ...wrapped, mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
      ],
    };
    const definition = automationDefinitionFromDraft(
      { ...draft(), kind: "sell", assetId: wrapped.id },
      impostor,
    );
    expect(
      automationVaultTransferDisplay(definition, "initialize", impostor),
    ).toEqual({ symbol: "WSOL", note: undefined });
  });
});
