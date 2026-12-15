import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ASSETS } from "../src/core/registry";
import {
  tradeAssetDisplay,
  WRAPPED_SOL_MINT,
} from "../src/client/asset-display";
import type { TokenSearchResult } from "../src/client/token-search-types";
import {
  requestTokenSearch,
  TokenPicker,
  tokenCanBeSelected,
  tokenImageSource,
  TokenMintAddress,
  tokenSelectionHint,
  tokenQuoteIsFresh,
  tokenIdentityNote,
} from "../src/components/token-picker";

afterEach(() => vi.unstubAllGlobals());

const bonk = ASSETS.find((asset) => asset.id === "bonk")!;
const token: TokenSearchResult = {
  id: bonk.id,
  name: bonk.name,
  symbol: bonk.symbol,
  mint: bonk.mint,
  network: "solana",
  canSelect: true,
  priceUsd: 0.00001,
};
const response = {
  tokens: [token],
  source: "coingecko",
  fetchedAt: "2026-12-06T12:00:00Z",
  hasMore: false,
  defaultView: "search",
};

describe("token picker search boundary", () => {
  it("searches the same-origin API by query and purpose without sending wallet balances", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(response));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    await expect(
      requestTokenSearch(`  ${bonk.mint}  `, "trade", controller.signal),
    ).resolves.toEqual(response);
    const [path, options] = fetchMock.mock.calls[0];
    const url = new URL(path, "https://app.oskren.space");
    expect(url.pathname).toBe("/api/tokens/search");
    expect([...url.searchParams.keys()]).toEqual(["q", "purpose"]);
    expect(url.searchParams.get("q")).toBe(bonk.mint);
    expect(url.searchParams.get("purpose")).toBe("trade");
    expect(options).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    });
    expect(options.body).toBeUndefined();
  });

  it("does not display private server error payloads or substitute local search results after failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ error: "private-provider-key" }, { status: 503 }),
        ),
    );
    await expect(
      requestTokenSearch("bonk", "signal", new AbortController().signal),
    ).rejects.toThrow("Token data is unavailable. Try again.");
  });

  it.each([
    null,
    { ...response, tokens: {} },
    { ...response, source: "sample" },
    { ...response, fetchedAt: "not-a-time" },
    { ...response, includesMarketResults: "yes" },
    { ...response, tokens: [{ ...token, canSelect: "yes" }] },
    { ...response, tokens: [{ ...token, network: "unknown" }] },
  ])(
    "rejects malformed search responses rather than manufacturing data",
    async (body) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
      await expect(
        requestTokenSearch("", "signal", new AbortController().signal),
      ).rejects.toThrow("Invalid token response.");
    },
  );

  it("passes cancellation through to a pending request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_path, options: RequestInit) =>
          new Promise((_resolve, reject) => {
            options.signal!.addEventListener(
              "abort",
              () => reject(options.signal!.reason),
              { once: true },
            );
          }),
      ),
    );
    const controller = new AbortController();
    const pending = requestTokenSearch("bonk", "trade", controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("token eligibility and artwork", () => {
  it("binds existing selection to identity and allows only canonical external Solana mint registration", () => {
    expect(tokenCanBeSelected(token, ASSETS, "trade")).toBe(true);
    const external = { ...token, id: `solana:${bonk.mint}` };
    expect(tokenCanBeSelected(external, [], "trade")).toBe(true);
    expect(tokenCanBeSelected({ ...external, mint: "111" }, [], "trade")).toBe(
      false,
    );
    expect(
      tokenCanBeSelected({ ...external, id: "arbitrary-token" }, [], "trade"),
    ).toBe(false);
    expect(
      tokenCanBeSelected({ ...external, network: "bitcoin" }, [], "signal"),
    ).toBe(false);
    expect(
      tokenCanBeSelected({ ...external, canSelect: false }, [], "trade"),
    ).toBe(false);

    expect(
      tokenCanBeSelected({ ...token, id: "unregistered" }, ASSETS, "trade"),
    ).toBe(false);
    expect(
      tokenCanBeSelected({ ...token, mint: "another-mint" }, ASSETS, "trade"),
    ).toBe(false);
    expect(
      tokenCanBeSelected({ ...token, network: "bitcoin" }, ASSETS, "trade"),
    ).toBe(false);
    expect(
      tokenCanBeSelected({ ...token, canSelect: false }, ASSETS, "signal"),
    ).toBe(false);
    const bitcoin: TokenSearchResult = {
      ...token,
      id: "bitcoin",
      mint: null,
      network: "bitcoin",
    };
    expect(tokenCanBeSelected(bitcoin, ASSETS, "signal")).toBe(true);
    expect(tokenCanBeSelected(bitcoin, ASSETS, "trade")).toBe(false);
  });

  it("distinguishes same-name SOL contracts without a safety or scam claim", () => {
    expect(
      tokenIdentityNote({
        ...token,
        id: "solana",
        name: "Solana",
        symbol: "SOL",
        mint: null,
      }),
    ).toBeUndefined();
    expect(
      tokenIdentityNote({
        ...token,
        id: "solana:So11111111111111111111111111111111111111112",
        name: "Solana",
        symbol: "SOL",
        mint: "So11111111111111111111111111111111111111112",
      }),
    ).toBeUndefined();
    expect(tokenIdentityNote({ ...token, name: "Solana", symbol: "SOL" })).toBe(
      "Different mint from SOL",
    );
    expect(tokenIdentityNote({ ...token, name: "SOL", symbol: "Solana" })).toBe(
      "Different mint from SOL",
    );
    expect(
      tokenIdentityNote({ ...token, name: "Wrapped SOL", symbol: "WSOL" }),
    ).toBe("Different mint from SOL");
    expect(tokenIdentityNote(token)).toBeUndefined();
  });

  it("accepts provider image hosts but never inline markup or unrelated tracking URLs", () => {
    expect(tokenImageSource(bonk.imageUrl)).toBe(bonk.imageUrl);
    expect(tokenImageSource("https://assets.geckoterminal.com/token.png")).toBe(
      "https://assets.geckoterminal.com/token.png",
    );
    for (const value of [
      "data:image/svg+xml,<svg onload='alert(1)'/>",
      "javascript:alert(1)",
      "https://tracking.example/token.png",
      "http://coin-images.coingecko.com/token.png",
      "https://user:password@coin-images.coingecko.com/token.png",
    ])
      expect(tokenImageSource(value)).toBeUndefined();
  });
});

describe("token quote display freshness", () => {
  const now = Date.parse("2026-12-07T00:00:00Z"),
    recent = new Date(now - 1000).toISOString(),
    old = new Date(now - 180000).toISOString();
  it("does not freshen old native or wrapped quotes from a newly fetched result list", () => {
    expect(
      tokenQuoteIsFresh(
        { ...token, observedAt: old, fetchedAt: old },
        recent,
        now,
      ),
    ).toBe(false);
    expect(
      tokenQuoteIsFresh(
        { ...token, observedAt: null, fetchedAt: recent },
        recent,
        now,
      ),
    ).toBe(false);
    expect(
      tokenQuoteIsFresh(
        { ...token, observedAt: recent, fetchedAt: old },
        recent,
        now,
      ),
    ).toBe(false);
    expect(
      tokenQuoteIsFresh(
        { ...token, observedAt: recent, fetchedAt: recent },
        recent,
        now,
      ),
    ).toBe(true);
  });
  it("allows a current indicative response with no per-token timestamps but rejects stale or future responses", () => {
    expect(tokenQuoteIsFresh(token, recent, now)).toBe(true);
    expect(tokenQuoteIsFresh(token, old, now)).toBe(false);
    expect(
      tokenQuoteIsFresh(token, new Date(now + 10000).toISOString(), now),
    ).toBe(false);
  });
});

describe("token picker initial presentation", () => {
  const render = (walletBalances?: Record<string, string>) =>
    renderToStaticMarkup(
      createElement(TokenPicker, {
        label: "Buy token",
        value: "bonk",
        onChange: vi.fn(),
        purpose: "trade",
        assets: ASSETS,
        prices: {},
        walletBalances,
      }),
    );

  it("keeps the parent form to one compact token trigger and opens search separately", () => {
    const html = render();
    expect(html).toContain('aria-label="Buy token: BONK. Change token"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Bonk");
    expect(html.match(/<button/g)).toHaveLength(1);
    for (const hidden of [
      "Loading tokens…",
      "Name, symbol or mint",
      "token-picker-results",
      "Contract address",
      bonk.mint!,
    ])
      expect(html).not.toContain(hidden);
    expect(html).not.toContain("Balance ");
  });

  it("shows only positive supplied wallet balances, without zero or invalid Buy balance clutter", () => {
    expect(render({ bonk: "12345678" })).toContain("Balance 123.45678 BONK");
    expect(render({ bonk: "0" })).not.toContain("Balance ");
    expect(render({ bonk: "invalid" })).not.toContain("Balance ");
    expect(render({})).not.toContain("Balance ");
  });

  it("uses contextual funding, proceeds and native-fee explanations instead of generic trading bans", () => {
    expect(
      tokenSelectionHint({ ...token, id: "solana", mint: null }, "buy"),
    ).toBe("Kept for network fees");
    expect(tokenSelectionHint({ ...token, id: "usd-coin" }, "buy")).toBe(
      "Used to pay for buys",
    );
    expect(tokenSelectionHint({ ...token, id: "usd-coin" }, "sell")).toBe(
      "You receive USDC",
    );
    expect(
      tokenSelectionHint(
        { ...token, selectionHint: "Frozen in this wallet" },
        "sell",
      ),
    ).toBe("Frozen in this wallet");
    expect(tokenCanBeSelected(token, ASSETS, "buy")).toBe(true);
    expect(tokenCanBeSelected(token, ASSETS, "sell")).toBe(true);
  });
});

describe("complete token contract addresses", () => {
  it("renders the entire copyable mint with a separate real button and no shortened-address fiction", () => {
    const html = renderToStaticMarkup(
      createElement(TokenMintAddress, { mint: bonk.mint! }),
    );
    expect(html).toContain(`aria-label="Contract address ${bonk.mint}"`);
    expect(html).toContain(`aria-label="Copy contract address ${bonk.mint}"`);
    expect(html).toContain(`>${bonk.mint}</span>`);
    expect(html).not.toContain("…");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html.indexOf("</span>")).toBeLessThan(html.indexOf("<button"));
  });
  it("requests another page only explicitly and rejects invalid pagination locally", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ ...response, hasMore: true }));
    vi.stubGlobal("fetch", fetchMock);
    await requestTokenSearch("BONK", "trade", new AbortController().signal, 2);
    expect(
      new URL(
        fetchMock.mock.calls[0][0],
        "https://app.oskren.space",
      ).searchParams.get("page"),
    ).toBe("2");
    await expect(
      requestTokenSearch("BONK", "trade", new AbortController().signal, 11),
    ).rejects.toThrow("Invalid token page");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("SOL trade display without custody changes", () => {
  const wrapped = {
    ...bonk,
    id: `solana:${WRAPPED_SOL_MINT}`,
    mint: WRAPPED_SOL_MINT,
    name: "Wrapped SOL",
    symbol: "WSOL",
    decimals: 9,
  };
  it("uses familiar SOL labels for the exact wrapped mint only in trade contexts", () => {
    const display = tradeAssetDisplay(wrapped);
    expect(display.symbol).toBe("SOL");
    expect(display.name).toBe("Solana");
    expect(tradeAssetDisplay(wrapped, "signal").symbol).toBe("WSOL");
    expect(tradeAssetDisplay({ ...wrapped, mint: bonk.mint }).symbol).toBe(
      "WSOL",
    );
    expect(wrapped.symbol).toBe("WSOL");
    expect(wrapped.id).toBe(`solana:${WRAPPED_SOL_MINT}`);
  });
  it("shows only the supplied wrapped balance and explains separate native fee SOL", () => {
    const html = renderToStaticMarkup(
      createElement(TokenPicker, {
        label: "Sell token",
        value: wrapped.id,
        onChange: vi.fn(),
        purpose: "sell",
        assets: [...ASSETS, wrapped],
        prices: {},
        holdingsOnly: true,
        walletBalances: { solana: "9000000000", [wrapped.id]: "1000000000" },
      }),
    );
    expect(html).toContain('aria-label="Sell token: SOL. Change token"');
    expect(html).toContain("Available 1 SOL");
    expect(html).not.toContain("Available 10 SOL");
    expect(html).toContain("Native SOL for network fees is separate.");
  });
  it("does not count native holdings as wrapped tokens available to sell", () => {
    const html = renderToStaticMarkup(
      createElement(TokenPicker, {
        label: "Sell token",
        value: wrapped.id,
        onChange: vi.fn(),
        purpose: "sell",
        assets: [...ASSETS, wrapped],
        prices: {},
        holdingsOnly: true,
        walletBalances: { solana: "9000000000" },
      }),
    );
    expect(html).not.toContain("Available ");
  });
});
