import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bs58 from "bs58";
import { ASSETS } from "../src/core/registry";
import type { Asset } from "../src/core/types";
const mint = bs58.encode(new Uint8Array(32).fill(42));
const mint2 = bs58.encode(new Uint8Array(32).fill(43));
const metadata = (address = mint) => ({
  id: `solana_${address}`,
  type: "token",
  attributes: {
    address,
    name: "New Solana Token",
    symbol: "NEW",
    decimals: 6,
    image_url: "https://assets.geckoterminal.com/token.png",
    coingecko_coin_id: "new-token",
  },
});
const pool = (index = 0) => ({
  id: `solana_pool${index}`,
  type: "pool",
  attributes: {
    base_token_price_usd: "0.125",
    market_cap_usd: null,
    fdv_usd: "99999999",
    volume_usd: { h24: "99999" },
    price_change_percentage: { h24: "7" },
  },
  relationships: {
    base_token: { data: { id: `solana_${mint}` } },
    quote_token: { data: { id: `solana_${mint2}` } },
  },
});
const poolResponse = (count = 1) => ({
  data: Array.from({ length: count }, (_, index) => pool(index)),
  included: [metadata(), metadata(mint2)],
});
const quoteResponse = () => ({
  data: {
    type: "simple_token_price",
    attributes: {
      token_prices: { [mint]: "0.125", [mint2]: "0.25" },
      market_cap_usd: { [mint]: null },
      h24_volume_usd: { [mint]: "123" },
      h24_price_change_percentage: { [mint]: "-2.5" },
      last_trade_timestamp: { [mint]: "1" },
    },
  },
});
let search: typeof import("../src/server/token-search").searchTokens;
let api: typeof import("../src/server/solana-data");
function response(
  body: unknown,
  headers: Record<string, string> = { date: new Date().toUTCString() },
) {
  return Response.json(body, { headers });
}
beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("COINGECKO_API_KEY", "test-private-key");
  vi.stubEnv("COINGECKO_API_BASE_URL", "https://pro-api.coingecko.com/api/v3");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) =>
      String(url).includes("/token_price/")
        ? response(quoteResponse())
        : String(url).includes("/info")
          ? response({ data: metadata() })
          : response(poolResponse()),
    ),
  );
  api = await import("../src/server/solana-data");
  search = (await import("../src/server/token-search")).searchTokens;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("broad Solana discovery", () => {
  it("finds canonical mints beyond seeded assets using real Solana pool metadata", async () => {
    const result = await search({ q: "new" });
    expect(result.defaultView).toBe("search");
    expect(result.source).toBe("coingecko");
    expect(result.tokens[0]).toMatchObject({
      id: `solana:${mint}`,
      mint,
      name: "New Solana Token",
      network: "solana",
      imageUrl: "https://assets.geckoterminal.com/token.png",
      priceUsd: 0.125,
      volume24hUsd: 123,
      change24hPercent: -2.5,
      canSelect: true,
    });
    expect(result.tokens[0].marketCapUsd).toBeUndefined(); // FDV is never a substitute.
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(new URL(String(url)).pathname).toBe("/api/v3/onchain/search/pools");
    expect(new URL(String(url)).searchParams.get("network")).toBe("solana");
    expect(new URL(String(url)).searchParams.get("query")).toBe("new");
    expect(options).toMatchObject({
      redirect: "error",
      headers: { "x-cg-pro-api-key": "test-private-key" },
    });
  });
  it("filters unrelated pool quotes and prioritizes exact symbol matches", async () => {
    const body = poolResponse();
    body.included[0].attributes.name = "Raydium";
    body.included[0].attributes.symbol = "RAY";
    body.included[1].attributes.name = "USD Coin";
    body.included[1].attributes.symbol = "USDC";
    vi.mocked(fetch).mockResolvedValueOnce(response(body));
    expect(
      (await search({ q: "ray" })).tokens.map((token) => token.symbol),
    ).toEqual(["RAY"]);
    const ranked = poolResponse();
    ranked.included[0].attributes.name = "Hooray";
    ranked.included[0].attributes.symbol = "OTHER";
    ranked.included[1].attributes.name = "Raydium";
    ranked.included[1].attributes.symbol = "RAY";
    vi.mocked(fetch).mockResolvedValueOnce(response(ranked));
    expect(
      (await search({ q: "raydium" })).tokens.map((token) => token.symbol),
    ).toEqual(["RAY"]);
  });
  it("returns actual trending candidates rather than a fixed default registry", async () => {
    const result = await search({});
    expect(result.defaultView).toBe("market");
    expect(result.tokens[0].mint).toBe(mint);
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain(
      "/networks/solana/trending_pools",
    );
  });
  it("supports pagination, deduplicates pool tokens and keeps query caches separate", async () => {
    vi.mocked(fetch).mockImplementation(async (url) =>
      response(
        String(url).includes("token_price")
          ? quoteResponse()
          : poolResponse(20),
      ),
    );
    const result = await search({ q: "new", page: 1 });
    expect(result.hasMore).toBe(true);
    expect(result.tokens).toHaveLength(2);
    await search({ q: "new", page: 2 });
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(
          ([url]) => new URL(String(url)).searchParams.get("page") === "2",
        ),
    ).toBe(true);
  });
  it("resolves an exact mint without trusting a symbol or foreign-chain result", async () => {
    const result = await search({ q: mint });
    expect(result.tokens).toHaveLength(1);
    expect(result.tokens[0].mint).toBe(mint);
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain(
      `/tokens/${mint}/info`,
    );
    expect(
      api.canonicalAssetId(ASSETS.find((asset) => asset.id === "bonk")!.mint!),
    ).toBe("bonk");
  });
  it("ignores foreign-network, mismatched and malformed provider identities", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      response({
        data: [pool(), { ...pool(2), id: "eth_pool" }],
        included: [
          { ...metadata(), id: `solana_${mint2}` },
          { ...metadata(mint2), id: `eth_${mint2}` },
        ],
      }),
    );
    expect((await search({ q: "new" })).tokens).toEqual([]);
  });
  it("validates query and mint limits before contacting upstream", async () => {
    await expect(search({ q: "x".repeat(129) })).rejects.toThrow();
    await expect(search({ page: 11 })).rejects.toThrow();
    await expect(search({ purpose: "arbitrary" })).rejects.toThrow();
    await expect(api.getSolanaToken("not-a-mint")).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      api.fetchSolanaTokenPrices(
        Array(101)
          .fill(mint)
          .map((_, i) => bs58.encode(new Uint8Array(32).fill(i))),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    "http://pro-api.coingecko.com/api/v3",
    "https://evil.test/api/v3",
    "https://pro-api.coingecko.com:444/api/v3",
    "https://name:password@pro-api.coingecko.com/api/v3",
    "https://pro-api.coingecko.com/api/v3?secret=x",
  ])("rejects untrusted API configuration %s", async (base) => {
    vi.stubEnv("COINGECKO_API_BASE_URL", base);
    await expect(search({ q: "new" })).rejects.toMatchObject({ status: 503 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("coalesces requests and does not renew fetched timestamps when cached", async () => {
    const first = await Promise.all([
      search({ q: "new" }),
      search({ q: "new" }),
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(first[0].fetchedAt).toBe(first[1].fetchedAt);
    await search({ q: "new" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("redacts provider errors and does not silently invent default tokens", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("test-private-key"));
    await expect(search({})).rejects.toMatchObject({
      status: 503,
      message: "Solana token data is unavailable. Please try again shortly.",
    });
    expect((await search({})).tokens).toHaveLength(2);
  });
});
describe("wallet-owned defaults", () => {
  const owned: Asset = {
    id: `solana:${mint}`,
    mint,
    name: "Verified owned token",
    symbol: "OWN",
    decimals: 6,
    canSell: true,
  };
  it("defaults to actual positive owned balances with live quote metrics", async () => {
    const result = await search(
      {},
      {
        ownedAssets: [owned, { ...owned, id: "zero" }],
        balances: { [owned.id]: "1234567", zero: "0" },
      },
    );
    expect(result.defaultView).toBe("wallet");
    expect(result.tokens).toHaveLength(1);
    expect(result.tokens[0]).toMatchObject({
      id: owned.id,
      balanceAtomic: "1234567",
      owned: true,
      priceUsd: 0.125,
    });
    expect(
      vi
        .mocked(fetch)
        .mock.calls.every(([url]) => String(url).includes("token_price")),
    ).toBe(true);
  });
  it("retains owned identities and balances when pricing fails and never falls back to fake holdings", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("private failure"));
    const result = await search(
      {},
      { ownedAssets: [owned], balances: { [owned.id]: "42" } },
    );
    expect(result.defaultView).toBe("wallet");
    expect(result.tokens[0]).toMatchObject({
      id: owned.id,
      balanceAtomic: "42",
    });
    expect(result.tokens[0].priceUsd).toBeUndefined();
    expect(result.dataError).toBeTruthy();
  });
});
it("paginates genuine owned holdings rather than hiding those after the first100", async () => {
  const assets = Array.from({ length: 101 }, (_, index) => {
    const mint = bs58.encode(new Uint8Array(32).fill(index + 1));
    return {
      id: `solana:${mint}`,
      mint,
      name: "Owned",
      symbol: "OWN",
      decimals: 6,
      canSell: true,
    };
  });
  const context = {
    ownedAssets: assets,
    balances: Object.fromEntries(assets.map((asset) => [asset.id, "1"])),
  };
  const first = await search({ page: 1 }, context),
    second = await search({ page: 2 }, context);
  expect(first.tokens).toHaveLength(100);
  expect(first.hasMore).toBe(true);
  expect(second.tokens).toHaveLength(1);
  expect(second.hasMore).toBe(false);
  expect(second.tokens[0].id).toBe(assets[100].id);
});

describe("current quote observation freshness", () => {
  it("uses bounded Date/Age response-as-of semantics rather than stale trade time", async () => {
    const now = Date.now();
    vi.mocked(fetch).mockResolvedValueOnce(
      response(quoteResponse(), {
        date: new Date(now).toUTCString(),
        age: "20",
      }),
    );
    const prices = await api.fetchSolanaTokenPrices([mint]);
    const value = prices[`solana:${mint}`];
    expect(value.priceUsd).toBe("0.125");
    expect(value.observedAt).not.toBeNull();
    const age = Date.parse(value.fetchedAt) - Date.parse(value.observedAt!);
    expect(age).toBeGreaterThanOrEqual(50000);
    expect(age).toBeLessThan(52000);
  });
  it.each([
    {},
    { date: "invalid" },
    { date: new Date(Date.now() + 60000).toUTCString() },
    { date: new Date().toUTCString(), age: "-1" },
    { date: new Date().toUTCString(), age: "121" },
  ])(
    "never fabricates an observation when HTTP freshness is unproven %j",
    async (headers) => {
      vi.mocked(fetch).mockResolvedValueOnce(
        response(quoteResponse(), headers as Record<string, string>),
      );
      const prices = await api.fetchSolanaTokenPrices([mint]);
      expect(prices[`solana:${mint}`].observedAt).toBeNull();
    },
  );
  it("preserves stale response age and skips absent or invalid quotes", async () => {
    const body = quoteResponse();
    body.data.attributes.token_prices[mint2] = "-1";
    vi.mocked(fetch).mockResolvedValueOnce(
      response(body, { date: new Date(Date.now() - 180000).toUTCString() }),
    );
    const prices = await api.fetchSolanaTokenPrices([mint, mint2]);
    expect(Object.keys(prices)).toEqual([`solana:${mint}`]);
    expect(
      Date.now() - Date.parse(prices[`solana:${mint}`].observedAt!),
    ).toBeGreaterThan(200000);
  });
});

describe("RPC-only discovery when provider metadata is missing", () => {
  it("returns a verified arbitrary public mint without fabricating a token name or price", async () => {
    const catalog = await import("../src/server/token-catalog");
    const verify = vi.spyOn(catalog, "readMintIdentity").mockResolvedValue({
      mint,
      decimals: 6,
      tokenProgram: catalog.SPL_TOKEN_PROGRAM,
      tokenExtensions: [],
      verifiedAt: new Date().toISOString(),
    });
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("not found", { status: 404 }),
    );
    const result = await search({ q: mint, purpose: "trade" });
    expect(verify).toHaveBeenCalledWith(mint);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.tokens[0]).toMatchObject({
      id: `solana:${mint}`,
      mint,
      metadataSource: "solana",
      decimals: 6,
      canSelect: true,
    });
    expect(result.tokens[0].priceUsd).toBeUndefined();
    expect(result.tokens[0].imageUrl).toBeUndefined();
    expect(result.dataError).toContain("verified on Solana");
  });
  it("does not turn a nonmint RPC refusal into a selectable search result", async () => {
    const catalog = await import("../src/server/token-catalog");
    vi.spyOn(catalog, "readMintIdentity").mockRejectedValue(
      Object.assign(new Error("Not a mint"), { status: 409 }),
    );
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("not found", { status: 404 }),
    );
    await expect(search({ q: mint })).rejects.toMatchObject({ status: 409 });
  });
  it("makes a verified Token2022 mint display-only for trade selection", async () => {
    const catalog = await import("../src/server/token-catalog");
    vi.spyOn(catalog, "readMintIdentity").mockResolvedValue({
      mint,
      decimals: 6,
      tokenProgram: catalog.TOKEN_2022_PROGRAM,
      tokenExtensions: [],
      verifiedAt: new Date().toISOString(),
    });
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("not found", { status: 404 }),
    );
    expect(
      (await search({ q: mint, purpose: "trade" })).tokens[0].canSelect,
    ).toBe(false);
  });
});

it("marks frozen owned tokens view-only for trading while allowing signals", async () => {
  const asset: Asset = {
    id: `solana:${mint}`,
    mint,
    name: "Owned",
    symbol: "OWN",
    decimals: 6,
    canSell: true,
  };
  const context = {
    ownedAssets: [asset],
    balances: { [asset.id]: "1" },
    tokenRestrictions: { [asset.id]: "This token account is frozen." },
  };
  expect(
    (await search({ purpose: "trade" }, context)).tokens[0].canSelect,
  ).toBe(false);
  expect(
    (await search({ purpose: "signal" }, context)).tokens[0].canSelect,
  ).toBe(true);
});

describe("mint-based identity and contextual token roles", () => {
  const wsol = "So11111111111111111111111111111111111111112";
  const sol = ASSETS.find((asset) => asset.id === "solana")!;
  const usdc = ASSETS.find((asset) => asset.id === "usd-coin")!;
  it("puts native SOL and canonical WSOL ahead of same-name clones without copying their prices", async () => {
    const body = poolResponse();
    for (const entry of body.included) {
      entry.attributes.name = "Solana";
      entry.attributes.symbol = "SOL";
    }
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes("/token_price/")
        ? response(quoteResponse())
        : String(url).includes("/info")
          ? response({ data: metadata(wsol) })
          : response(body),
    );
    const at = new Date().toISOString();
    const result = await search(
      { q: "sol", purpose: "buy" },
      {
        knownAssets: ASSETS,
        prices: {
          solana: {
            assetId: "solana",
            priceUsd: "200",
            observedAt: at,
            fetchedAt: at,
            source: "coingecko",
          },
        },
      },
    );
    expect(result.tokens.slice(0, 2).map((token) => token.identity)).toEqual([
      "native-sol",
      "wrapped-sol",
    ]);
    expect(result.tokens[0]).toMatchObject({
      id: "solana",
      mint: null,
      name: "Solana",
      symbol: "SOL",
      priceUsd: 200,
      canSelect: false,
      selectionHint: "Kept for network fees",
    });
    expect(result.tokens[1]).toMatchObject({
      mint: wsol,
      name: "Wrapped SOL",
      symbol: "WSOL",
    });
    for (const token of result.tokens.filter(
      (token) => token.mint === mint || token.mint === mint2,
    )) {
      expect(token.identity).toBeUndefined();
      expect(token.priceUsd).not.toBe(200);
    }
    expect(result.tokens.map((token) => token.mint)).toContain(mint);
    expect(result.tokens.map((token) => token.mint)).toContain(mint2);
  });
  it.each([
    ["buy", "Used to pay for buys"],
    ["sell", "You receive USDC"],
    ["trade", "Used to pay for buys"],
  ] as const)(
    "explains canonical USDC in %s without disabling a lookalike by symbol",
    async (purpose, hint) => {
      vi.mocked(fetch).mockImplementation(async (url) =>
        String(url).includes("/info")
          ? response({ data: metadata(usdc.mint!) })
          : response(quoteResponse()),
      );
      const result = await search(
        { q: usdc.mint!, purpose },
        { knownAssets: ASSETS },
      );
      expect(result.tokens[0]).toMatchObject({
        id: "usd-coin",
        mint: usdc.mint,
        identity: "known-mint",
        canSelect: false,
        selectionHint: hint,
      });
      expect(
        (await search({ q: usdc.mint!, purpose: "signal" })).tokens[0]
          .canSelect,
      ).toBe(true);
    },
  );
  it("retains honest SOL/USDC role rows and supplies actual market targets when Buy has no eligible holdings", async () => {
    const result = await search(
      { purpose: "buy" },
      {
        ownedAssets: [sol, usdc],
        knownAssets: ASSETS,
        balances: { solana: "1000000000", "usd-coin": "1000000" },
      },
    );
    expect(result.defaultView).toBe("market");
    expect(result.tokens.find((token) => token.id === "solana")).toMatchObject({
      owned: true,
      balanceAtomic: "1000000000",
      canSelect: false,
      selectionHint: "Kept for network fees",
    });
    expect(
      result.tokens.find((token) => token.id === "usd-coin"),
    ).toMatchObject({
      owned: true,
      canSelect: false,
      selectionHint: "Used to pay for buys",
    });
    const actionable = result.tokens.filter((token) => token.canSelect);
    expect(actionable.length).toBeGreaterThan(0);
    expect(
      actionable.every(
        (token) => !token.owned && token.balanceAtomic === undefined,
      ),
    ).toBe(true);
  });
  it("prioritizes eligible positive Sell holdings and explains Token2022/frozen restrictions in searches", async () => {
    const asset: Asset = {
      id: `solana:${mint}`,
      mint,
      name: "New Solana Token",
      symbol: "NEW",
      decimals: 6,
      canSell: true,
    };
    const sell = await search(
      { purpose: "sell" },
      {
        ownedAssets: [sol, usdc, asset],
        knownAssets: [sol, usdc, asset],
        balances: { solana: "1", "usd-coin": "1", [asset.id]: "2" },
      },
    );
    expect(sell.tokens[0]).toMatchObject({
      id: asset.id,
      canSelect: true,
      owned: true,
    });
    expect(sell.tokens).toHaveLength(3);
    const frozen = await search(
      { q: "new", purpose: "sell" },
      {
        knownAssets: [asset],
        tokenRestrictions: {
          [asset.id]: "This wallet has frozen token accounts.",
        },
      },
    );
    expect(frozen.tokens.find((token) => token.id === asset.id)).toMatchObject({
      canSelect: false,
      selectionHint: "Frozen in this wallet",
    });
    const extended = await search(
      { q: "new", purpose: "buy" },
      {
        knownAssets: [
          {
            ...asset,
            canSell: false,
            tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
          },
        ],
      },
    );
    expect(
      extended.tokens.find((token) => token.id === asset.id),
    ).toMatchObject({
      canSelect: false,
      selectionHint: "Token-2022 is not supported",
    });
  });
  it("ranks relevant owned identities ahead of unrelated candidates without trusting duplicate symbols", async () => {
    const own: Asset = {
      id: `solana:${mint2}`,
      mint: mint2,
      name: "New Solana Token",
      symbol: "NEW",
      decimals: 6,
      canSell: true,
    };
    const result = await search(
      { q: "new", purpose: "buy" },
      { ownedAssets: [own], knownAssets: [own], balances: { [own.id]: "10" } },
    );
    expect(result.tokens[0]).toMatchObject({
      id: own.id,
      owned: true,
      balanceAtomic: "10",
    });
    expect(result.tokens).toHaveLength(2);
  });
});

