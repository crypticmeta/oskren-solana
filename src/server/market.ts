import { ASSETS, type Prices } from "../core";
import { assetIdForMint, isSolanaMint } from "../core/registry";
import type { PoolClient } from "pg";
import { pool, table } from "./db";
import { fetchSolanaTokenPrices } from "./solana-data";

export async function fetchCoinGeckoPrices(
  mints: string[] = [],
): Promise<Prices> {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) throw new Error("CoinGecko API key is not configured.");
  const base =
    process.env.COINGECKO_API_BASE_URL ||
    "https://pro-api.coingecko.com/api/v3";
  let url: URL;
  try {
    url = new URL(base.replace(/\/$/, "") + "/simple/price");
  } catch {
    throw new Error("CoinGecko API base URL is invalid.");
  }
  if (
    url.protocol !== "https:" ||
    !["pro-api.coingecko.com", "api.coingecko.com"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    url.pathname !== "/api/v3/simple/price"
  )
    throw new Error("Unsupported CoinGecko API host.");
  url.searchParams.set("ids", ASSETS.map((a) => a.id).join(","));
  url.searchParams.set("vs_currencies", "usd");
  url.searchParams.set("include_last_updated_at", "true");
  url.searchParams.set("include_market_cap", "true");
  url.searchParams.set("include_24hr_vol", "true");
  url.searchParams.set("include_24hr_change", "true");
  url.searchParams.set("precision", "full");
  const response = await fetch(url, {
    headers: {
      [url.hostname === "pro-api.coingecko.com"
        ? "x-cg-pro-api-key"
        : "x-cg-demo-api-key"]: key,
    },
    signal: AbortSignal.timeout(10000),
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok)
    throw new Error(
      `CoinGecko request failed (${response.status}). Live observations remain unavailable.`,
    );
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new Error("CoinGecko returned an invalid response.");
  const fetchedAt = new Date().toISOString();
  const result: Prices = {};
  for (const asset of ASSETS) {
    const value = (body as Record<string, unknown>)[asset.id];
    const row =
      value && typeof value === "object"
        ? (value as Record<string, unknown>)
        : {};
    const price =
      typeof row.usd === "number" && Number.isFinite(row.usd) && row.usd > 0
        ? String(row.usd)
        : null;
    const timestamp = row.last_updated_at;
    const observedAt =
      typeof timestamp === "number" &&
      Number.isFinite(timestamp) &&
      timestamp > 0 &&
      timestamp <= Date.now() / 1000 + 5
        ? new Date(timestamp * 1000).toISOString()
        : null;
    const metrics: NonNullable<Prices[string]["metrics"]> = {};
    for (const [key, source, nonnegative] of [
      ["market_cap_usd", "usd_market_cap", true],
      ["volume_24h_usd", "usd_24h_vol", true],
      ["change_24h_pct", "usd_24h_change", false],
    ] as const) {
      const metric = row[source];
      if (
        typeof metric === "number" &&
        Number.isFinite(metric) &&
        (!nonnegative || metric >= 0)
      )
        metrics[key] = String(metric);
    }
    result[asset.id] = {
      assetId: asset.id,
      priceUsd: price,
      observedAt,
      fetchedAt,
      source: "coingecko",
      ...(Object.keys(metrics).length ? { metrics } : {}),
    };
  }
  const dynamic = [...new Set(mints)].filter(
    (mint) =>
      isSolanaMint(mint) && !ASSETS.some((asset) => asset.mint === mint),
  );
  // Isolate unavailable token batches: missing observations block their own branches,
  // while successfully fetched fixed and dynamic quotes remain usable.
  for (let offset = 0; offset < dynamic.length; offset += 400) {
    const group = dynamic.slice(offset, offset + 400);
    const batches = Array.from(
      { length: Math.ceil(group.length / 100) },
      (_, index) => group.slice(index * 100, (index + 1) * 100),
    );
    const responses = await Promise.allSettled(
      batches.map(fetchSolanaTokenPrices),
    );
    for (const response of responses)
      if (response.status === "fulfilled")
        Object.assign(result, response.value);
  }
  return result;
}

/** Durable workspaces remain observable regardless of browser credential lifetime. */
export async function collectLiveTokenMints(
  db: Pick<PoolClient, "query"> = pool,
): Promise<string[]> {
  const mints = new Set<string>();
  let after = "";
  for (;;) {
    const result = await db.query(
      `SELECT id,state->'assets' AS assets FROM ${table("sessions")} WHERE state->'market'->>'mode'='live' AND id>$1 ORDER BY id LIMIT 500`,
      [after],
    );
    for (const row of result.rows) {
      if (!Array.isArray(row.assets)) continue;
      for (const asset of row.assets) {
        if (
          asset &&
          typeof asset === "object" &&
          typeof asset.mint === "string" &&
          isSolanaMint(asset.mint) &&
          asset.id === assetIdForMint(asset.mint) &&
          !ASSETS.some((known) => known.mint === asset.mint)
        )
          mints.add(asset.mint);
      }
    }
    if (result.rows.length < 500) break;
    const last = result.rows[result.rows.length - 1].id;
    if (typeof last !== "string" || last <= after)
      throw new Error("Workspace token pagination did not advance.");
    after = last;
  }
  return [...mints];
}
