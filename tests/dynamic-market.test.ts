import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bs58 from "bs58";
import { createDemoState, type Asset } from "../src/core";
const mints = Array.from({ length: 101 }, (_, index) =>
  bs58.encode(new Uint8Array(32).fill(index + 1)),
);
const asset = (mint: string): Asset => ({
  id: `solana:${mint}`,
  mint,
  name: "Verified token",
  symbol: "TOKEN",
  decimals: 6,
  canSell: true,
});
let market: typeof import("../src/server/market");
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("COINGECKO_API_KEY", "test-private-key");
  vi.stubEnv("COINGECKO_API_BASE_URL", "https://pro-api.coingecko.com/api/v3");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/simple/price"))
        return Response.json({
          bitcoin: { usd: 100, last_updated_at: Math.floor(Date.now() / 1000) },
        });
      const addresses = path.split("/token_price/")[1].split(",");
      return Response.json(
        {
          data: {
            type: "simple_token_price",
            attributes: {
              token_prices: Object.fromEntries(
                addresses.map((mint) => [mint, "1.25"]),
              ),
            },
          },
        },
        { headers: { date: new Date().toUTCString() } },
      );
    }),
  );
  market = await import("../src/server/market");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe("dynamic shared market observations", () => {
  it("collects selected tokens beyond the first500live sessions without trusting malformed identities", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: Array.from({ length: 500 }, (_, index) => ({
          id: String(index).padStart(4, "0"),
          assets:
            index === 0
              ? [asset(mints[0]), { ...asset(mints[1]), id: "spoof" }]
              : [],
        })),
      })
      .mockResolvedValueOnce({
        rows: [{ id: "0500", assets: [asset(mints[1])] }],
      });
    expect(await market.collectLiveTokenMints({ query } as never)).toEqual([
      mints[0],
      mints[1],
    ]);
    expect(query.mock.calls[1][1]).toEqual(["0499"]);
    expect(query.mock.calls[0][0]).toContain("expires_at>now()");
  });
  it("batches more than100selectedmints and retains quote observation provenance", async () => {
    const prices = await market.fetchCoinGeckoPrices(mints);
    expect(
      Object.keys(prices).filter((id) => id.startsWith("solana:")),
    ).toHaveLength(101);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).includes("token_price")),
    ).toHaveLength(2);
    expect(prices[`solana:${mints[0]}`]).toMatchObject({
      priceUsd: "1.25",
      source: "coingecko",
    });
    expect(
      Date.now() - Date.parse(prices[`solana:${mints[0]}`].observedAt!),
    ).toBeGreaterThanOrEqual(30000);
  });
  it("isolates unavailable dynamic batches without relabeling old observations fresh or losing seed quotes", async () => {
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (String(url).includes("token_price")) throw Error("provider-secret");
      return Response.json({
        bitcoin: { usd: 100, last_updated_at: Math.floor(Date.now() / 1000) },
      });
    });
    const prices = await market.fetchCoinGeckoPrices([mints[0]]);
    expect(prices.bitcoin.priceUsd).toBe("100");
    expect(prices[`solana:${mints[0]}`]).toBeUndefined();
  });
  it("overlays only the workspace's catalog assets, including dynamic observations", async () => {
    const state = createDemoState("overlay");
    state.assets.push(asset(mints[0]));
    const value = {
      assetId: `solana:${mints[0]}`,
      priceUsd: "1.25",
      source: "coingecko",
      observedAt: new Date().toISOString(),
      fetchedAt: new Date().toISOString(),
    };
    const { overlayMarketSnapshot } =
      await import("../src/server/market-snapshot");
    const query = vi.fn(async () => ({
      rows: [
        {
          market_prices: {
            [value.assetId]: value,
            [`solana:${mints[1]}`]: { ...value, assetId: `solana:${mints[1]}` },
          },
          market_fetched_at: new Date(),
          market_error: null,
        },
      ],
    }));
    await overlayMarketSnapshot(state, { query } as never);
    expect(state.prices[value.assetId]).toEqual(value);
    expect(state.prices[`solana:${mints[1]}`]).toBeUndefined();
  });
});