it.each(["stale", "missing", "future", "old-fetch"])(
  "never replaces an unavailable native SOL quote with a clone price (%s)",
  async (mode) => {
    const body = poolResponse();
    body.included.forEach((token) => {
      token.attributes.name = "Solana";
      token.attributes.symbol = "SOL";
    });
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).includes("/info")
        ? response({
            data: metadata("So11111111111111111111111111111111111111112"),
          })
        : String(url).includes("token_price")
          ? response(quoteResponse())
          : response(body),
    );
    const now = new Date().toISOString();
    const observedAt =
      mode === "stale"
        ? new Date(Date.now() - 180000).toISOString()
        : mode === "missing"
          ? null
          : mode === "future"
            ? new Date(Date.now() + 60000).toISOString()
            : now;
    const fetchedAt =
      mode === "old-fetch" ? new Date(Date.now() - 180000).toISOString() : now;
    const result = await search(
      { q: "sol", purpose: "buy" },
      {
        prices: {
          solana: {
            assetId: "solana",
            priceUsd: "999",
            source: "coingecko",
            observedAt,
            fetchedAt,
          },
        },
      },
    );
    const native = result.tokens.find((token) => token.id === "solana")!;
    expect(native.priceUsd).toBeUndefined();
    expect(native.observedAt).toBeUndefined();
    expect(native).toMatchObject({
      mint: null,
      selectionHint: "Kept for network fees",
    });
    expect(
      result.tokens.some(
        (token) => token.mint === mint && token.priceUsd === 0.125,
      ),
    ).toBe(true);
  },
);

