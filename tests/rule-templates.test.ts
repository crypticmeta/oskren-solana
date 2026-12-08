import { describe, expect, it } from "vitest";
import {
  decodeRuleTemplate,
  encodeRuleTemplate,
  type RuleTemplate,
} from "../src/client/rule-templates";

function template(): RuleTemplate {
  return {
    version: 2,
    signalId: "bitcoin",
    operator: "lte",
    threshold: "95000",
    sellBps: 5000,
    basket: {
      name: "Speculative",
      assetIds: ["jupiter-exchange-solana", "bonk", "dogwifcoin"],
    },
  };
}

function encodeUnknown(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

describe("shareable rule template codec", () => {
  it("shares one condition and both exact action settings without activation or identity", () => {
    const both: RuleTemplate = {
      ...template(),
      version: 4,
      direction: "both",
      budgetUsdc: "123.456789",
      entryBasket: { name: "Buy basket", assetIds: ["bonk"] },
    };
    expect(decodeRuleTemplate(encodeRuleTemplate(both))).toEqual(both);
    for (const invalid of [
      { ...both, entryBasket: undefined },
      { ...both, budgetUsdc: undefined },
      { ...both, budgetUsdc: "1.0000001" },
      { ...both, direction: "entry" },
      { ...both, activate: true },
      {
        ...both,
        entryBasket: { ...both.entryBasket, walletAddress: "private" },
      },
      { ...both, entryBasket: { name: "Invalid", assetIds: [] } },
    ])
      expect(decodeRuleTemplate(encodeUnknown(invalid))).toBeNull();
    expect(() =>
      encodeRuleTemplate({ ...both, walletAddress: "private" } as RuleTemplate),
    ).toThrow();
  });

  it("shares an Entry budget exactly without sharing wallet authority", () => {
    const entry: RuleTemplate = {
      ...template(),
      version: 3,
      direction: "entry",
      budgetUsdc: "123.456789",
    };
    expect(decodeRuleTemplate(encodeRuleTemplate(entry))).toEqual(entry);
    const unknown = { ...entry, walletAddress: "private-address" };
    expect(decodeRuleTemplate(encodeUnknown(unknown))).toBeNull();
  });

  it("rejects Entry links with missing, overprecision or oversized funding and Exit links with an Entry budget", () => {
    const entry = { ...template(), version: 3, direction: "entry" };
    for (const budgetUsdc of [
      undefined,
      "0",
      "0.0000001",
      "10000.000001",
      "-1",
    ])
      expect(
        decodeRuleTemplate(encodeUnknown({ ...entry, budgetUsdc })),
      ).toBeNull();
    expect(
      decodeRuleTemplate(
        encodeUnknown({ ...entry, direction: "exit", budgetUsdc: "10" }),
      ),
    ).toBeNull();
    expect(
      decodeRuleTemplate(encodeUnknown({ ...entry, direction: "exit" })),
    ).toEqual({ ...entry, direction: "exit" });
  });
  it("round-trips unnamed rule settings and Unicode basket labels through a URL fragment", () => {
    const value = template();
    value.basket.name = "長尾 portfolio";
    const encoded = encodeRuleTemplate(value);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    const url = new URL("https://oskren.space/rules");
    url.hash = `rule=${encoded}`;
    expect(url.search).toBe("");
    const raw = new URLSearchParams(url.hash.slice(1)).get("rule");
    expect(decodeRuleTemplate(raw)).toEqual(value);
  });

  it("encodes only the rule settings, without a separate name or identity", () => {
    const value = template();
    const decoded = JSON.parse(
      atob(encodeRuleTemplate(value).replaceAll("-", "+").replaceAll("_", "/")),
    );
    expect(decoded).toEqual(value);
    expect(decoded).not.toHaveProperty("name");
    expect(decoded).not.toHaveProperty("id");
  });

  it("loads previously shared version-one links while discarding their decorative name", () => {
    const value = template();
    expect(
      decodeRuleTemplate(
        encodeUnknown({ ...value, version: 1, name: "मेरा出口 🌱" }),
      ),
    ).toEqual(value);
    for (const invalidName of ["", " ", "a".repeat(81), 123, null]) {
      expect(
        decodeRuleTemplate(
          encodeUnknown({ ...value, version: 1, name: invalidName }),
        ),
      ).toBeNull();
    }
    expect(
      decodeRuleTemplate(encodeUnknown({ ...value, version: 1 })),
    ).toBeNull();
  });

  it("rejects extra private fields even on legacy named templates", () => {
    expect(
      decodeRuleTemplate(
        encodeUnknown({
          ...template(),
          version: 1,
          name: "Old rule",
          walletAddress: "private",
        }),
      ),
    ).toBeNull();
  });

  it("preserves tiny positive decimal strings exactly", () => {
    const value = template();
    value.threshold = "0.000000000000000001";
    expect(decodeRuleTemplate(encodeRuleTemplate(value))?.threshold).toBe(
      value.threshold,
    );
  });

  it.each([
    null,
    "",
    "a",
    "a+bc",
    "a/bc",
    "abcd=",
    "#rule=abcd",
    "A".repeat(8_193),
  ])("rejects missing, malformed and oversized URL payloads", (raw) => {
    expect(decodeRuleTemplate(raw)).toBeNull();
  });

  it("rejects non-JSON and invalid UTF-8 payloads", () => {
    expect(decodeRuleTemplate(btoa("not JSON"))).toBeNull();
    expect(decodeRuleTemplate("_w")).toBeNull();
    expect(decodeRuleTemplate(encodeUnknown(null))).toBeNull();
  });

  it("rejects stale versions, unsupported rules and invalid thresholds", () => {
    const value = template();
    for (const invalid of [
      { ...value, version: 3 },
      { ...value, signalId: "BTC" },
      { ...value, operator: "eval" },
      { ...value, sellBps: 7500 },
      { ...value, name: "Decorative names are no longer part of a rule" },
      { ...value, threshold: "0" },
      { ...value, threshold: "-1" },
      { ...value, threshold: "1e-8" },
      { ...value, threshold: "return true" },
      { ...value, threshold: "1".repeat(81) },
    ])
      expect(decodeRuleTemplate(encodeUnknown(invalid))).toBeNull();
  });

  it("rejects empty, duplicate, unsupported and oversized target baskets", () => {
    for (const assetIds of [
      [],
      ["bonk", "bonk"],
      ["solana"],
      ["usd-coin"],
      ["unknown"],
      Array(6).fill("bonk"),
    ]) {
      const value = template();
      value.basket.assetIds = assetIds;
      expect(decodeRuleTemplate(encodeUnknown(value))).toBeNull();
    }
  });

  it("rejects private or executable fields rather than forwarding them", () => {
    const value = template();
    for (const extra of [
      { walletAddress: "a-private-wallet" },
      { ownerId: "another-user" },
      { id: "private-rule-identity" },
      { balances: { bonk: "500" } },
      { token: "auth-token" },
      { program: "transfer()" },
      { activate: true },
      { basketId: "someone-elses-basket" },
    ])
      expect(
        decodeRuleTemplate(encodeUnknown({ ...value, ...extra })),
      ).toBeNull();
    expect(
      decodeRuleTemplate(
        encodeUnknown({
          ...value,
          basket: { ...value.basket, walletAddress: "private" },
        }),
      ),
    ).toBeNull();
  });

  it("validates outgoing templates too, so untrusted fields cannot enter a share link", () => {
    const invalid = { ...template(), ownerId: "private" };
    expect(() => encodeRuleTemplate(invalid)).toThrow();
    expect(() =>
      encodeRuleTemplate({ ...template(), name: "Old name" } as RuleTemplate),
    ).toThrow();
    expect(() =>
      encodeRuleTemplate({ ...template(), threshold: "" }),
    ).toThrow();
  });
});
