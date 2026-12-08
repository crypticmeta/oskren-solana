import { afterEach, describe, expect, it, vi } from "vitest";
import {
  boundedInteger,
  canonicalOrigin,
  marketPollIntervalSeconds,
  observationMaxAgeSeconds,
  solanaRpcUrl,
} from "../src/server/config";
import { fetchCoinGeckoPrices } from "../src/server/market";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("backend configuration and provider boundaries", () => {
  it("uses an optional trimmed Helius key without letting reserved characters alter its endpoint", () => {
    vi.stubEnv("HELIUS_API_KEY", "  test-key&a=1/#?+  ");
    vi.stubEnv("SOLANA_RPC_URL", "https://custom-rpc.example");
    const url = new URL(solanaRpcUrl());
    expect(url.origin).toBe("https://mainnet.helius-rpc.com");
    expect(url.pathname).toBe("/");
    expect([...url.searchParams.entries()]).toEqual([
      ["api-key", "test-key&a=1/#?+"],
    ]);
    expect(url.hash).toBe("");
    expect(url.username).toBe("");
  });

  it("preserves a custom RPC when Helius is absent or blank, then falls back to public mainnet", () => {
    vi.stubEnv("SOLANA_RPC_URL", "https://custom-rpc.example/private");
    for (const key of [undefined, "", "   "]) {
      vi.stubEnv("HELIUS_API_KEY", key);
      expect(solanaRpcUrl()).toBe("https://custom-rpc.example/private");
    }
    vi.stubEnv("SOLANA_RPC_URL", undefined);
    expect(solanaRpcUrl()).toBe("https://api.mainnet-beta.solana.com");
  });

  it("uses APP_URL as the canonical origin and requires configuration in production", () => {
    vi.stubEnv("APP_URL", "https://exit.example");
    vi.stubEnv("APP_ORIGIN", "http://old-alias.example");
    expect(
      canonicalOrigin(new Request("https://forged.example/api/state")),
    ).toBe("https://exit.example");
    vi.stubEnv("APP_URL", undefined);
    vi.stubEnv("APP_ORIGIN", undefined);
    vi.stubEnv("NODE_ENV", "production");
    expect(() =>
      canonicalOrigin(new Request("https://forged.example/api/state")),
    ).toThrow("APP_URL");
  });

  it("rejects non-origin application URLs", () => {
    for (const value of [
      "ftp://exit.example",
      "https://user:password@exit.example",
      "https://exit.example/path",
      "https://exit.example/?query=1",
    ]) {
      vi.stubEnv("APP_URL", value);
      expect(() => canonicalOrigin()).toThrow();
    }
  });

  it("validates interval and freshness configuration without accepting NaN or infinity", () => {
    vi.stubEnv("MARKET_POLL_INTERVAL_SECONDS", "45");
    vi.stubEnv("MARKET_POLL_SECONDS", "90");
    expect(marketPollIntervalSeconds()).toBe(45);
    vi.stubEnv("MAX_OBSERVATION_AGE_SECONDS", "30");
    expect(observationMaxAgeSeconds()).toBe(30);
    for (const value of [
      "Infinity",
      "NaN",
      "-1",
      "0",
      "1.5",
      "999999999999999999999999999",
    ]) {
      vi.stubEnv("SAMPLE_INTERVAL", value);
      expect(() => boundedInteger("SAMPLE_INTERVAL", 60, 20, 3600)).toThrow();
    }
    vi.stubEnv("MAX_OBSERVATION_AGE_SECONDS", "121");
    expect(() => observationMaxAgeSeconds()).toThrow();
  });

  it("keeps valid provider rows when another timestamp is implausibly large", async () => {
    vi.stubEnv("COINGECKO_API_KEY", "unit-test-key");
    const timestamp = Math.floor(Date.now() / 1000);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          bitcoin: { usd: 90000, last_updated_at: 1e308 },
          solana: { usd: 100, last_updated_at: timestamp },
        }),
      ),
    );
    try {
      const prices = await fetchCoinGeckoPrices();
      expect(prices.bitcoin.observedAt).toBeNull();
      expect(prices.solana.observedAt).toBe(
        new Date(timestamp * 1000).toISOString(),
      );
      expect(prices.solana.source).toBe("coingecko");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