it("keeps a100noneligible-owned Buy default bounded and honestly identifies market rows", async () => {
  const unsupported: Asset[] = Array.from({ length: 98 }, (_, i) => {
    const mint = bs58.encode(new Uint8Array(32).fill(i + 100));
    return {
      id: `solana:${mint}`,
      mint,
      name: "Unsupported owned",
      symbol: "OWN",
      decimals: 6,
      canSell: false,
      tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    };
  });
  const owned = [
    ASSETS.find((asset) => asset.id === "solana")!,
    ASSETS.find((asset) => asset.id === "usd-coin")!,
    ...unsupported,
  ];
  const context = {
    ownedAssets: owned,
    knownAssets: owned,
    balances: Object.fromEntries(owned.map((asset) => [asset.id, "1"])),
  };
  const first = await search({ purpose: "buy" }, context);
  expect(first.tokens.length).toBeLessThanOrEqual(100);
  expect(first).toMatchObject({
    defaultView: "market",
    includesMarketResults: true,
  });
  expect(
    first.tokens
      .filter((token) => token.owned)
      .map((token) => token.id)
      .sort(),
  ).toEqual(["solana", "usd-coin"]);
  expect(
    first.tokens.some(
      (token) =>
        token.canSelect && !token.owned && token.balanceAtomic === undefined,
    ),
  ).toBe(true);
  const second = await search({ purpose: "buy", page: 2 }, context);
  expect(second.tokens.every((token) => !token.owned)).toBe(true);
  // Every omitted unsupported holding remains reachable by its exact mint; its restriction is preserved.
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).includes("/info")
      ? response({ data: metadata(unsupported[0].mint!) })
      : response(quoteResponse()),
  );
  const exact = await search(
    { purpose: "buy", q: unsupported[0].mint! },
    context,
  );
  expect(exact.tokens[0]).toMatchObject({
    mint: unsupported[0].mint,
    owned: true,
    balanceAtomic: "1",
    canSelect: false,
    selectionHint: "Token-2022 is not supported",
  });
});

