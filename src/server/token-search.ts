import { z } from "zod";
import { ASSETS } from "../core/registry";
import { observationMaxAgeSeconds } from "./config";
import type { Asset, Prices } from "../core/types";
import type {
  TokenSearchPurpose,
  TokenSearchResponse,
  TokenSearchResult,
} from "../client/token-search-types";
import {
  searchSolanaTokens,
  fetchSolanaTokenPrices,
  getSolanaToken,
  canonicalAssetId,
  isCanonicalSolanaMint,
} from "./solana-data";

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const USDC_MINT = ASSETS.find((asset) => asset.id === "usd-coin")!.mint!;
const querySchema = z.object({
  q: z
    .string()
    .max(128, "Search must be 128 characters or fewer.")
    .transform((value) => value.trim())
    .default(""),
  purpose: z.enum(["signal", "trade", "buy", "sell"]).default("signal"),
  page: z.coerce.number().int().min(1).max(10).default(1),
});
export interface TokenSearchContext {
  ownedAssets?: Asset[];
  /** Trusted server catalog, including verified token-program eligibility. */
  knownAssets?: Asset[];
  balances?: Record<string, string>;
  prices?: Prices;
  tokenRestrictions?: Record<string, string>;
}
const normalized = (value: string) =>
  value.normalize("NFKC").toLocaleLowerCase().trim().replace(/^\$/u, "");
