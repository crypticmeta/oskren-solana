import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeRuleTemplate,
  type RuleTemplate,
} from "../src/client/rule-templates";
import {
  renderRuleCard,
  ruleCardDetails,
  flowCardDetails,
} from "../src/server/rule-card";
import { POST } from "../src/app/api/rules/image/route";
import { pool } from "../src/server/db";
import type { Asset } from "../src/core/types";
import type { FlowGraph } from "../src/core/flow";

const exit: RuleTemplate = {
  version: 2,
  signalId: "bitcoin",
  operator: "lte",
  threshold: "95000.123456",
  sellBps: 5000,
  basket: {
    name: "日本語 🌿 ".repeat(10).slice(0, 80),
    assetIds: ["jupiter-exchange-solana", "bonk", "dogwifcoin"],
  },
};
const entry: RuleTemplate = {
  ...exit,
  version: 3,
  direction: "entry",
  budgetUsdc: "25.123456",
};

const both: RuleTemplate = {
  ...exit,
  version: 4,
  direction: "both",
  budgetUsdc: "123.456789",
  entryBasket: { name: "Private buy basket", assetIds: ["bonk"] },
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("shareable rule card", () => {
  it("preserves exact condition and Entry budget precision while omitting custom labels and identity", () => {
    const card = ruleCardDetails(entry);
    expect(card.threshold).toBe("$95000.123456");
    expect(card.action).toBe("Buy with 25.123456 USDC");
    expect(card.direction).toBe("Buy");
    expect(card.targetLabel).toBe("JUP + BONK + WIF");
    expect(card.destination).toContain("split equally across 3");
    expect(JSON.stringify(card)).not.toContain(exit.basket.name);
    for (const field of ["wallet", "balances", "ownerId", "executionMode"])
      expect(card).not.toHaveProperty(field);
    expect(ruleCardDetails(exit).action).toBe("Sell 50%");
    expect(ruleCardDetails(exit).direction).toBe("Sell");
    expect(
      ruleCardDetails({
        ...entry,
        basket: { name: "My private name", assetIds: ["bonk"] },
      }).destination,
    ).toBe("Spend USDC to buy this token");
  });

  it("keeps Buy and Sell separate under one condition without exposing custom basket names", () => {
    const card = ruleCardDetails(both);
    expect(card.direction).toBe("Buy + Sell");
    expect(card.actions).toEqual([
      {
        kind: "entry",
        action: "Buy with 123.456789 USDC",
        targets: [{ id: "bonk", symbol: "BONK" }],
        targetLabel: "BONK",
      },
      {
        kind: "exit",
        action: "Sell 50%",
        targets: [
          { id: "jupiter-exchange-solana", symbol: "JUP" },
          { id: "bonk", symbol: "BONK" },
          { id: "dogwifcoin", symbol: "WIF" },
        ],
        targetLabel: "JUP + BONK + WIF",
      },
    ]);
    expect(JSON.stringify(card)).not.toContain("Private buy basket");
    expect(card.threshold).toBe("$95000.123456");
  });

  it.each([exit, entry, both])(
    "renders a real 1200-by-630 PNG with safe logo fallbacks",
    async (template) => {
      const fetchMock = vi
        .fn()
        .mockRejectedValue(new Error("Logo unavailable"));
      vi.stubGlobal("fetch", fetchMock);
      vi.stubEnv("APP_URL", "https://app.oskren.test");
      const image =
        template.direction === "entry"
          ? await POST(
              new Request("https://app.oskren.test/api/rules/image", {
                method: "POST",
                headers: {
                  Origin: "https://app.oskren.test",
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  template: encodeRuleTemplate(template),
                }),
              }),
            )
          : await renderRuleCard(template);
      expect(image.headers.get("content-type")).toBe("image/png");
      expect(image.headers.get("cache-control")).toBe("no-store");
      const bytes = Buffer.from(await image.arrayBuffer());
      expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(bytes.readUInt32BE(16)).toBe(1200);
      expect(bytes.readUInt32BE(20)).toBe(630);
      for (const [url, options] of fetchMock.mock.calls) {
        if (String(url).startsWith("data:application/octet-stream;base64,"))
          continue;
        expect(new URL(url).hostname).toBe("coin-images.coingecko.com");
        expect(options.redirect).toBe("error");
        expect(options.signal).toBeInstanceOf(AbortSignal);
        expect(url.searchParams.has("api-key")).toBe(false);
      }
    },
  );

  it("renders dynamic tokens from the verified catalog and fetches only approved bounded public images", async () => {
    const mint = "So11111111111111111111111111111111111111112";
    const asset: Asset = {
      id: `solana:${mint}`,
      mint,
      name: "Wrapped SOL",
      symbol: "WSOL",
      decimals: 9,
      canSell: true,
      imageUrl: "https://assets.geckoterminal.com/wsol.png",
    };
    const template: RuleTemplate = {
      ...entry,
      signalId: asset.id,
      basket: { name: "Private label", assetIds: [asset.id] },
    };
    expect(ruleCardDetails(template, [asset]).signal.name).toBe("Wrapped SOL");
    expect(ruleCardDetails(template, [asset]).targetLabel).toBe("WSOL");
    const network = vi.fn().mockRejectedValue(new Error("Image unavailable"));
    vi.stubGlobal("fetch", network);
    const response = await renderRuleCard(template, [asset]);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(network).toHaveBeenCalled();
    for (const [url, options] of network.mock.calls) {
      if (String(url).startsWith("data:")) continue;
      expect(new URL(url).hostname).toBe("assets.geckoterminal.com");
      expect(options.redirect).toBe("error");
    }
    const bad = { ...asset, imageUrl: "https://127.0.0.1/private" };
    network.mockClear();
    await renderRuleCard(template, [bad]);
    expect(network).not.toHaveBeenCalled();
  });
  it("keeps unfamiliar valid mint identities reviewable instead of crashing graph images", () => {
    const mint = "So11111111111111111111111111111111111111112",
      id = `solana:${mint}`;
    const flow: FlowGraph = {
      version: 1,
      nodes: [
        { id: "s", type: "signal", assetId: id },
        { id: "c", type: "condition", operator: "gte", threshold: "1" },
        { id: "b", type: "buy", assetIds: [id], budgetUsdc: "1" },
      ],
      edges: [
        { id: "sc", source: "s", target: "c" },
        { id: "cb", source: "c", target: "b" },
      ],
    };
    expect(flowCardDetails(flow).summary).toContain("So111");
    expect(flowCardDetails(flow).actions[0].targets[0].symbol).toContain(
      "So111",
    );
  });
  it("requires the configured app origin and rejects private or invalid template payloads without database access", async () => {
    vi.stubEnv("APP_URL", "https://app.oskren.test");
    const database = vi.spyOn(pool, "query");
    const request = (body: unknown, origin = "https://app.oskren.test") =>
      new Request("https://app.oskren.test/api/rules/image", {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "X-Forwarded-For": "rule-card-invalid-test",
        },
        body: JSON.stringify(body),
      });
    expect(
      (
        await POST(
          request({ template: encodeRuleTemplate(exit) }, "https://other.test"),
        )
      ).status,
    ).toBe(403);
    expect((await POST(request({ template: "invalid" }))).status).toBe(400);
    expect((await POST(request({ template: "a".repeat(8193) }))).status).toBe(
      400,
    );
    expect(
      (
        await POST(
          request({ template: encodeRuleTemplate(exit), ownerId: "private" }),
        )
      ).status,
    ).toBe(400);
    const privatePayload = Buffer.from(
      JSON.stringify({ ...exit, walletAddress: "private-wallet" }),
    ).toString("base64url");
    expect((await POST(request({ template: privatePayload }))).status).toBe(
      400,
    );
    expect(database).not.toHaveBeenCalled();
  });

  it("rejects oversized streamed JSON before parsing", async () => {
    vi.stubEnv("APP_URL", "https://app.oskren.test");
    const request = new Request("https://app.oskren.test/api/rules/image", {
      method: "POST",
      headers: {
        Origin: "https://app.oskren.test",
        "Content-Type": "application/json",
        "X-Forwarded-For": "rule-card-size-test",
      },
      body: JSON.stringify({ template: "x".repeat(17000) }),
    });
    expect((await POST(request)).status).toBe(413);
  });
});