it("ranks liquid partial matches above thin prefix noise, retaining exact matches and canonical identity", async () => {
  const body = poolResponse();
  body.included[0].attributes.name = "USDC-TRC20";
  body.included[0].attributes.symbol = "USDC-TRC20";
  body.included[1].attributes.name = "syrupUSDC";
  body.included[1].attributes.symbol = "syrupUSDC";
  const base = quoteResponse();
  const quotes = {
    data: {
      ...base.data,
      attributes: {
        ...base.data.attributes,
        total_reserve_in_usd: { [mint]: "10", [mint2]: "1000000" },
      },
    },
  };
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).includes("token_price")
      ? response(quotes)
      : String(url).includes("/info")
        ? response({
            data: metadata(
              ASSETS.find((asset) => asset.id === "usd-coin")!.mint!,
            ),
          })
        : response(body),
  );
  const result = await search({ q: "usdc", purpose: "buy" });
  expect(result.tokens.map((token) => token.id)).toEqual([
    "usd-coin",
    `solana:${mint2}`,
    `solana:${mint}`,
  ]);
  // An exact ticker still beats a more liquid partial match; neither acquires canonical identity.
  const exactBody = poolResponse();
  exactBody.included[0].attributes.name = "USDC";
  exactBody.included[0].attributes.symbol = "USDC";
  exactBody.included[1].attributes.name = "syrupUSDC";
  exactBody.included[1].attributes.symbol = "syrupUSDC";
  vi.mocked(fetch).mockImplementation(async (url) =>
    String(url).includes("token_price")
      ? response(quotes)
      : String(url).includes("/info")
        ? response({
            data: metadata(
              ASSETS.find((asset) => asset.id === "usd-coin")!.mint!,
            ),
          })
        : response(exactBody),
  );
  const exact = await search({ q: "USDC", purpose: "buy" });
  expect(exact.tokens.map((token) => token.id)).toEqual([
    "usd-coin",
    `solana:${mint}`,
    `solana:${mint2}`,
  ]);
  expect(
    exact.tokens
      .filter((token) => token.id !== "usd-coin")
      .every((token) => token.identity === undefined),
  ).toBe(true);
});