function positiveBalance(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:0|[1-9]\d{0,77})$/.test(value) &&
    BigInt(value) > 0n
  );
}
function identity(token: TokenSearchResult): TokenSearchResult["identity"] {
  if (token.id === "solana" && token.mint === null) return "native-sol";
  if (token.mint === WSOL_MINT) return "wrapped-sol";
  return token.mint && ASSETS.some((asset) => asset.mint === token.mint)
    ? "known-mint"
    : undefined;
}
function snapshotQuote(
  id: string,
  context: TokenSearchContext,
): Partial<TokenSearchResult> {
  const observation = context.prices?.[id];
  const now = Date.now(),
    maxAge = observationMaxAgeSeconds() * 1000;
  const observed = observation?.observedAt
    ? Date.parse(observation.observedAt)
    : NaN;
  const fetched = observation?.fetchedAt
    ? Date.parse(observation.fetchedAt)
    : NaN;
  if (
    !Number.isFinite(observed) ||
    !Number.isFinite(fetched) ||
    now - observed > maxAge ||
    now - fetched > maxAge ||
    observed > now + 5000 ||
    fetched > now + 5000 ||
    observed > fetched + 5000
  )
    return {};
  if (
    observation?.source !== "coingecko" ||
    !observation.priceUsd ||
    !Number.isFinite(Number(observation.priceUsd)) ||
    Number(observation.priceUsd) <= 0
  )
    return {};
  return {
    priceUsd: Number(observation.priceUsd),
    observedAt: observation.observedAt,
    fetchedAt: observation.fetchedAt,
  };
}
function decorate(
  token: TokenSearchResult,
  purpose: TokenSearchPurpose,
  context: TokenSearchContext,
): TokenSearchResult {
  const known = (context.knownAssets || context.ownedAssets || []).find(
    (asset) =>
      token.mint
        ? asset.mint === token.mint
        : asset.id === token.id && asset.mint === null,
  );
  const seeded = token.mint
    ? ASSETS.find((asset) => asset.mint === token.mint)
    : token.id === "solana"
      ? ASSETS.find((asset) => asset.id === "solana")
      : undefined;
  const kind = identity(token);
  // A familiar symbol on another mint never inherits these identities or their quotes.
  const value: TokenSearchResult = {
    ...token,
    identity: kind,
    ...(seeded
      ? { id: seeded.id, name: seeded.name, symbol: seeded.symbol }
      : {}),
    ...(kind === "wrapped-sol" ? { name: "Wrapped SOL", symbol: "WSOL" } : {}),
  };
  const balance = context.balances?.[value.id];
  if (positiveBalance(balance)) {
    value.owned = true;
    value.balanceAtomic = balance;
  }
  let hint: string | undefined;
  if (purpose !== "signal") {
    if (kind === "native-sol") hint = "Kept for network fees";
    else if (value.mint === USDC_MINT)
      hint = purpose === "sell" ? "You receive USDC" : "Used to pay for buys";
    else if (
      context.tokenRestrictions?.[value.id]
        ?.toLocaleLowerCase()
        .includes("frozen")
    )
      hint = "Frozen in this wallet";
    else if (known?.tokenProgram === TOKEN_2022_PROGRAM)
      hint = "Token-2022 is not supported";
    else if (known?.tokenExtensions?.length)
      hint = "Transfer extensions are not supported";
    else if (known?.canSell === false || context.tokenRestrictions?.[value.id])
      hint = "Trading is not supported for this token";
    else if (!value.canSelect)
      hint = value.selectionHint || "Trading is not supported for this token";
  }
  return {
    ...value,
    canSelect:
      purpose === "signal" ? value.canSelect : !hint && value.canSelect,
    selectionHint: hint,
  };
}
function relevance(token: TokenSearchResult, q: string): number {
  const needle = normalized(q),
    labels = [normalized(token.name), normalized(token.symbol)];
  return labels.includes(needle)
    ? 0
    : labels.some((label) => label.startsWith(needle))
      ? 1
      : 2;
}
function rank(
  tokens: TokenSearchResult[],
  q: string,
  defaultOwned = false,
): TokenSearchResult[] {
  const canonical = (token: TokenSearchResult) =>
    token.identity === "native-sol"
      ? 0
      : token.identity === "wrapped-sol"
        ? 1
        : token.identity === "known-mint"
          ? 2
          : 3;
  return tokens.sort(
    (a, b) =>
      (defaultOwned ? Number(!a.canSelect) - Number(!b.canSelect) : 0) ||
      canonical(a) - canonical(b) ||
      Number(!a.owned) - Number(!b.owned) ||
      (q ? Number(relevance(a, q) !== 0) - Number(relevance(b, q) !== 0) : 0) ||
      (b.liquidityUsd || 0) - (a.liquidityUsd || 0) ||
      (q ? relevance(a, q) - relevance(b, q) : 0),
  );
}
async function pinned(
  q: string,
  page: number,
  context: TokenSearchContext,
  existing: TokenSearchResult[],
): Promise<TokenSearchResult[]> {
  if (page !== 1 || !q || isCanonicalSolanaMint(q)) return [];
  const needle = normalized(q);
  const candidates: Asset[] = [
    ...ASSETS.filter((asset) => asset.mint || asset.id === "solana"),
    {
      id: canonicalAssetId(WSOL_MINT),
      mint: WSOL_MINT,
      name: "Wrapped SOL",
      symbol: "WSOL",
      decimals: 9,
      canSell: true,
    },
  ];
  const matches = candidates.filter((asset) =>
    [
      asset.name,
      asset.symbol,
      ...(asset.mint === WSOL_MINT ? ["Solana"] : []),
    ].some((label) => normalized(label).includes(needle)),
  );
  return Promise.all(
    matches.map(async (asset) => {
      const found = existing.find((token) =>
        asset.mint
          ? token.mint === asset.mint
          : token.id === asset.id && token.mint === null,
      );
      if (found) return found;
      let metadata: Partial<TokenSearchResult> = {};
      if (asset.mint)
        try {
          metadata = await getSolanaToken(asset.mint);
        } catch {
          /* Canonical identity remains known; unavailable prices remain absent. */
        }
      return {
        ...metadata,
        id: asset.id,
        mint: asset.mint,
        name: asset.name,
        symbol: asset.symbol,
        decimals: asset.decimals,
        imageUrl: metadata.imageUrl || asset.imageUrl,
        network: "solana",
        canSelect: true,
        ...(metadata.priceUsd === undefined
          ? snapshotQuote(asset.id, context)
          : {}),
      };
    }),
  );
}
function unique(tokens: TokenSearchResult[]): TokenSearchResult[] {
  const byIdentity = new Map<string, TokenSearchResult>();
  for (const token of tokens) {
    const key = token.mint || `native:${token.id}`;
    if (!byIdentity.has(key)) byIdentity.set(key, token);
  }
  return [...byIdentity.values()];
}
export async function searchTokens(
  query: { q?: string; purpose?: string; page?: string | number },
  context: TokenSearchContext = {},
): Promise<TokenSearchResponse> {
  const { q, purpose, page } = querySchema.parse(query);
  const owned = (context.ownedAssets || [])
    .filter((asset) => positiveBalance(context.balances?.[asset.id]))
    .slice(0, 1000);
  if (!q && owned.length) {
    const hasEligibleOwned = owned.some(
      (asset) =>
        decorate(
          {
            id: asset.id,
            mint: asset.mint,
            name: asset.name,
            symbol: asset.symbol,
            network: "solana",
            canSelect: true,
          },
          purpose,
          {
            ...context,
            knownAssets: context.knownAssets || context.ownedAssets,
          },
        ).canSelect,
    );
    const marketDefault = purpose === "buy" && !hasEligibleOwned;
    const pageAssets = marketDefault
      ? page === 1
        ? owned.filter(
            (asset) =>
              (asset.id === "solana" && asset.mint === null) ||
              asset.mint === USDC_MINT,
          )
        : []
      : owned.slice((page - 1) * 100, page * 100);
    let observations: Prices = {};
    let dataError: string | undefined;
    const mints = pageAssets.flatMap((asset) =>
      asset.mint ? [asset.mint] : [],
    );
    if (mints.length)
      try {
        observations = await fetchSolanaTokenPrices(mints);
      } catch {
        dataError =
          "Wallet holdings are available, but live token prices could not load.";
      }
    const tokens = pageAssets.map((asset) => {
      const observation = asset.mint
        ? observations[asset.id]
        : context.prices?.[asset.id];
      const quote = snapshotQuote(asset.id, {
        prices: observation ? { [asset.id]: observation } : {},
      });
      if (quote.priceUsd === undefined)
        dataError ||= "Some wallet token prices are unavailable.";
      return decorate(
        {
          id: asset.id,
          name: asset.name,
          symbol: asset.symbol,
          imageUrl: asset.imageUrl,
          mint: asset.mint,
          network: "solana",
          decimals: asset.decimals,
          balanceAtomic: context.balances![asset.id],
          owned: true,
          ...quote,
          canSelect: true,
        },
        purpose,
        { ...context, knownAssets: context.knownAssets || context.ownedAssets },
      );
    });
    let hasMore = !marketDefault && page * 100 < owned.length;
    let includesMarketResults = false;
    if (marketDefault) {
      try {
        const market = await searchSolanaTokens("", page);
        tokens.push(
          ...market.tokens.map((token) => decorate(token, purpose, context)),
        );
        includesMarketResults = market.tokens.length > 0;
        hasMore ||= market.hasMore;
      } catch {
        dataError =
          "Wallet holdings are available, but market tokens could not load. Search again shortly.";
      }
    }
    return {
      tokens: rank(unique(tokens), "", true),
      source: "coingecko",
      fetchedAt: new Date().toISOString(),
      hasMore,
      defaultView: marketDefault ? "market" : "wallet",
      ...(includesMarketResults ? { includesMarketResults: true } : {}),
      ...(dataError ? { dataError } : {}),
    };
  }
  try {
    const response = await searchSolanaTokens(q, page);
    const canonical = await pinned(q, page, context, response.tokens);
    return {
      ...response,
      tokens: rank(
        unique([...canonical, ...response.tokens]).map((token) =>
          decorate(token, purpose, context),
        ),
        q,
      ),
      source: "coingecko",
      defaultView: q ? "search" : "market",
    };
  } catch (cause) {
    if (!isCanonicalSolanaMint(q)) throw cause;
    const { readMintIdentity, SPL_TOKEN_PROGRAM } =
      await import("./token-catalog");
    const verified = await readMintIdentity(q);
    const known: Asset = {
      id: canonicalAssetId(q),
      mint: q,
      name: `Token ${q.slice(0, 6)}…${q.slice(-4)}`,
      symbol: q.slice(0, 6),
      decimals: verified.decimals,
      tokenProgram: verified.tokenProgram,
      tokenExtensions: verified.tokenExtensions,
      canSell:
        verified.tokenProgram === SPL_TOKEN_PROGRAM &&
        verified.tokenExtensions.length === 0 &&
        canonicalAssetId(q) !== "usd-coin",
    };
    return {
      tokens: [
        decorate(
          {
            ...known,
            network: "solana",
            metadataSource: "solana",
            canSelect: purpose === "signal" || known.canSell,
          },
          purpose,
          { ...context, knownAssets: [known, ...(context.knownAssets || [])] },
        ),
      ],
      source: "coingecko",
      fetchedAt: new Date().toISOString(),
      hasMore: false,
      defaultView: "search",
      dataError:
        "CoinGecko metadata is unavailable. Mint identity was verified on Solana; live prices are unavailable.",
    };
  }
}
