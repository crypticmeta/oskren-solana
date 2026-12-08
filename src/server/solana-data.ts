import { createHash } from "node:crypto";
import { assetIdForMint, isSolanaMint } from "../core/registry";
import type { Prices } from "../core/types";
import type { TokenSearchResult } from "../client/token-search-types";
import { AppError } from "./errors";

export interface SolanaTokenMetadata {
  mint: string;
  name: string;
  symbol: string;
  imageUrl?: string;
  decimals?: number;
  coingeckoId?: string;
  priceUsd?: number;
  marketCapUsd?: number;
  volume24hUsd?: number;
  change24hPercent?: number;
  liquidityUsd?: number;
  observedAt?: string;
  fetchedAt: string;
}
type Row = Record<string, unknown>;
interface ProviderResponse {
  body: Row;
  fetchedAt: string;
  quoteObservedAt: string | null;
}
const cache = new Map<string, { expires: number; value: ProviderResponse }>();
const pending = new Map<string, Promise<ProviderResponse>>();
const unavailable = () =>
  new AppError(
    503,
    "Solana token data is unavailable. Please try again shortly.",
  );
const record = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : {};
export const isCanonicalSolanaMint = isSolanaMint;
export function canonicalAssetId(mint: string): string {
  if (!isSolanaMint(mint))
    throw new AppError(400, "Enter a valid Solana mint address.");
  return assetIdForMint(mint);
}
function number(value: unknown, nonnegative = false): number | undefined {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" ||
      !/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value))
  )
    return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && (!nonnegative || parsed >= 0)
    ? parsed
    : undefined;
}
function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" &&
    value.trim() &&
    value.trim().length <= max &&
    !/[\u0000-\u001f\u007f]/.test(value)
    ? value.trim()
    : undefined;
}
function image(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      [
        "coin-images.coingecko.com",
        "assets.coingecko.com",
        "assets.geckoterminal.com",
      ].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.port
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
function configuredUrl(
  path: string,
  params: Record<string, string>,
): { url: URL; key: string; cacheKey: string } {
  const key = process.env.COINGECKO_API_KEY?.trim();
  if (!key) throw unavailable();
  const base =
    process.env.COINGECKO_API_BASE_URL ||
    "https://pro-api.coingecko.com/api/v3";
  let url: URL;
  try {
    url = new URL(base.replace(/\/$/, "") + path);
  } catch {
    throw unavailable();
  }
  if (
    url.protocol !== "https:" ||
    !["pro-api.coingecko.com", "api.coingecko.com"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash ||
    url.pathname !== "/api/v3" + path
  )
    throw unavailable();
  if (
    !/^\/onchain\/(?:search\/pools|networks\/solana\/trending_pools|networks\/solana\/tokens\/[1-9A-HJ-NP-Za-km-z]{32,44}\/info|simple\/networks\/solana\/token_price\/[1-9A-HJ-NP-Za-km-z,]+)$/.test(
      path,
    )
  )
    throw unavailable();
  for (const [name, value] of Object.entries(params))
    url.searchParams.set(name, value);
  return {
    url,
    key,
    cacheKey: url.href + ":" + createHash("sha256").update(key).digest("hex"),
  };
}
/** Quote-as-of time, not trade time: account for HTTP cache age and the provider's 30s quote cache. */
function quoteObservationTime(
  response: Response,
  receivedAt: string,
): string | null {
  const date = response.headers.get("date");
  const age = response.headers.get("age");
  if (
    !date ||
    !/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
      date,
    ) ||
    (age !== null && !/^\d{1,6}$/.test(age))
  )
    return null;
  const providerMs = Date.parse(date),
    receivedMs = Date.parse(receivedAt),
    ageMs = Number(age || 0) * 1000;
  if (
    !Number.isFinite(providerMs) ||
    providerMs > receivedMs + 5000 ||
    ageMs > 120_000
  )
    return null;
  const quoteMs = Math.min(providerMs, receivedMs - ageMs) - 30_000;
  return quoteMs > 0 ? new Date(quoteMs).toISOString() : null;
}

async function fetchOnchain(
  path: string,
  params: Record<string, string>,
  ttl = 60_000,
): Promise<ProviderResponse> {
  const { url, key, cacheKey } = configuredUrl(path, params);
  const hit = cache.get(cacheKey);
  if (hit && hit.expires > Date.now()) {
    cache.delete(cacheKey);
    cache.set(cacheKey, hit);
    return hit.value;
  }
  if (hit) cache.delete(cacheKey);
  if (pending.has(cacheKey)) return pending.get(cacheKey)!;
  if (pending.size >= 16) throw unavailable();
  const promise = (async () => {
    try {
      const response = await fetch(url, {
        headers: {
          [url.hostname === "pro-api.coingecko.com"
            ? "x-cg-pro-api-key"
            : "x-cg-demo-api-key"]: key,
        },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (
        !response.ok ||
        Number(response.headers.get("content-length") || 0) > 2_000_000
      )
        throw unavailable();
      const raw = await response.text();
      if (raw.length > 2_000_000) throw unavailable();
      const body = JSON.parse(raw);
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        !body.data ||
        typeof body.data !== "object"
      )
        throw unavailable();
      if (path.endsWith("/pools") || path.endsWith("/trending_pools")) {
        if (!Array.isArray(body.data) || !Array.isArray(body.included))
          throw unavailable();
      } else if (path.includes("/token_price/")) {
        const attributes = record(record(body.data).attributes);
        if (
          record(body.data).type !== "simple_token_price" ||
          !attributes.token_prices ||
          typeof attributes.token_prices !== "object" ||
          Array.isArray(attributes.token_prices)
        )
          throw unavailable();
      } else if (record(body.data).type !== "token") throw unavailable();
      const fetchedAt = new Date().toISOString();
      const value = {
        body: body as Row,
        fetchedAt,
        quoteObservedAt: quoteObservationTime(response, fetchedAt),
      };
      cache.set(cacheKey, { expires: Date.now() + ttl, value });
      while (cache.size > 128) cache.delete(cache.keys().next().value!);
      return value;
    } catch {
      throw unavailable();
    }
  })();
  pending.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    if (pending.get(cacheKey) === promise) pending.delete(cacheKey);
  }
}
function metadata(
  row: Row,
  fetchedAt: string,
): SolanaTokenMetadata | undefined {
  const mint = text(row.address, 44),
    name = text(row.name, 160),
    symbol = text(row.symbol, 40);
  if (!mint || !isCanonicalSolanaMint(mint) || !name || !symbol)
    return undefined;
  return {
    mint,
    name,
    symbol,
    imageUrl: image(row.image_url),
    decimals:
      typeof row.decimals === "number" &&
      Number.isSafeInteger(row.decimals) &&
      row.decimals >= 0 &&
      row.decimals <= 255
        ? row.decimals
        : undefined,
    coingeckoId: text(row.coingecko_coin_id, 160),
    fetchedAt,
  };
}
async function tokenMetrics(mints: string[]): Promise<{
  prices: Prices;
  metrics: Map<string, Partial<SolanaTokenMetadata>>;
  fetchedAt: string;
}> {
  const response = await fetchOnchain(
    `/onchain/simple/networks/solana/token_price/${mints.join(",")}`,
    {
      include_market_cap: "true",
      mcap_fdv_fallback: "false",
      include_24hr_vol: "true",
      include_24hr_price_change: "true",
      include_inactive_source: "false",
      include_total_reserve_in_usd: "true",
    },
    10_000,
  );
  const data = record(response.body.data);
  const attributes = record(data.attributes);
  if (
    data.type !== "simple_token_price" ||
    !attributes.token_prices ||
    typeof attributes.token_prices !== "object" ||
    Array.isArray(attributes.token_prices)
  )
    throw unavailable();
  const prices: Prices = {};
  const metrics = new Map<string, Partial<SolanaTokenMetadata>>();
  for (const mint of mints) {
    const raw = record(attributes.token_prices)[mint];
    const parsed = number(raw, true);
    if (parsed === undefined || parsed <= 0) continue;
    // This is the provider current-quote observation, never a claim about trade time.
    const observedAt = response.quoteObservedAt;
    const assetId = canonicalAssetId(mint);
    prices[assetId] = {
      assetId,
      priceUsd: typeof raw === "string" ? raw : String(raw),
      observedAt,
      fetchedAt: response.fetchedAt,
      source: "coingecko",
    };
    metrics.set(mint, {
      priceUsd: parsed,
      marketCapUsd: number(record(attributes.market_cap_usd)[mint], true),
      liquidityUsd: number(record(attributes.total_reserve_in_usd)[mint], true),
      volume24hUsd: number(record(attributes.h24_volume_usd)[mint], true),
      change24hPercent: number(
        record(attributes.h24_price_change_percentage)[mint],
      ),
      observedAt: observedAt || undefined,
      fetchedAt: response.fetchedAt,
    });
  }
  return { prices, metrics, fetchedAt: response.fetchedAt };
}
export async function fetchSolanaTokenPrices(mints: string[]): Promise<Prices> {
  const unique = [...new Set(mints)];
  if (
    unique.length > 100 ||
    unique.some((mint) => !isCanonicalSolanaMint(mint))
  )
    throw new AppError(400, "Use at most 100 valid Solana mint addresses.");
  if (!unique.length) return {};
  return (await tokenMetrics(unique)).prices;
}
export async function getSolanaToken(
  mint: string,
): Promise<SolanaTokenMetadata> {
  if (!isCanonicalSolanaMint(mint))
    throw new AppError(400, "Enter a valid Solana mint address.");
  const response = await fetchOnchain(
    `/onchain/networks/solana/tokens/${mint}/info`,
    {},
  );
  const data = record(response.body.data);
  const value = metadata(record(data.attributes), response.fetchedAt);
  if (
    data.type !== "token" ||
    data.id !== `solana_${mint}` ||
    value?.mint !== mint
  )
    throw unavailable();
  // Metadata remains usable for RPC verification when market quotes are unavailable.
  try {
    return { ...value, ...(await tokenMetrics([mint])).metrics.get(mint) };
  } catch {
    return value;
  }
}
export async function searchSolanaTokens(
  query: string,
  page = 1,
): Promise<{
  tokens: TokenSearchResult[];
  hasMore: boolean;
  fetchedAt: string;
}> {
  if (query.length > 128 || !Number.isInteger(page) || page < 1 || page > 10)
    throw new AppError(
      400,
      "Use a search of at most 128 characters and a page from 1 to 10.",
    );
  const q = query.trim();
  if (isCanonicalSolanaMint(q)) {
    const value = await getSolanaToken(q);
    return {
      tokens: [
        {
          ...value,
          id: canonicalAssetId(q),
          network: "solana",
          canSelect: true,
        },
      ],
      hasMore: false,
      fetchedAt: value.fetchedAt,
    };
  }
  const response = await fetchOnchain(
    q ? "/onchain/search/pools" : "/onchain/networks/solana/trending_pools",
    {
      ...(q ? { query: q, network: "solana" } : {}),
      include: "base_token,quote_token",
      page: String(page),
    },
  );
  const pools = response.body.data,
    included = response.body.included;
  if (
    !Array.isArray(pools) ||
    !Array.isArray(included) ||
    pools.length > 20 ||
    included.length > 100
  )
    throw unavailable();
  const all = new Map<string, SolanaTokenMetadata>();
  for (const item of included) {
    const row = record(item);
    if (
      row.type !== "token" ||
      typeof row.id !== "string" ||
      !row.id.startsWith("solana_")
    )
      continue;
    const value = metadata(record(row.attributes), response.fetchedAt);
    if (value && row.id === `solana_${value.mint}`) all.set(row.id, value);
  }
  const result = new Map<string, TokenSearchResult>();
  const poolLiquidity = new Map<string, number>();
  for (const item of pools) {
    const pool = record(item);
    if (
      pool.type !== "pool" ||
      typeof pool.id !== "string" ||
      !pool.id.startsWith("solana_")
    )
      continue;
    const attributes = record(pool.attributes),
      relations = record(pool.relationships);
    for (const side of ["base", "quote"] as const) {
      const id = record(record(relations[`${side}_token`]).data).id;
      if (typeof id !== "string") continue;
      const token = all.get(id);
      if (!token) continue;
      const reserve = number(attributes.reserve_in_usd, true) || 0;
      if (
        result.has(token.mint) &&
        reserve <= (poolLiquidity.get(token.mint) || 0)
      )
        continue;
      poolLiquidity.set(token.mint, reserve);
      result.set(token.mint, {
        ...token,
        id: canonicalAssetId(token.mint),
        network: "solana",
        canSelect: true,
        priceUsd: number(attributes[`${side}_token_price_usd`], true),
      });
    }
  }
  const normalized = (value: string) =>
    value.normalize("NFKC").toLocaleLowerCase().trim().replace(/^\$/, "");
  const needle = normalized(q);
  const relevance = (token: TokenSearchResult) => {
    const labels = [normalized(token.name), normalized(token.symbol)];
    return labels.some((label) => label === needle)
      ? 0
      : labels.some((label) => label.startsWith(needle))
        ? 1
        : 2;
  };
  if (needle)
    for (const [mint, token] of result)
      if (
        ![token.name, token.symbol].some((label) =>
          normalized(label).includes(needle),
        )
      )
        result.delete(mint);
  if (result.size) {
    try {
      const quoted = await tokenMetrics([...result.keys()]);
      for (const [mint, token] of result)
        result.set(mint, { ...token, ...quoted.metrics.get(mint) });
    } catch {
      /* Pool identities and indicative prices remain useful; token-wide metrics stay absent. */
    }
  }
  return {
    tokens: [...result.values()].sort(
      (a, b) =>
        (needle ? relevance(a) - relevance(b) : 0) ||
        (b.liquidityUsd ?? poolLiquidity.get(b.mint!) ?? 0) -
          (a.liquidityUsd ?? poolLiquidity.get(a.mint!) ?? 0),
    ),
    hasMore: pools.length === 20 && page < 10,
    fetchedAt: response.fetchedAt,
  };
}
