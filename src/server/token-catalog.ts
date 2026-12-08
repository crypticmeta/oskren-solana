import { z } from "zod";
import type { PoolClient } from "pg";
import { ASSETS, isSolanaMint, assetIdForMint } from "../core/registry";
import type { AppState, Asset } from "../core/types";
import { pool, table } from "./db";
import { AppError } from "./errors";
import { getSolanaToken } from "./solana-data";

export const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const verifiedAssetSchema = z
  .object({
    id: z.string().min(1).max(120),
    mint: z.string().min(32).max(44),
    name: z.string().min(1).max(120),
    symbol: z.string().min(1).max(32),
    decimals: z.number().int().min(0).max(18),
    canSell: z.boolean(),
    tokenProgram: z.enum([SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM]),
    tokenExtensions: z.array(z.string().min(1).max(100)).max(100),
    coingeckoId: z.string().min(1).max(160).optional(),
    imageUrl: z.string().max(2048).url().optional(),
    verifiedAt: z.string().datetime(),
  })
  .strict();

function canonicalMint(value: string): string {
  if (!isSolanaMint(value))
    throw new AppError(400, "Enter a complete Solana token mint address.");
  return value;
}
function text(value: unknown, fallback: string, limit: number): string {
  return typeof value === "string" && value.trim()
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, limit) || fallback
    : fallback;
}
function safeImage(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      [
        "coin-images.coingecko.com",
        "assets.coingecko.com",
        "assets.geckoterminal.com",
      ].includes(url.hostname)
    )
      return url.href;
  } catch {
    /* Optional provider image is not execution metadata. */
  }
}
function verifiedAsset(value: unknown): Asset | undefined {
  const parsed = verifiedAssetSchema.safeParse(value);
  if (!parsed.success) return;
  const asset = parsed.data;
  try {
    canonicalMint(asset.mint);
  } catch {
    return;
  }
  if (asset.id !== assetIdForMint(asset.mint)) return;
  if (
    asset.imageUrl &&
    (!asset.imageUrl.startsWith("https://") ||
      new URL(asset.imageUrl).username ||
      new URL(asset.imageUrl).password)
  )
    return;
  const legacy = ASSETS.find((item) => item.mint === asset.mint);
  if (legacy && legacy.decimals !== asset.decimals) return;
  // Token-2022 holdings are discoverable, but the executor is not yet certified
  // for its extension-specific transfer semantics. USDC remains the funding leg.
  return {
    ...asset,
    // Use one unambiguous label across search, saved plans and share images.
    ...(asset.mint === "So11111111111111111111111111111111111111112"
      ? { name: "Wrapped SOL", symbol: "WSOL" }
      : {}),
    canSell:
      asset.tokenProgram === SPL_TOKEN_PROGRAM &&
      asset.tokenExtensions.length === 0 &&
      asset.id !== "usd-coin",
  };
}

export async function readMintIdentity(input: string) {
  const mint = canonicalMint(input);
  const { solanaRpc } = await import("./wallet");
  const { MAINNET_GENESIS } = await import("./live-policy");
  if ((await solanaRpc("getGenesisHash", [])) !== MAINNET_GENESIS)
    throw new AppError(
      409,
      "We couldn’t verify Solana mainnet. Token selection is unavailable.",
    );
  const response = await solanaRpc("getAccountInfo", [
    mint,
    { encoding: "jsonParsed", commitment: "confirmed" },
  ]);
  const account = response?.value;
  const info = account?.data?.parsed?.info;
  if (
    !account ||
    account.executable === true ||
    ![SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM].includes(account.owner) ||
    account.data?.parsed?.type !== "mint" ||
    info?.isInitialized !== true ||
    !Number.isInteger(info.decimals) ||
    info.decimals < 0 ||
    info.decimals > 18
  )
    throw new AppError(
      409,
      "This address is not an initialized supported Solana token mint.",
    );
  const extensionRows = info.extensions ?? [];
  if (
    !Array.isArray(extensionRows) ||
    extensionRows.length > 100 ||
    extensionRows.some(
      (entry: unknown) =>
        !entry ||
        typeof entry !== "object" ||
        typeof (entry as { extension?: unknown }).extension !== "string" ||
        !/^[a-zA-Z][a-zA-Z0-9]{0,99}$/.test(
          (entry as { extension: string }).extension,
        ),
    )
  )
    throw new AppError(
      502,
      "The token’s extension metadata could not be verified.",
    );
  const extensions = [
    ...new Set<string>(
      extensionRows.map((entry: { extension: string }) => entry.extension),
    ),
  ];
  const legacy = ASSETS.find((asset) => asset.mint === mint);
  if (legacy && legacy.decimals !== info.decimals)
    throw new AppError(
      502,
      "The token mint’s decimals do not match its verified identity.",
    );
  return {
    mint,
    decimals: info.decimals as number,
    tokenProgram: account.owner as string,
    tokenExtensions: extensions,
    verifiedAt: new Date().toISOString(),
  };
}

/** Fresh execution check: no public metadata call, catalog write, or wallet transaction. */
export async function reverifyTokenIdentity(asset: Asset): Promise<void> {
  if (!asset.mint || asset.id !== assetIdForMint(canonicalMint(asset.mint)))
    throw new AppError(
      409,
      "The token mint does not match its saved asset identity.",
    );
  const expectedProgram =
    asset.tokenProgram ||
    (ASSETS.some((known) => known.mint === asset.mint)
      ? SPL_TOKEN_PROGRAM
      : undefined);
  const identity = await readMintIdentity(asset.mint);
  if (
    !expectedProgram ||
    identity.decimals !== asset.decimals ||
    identity.tokenProgram !== expectedProgram ||
    JSON.stringify([...identity.tokenExtensions].sort()) !==
      JSON.stringify([...(asset.tokenExtensions || [])].sort())
  )
    throw new AppError(
      409,
      "The token’s mint identity or transfer extensions changed. Refresh its metadata before trading.",
    );
}

/** Mint identity comes from mainnet RPC. Public metadata never sets decimals or capabilities. */
export async function resolveSolanaToken(
  input: string,
  db: Pick<PoolClient, "query"> = pool,
): Promise<Asset> {
  const identity = await readMintIdentity(input);
  const mint = identity.mint;
  const legacy = ASSETS.find((asset) => asset.mint === mint);
  let metadata: Awaited<ReturnType<typeof getSolanaToken>> | undefined;
  // Seeded display metadata already has a trusted public source. Dynamic mints
  // retry public metadata on each selection/import, including after prior failure.
  if (!legacy) {
    try {
      metadata = await getSolanaToken(mint);
    } catch {
      /* A metadata outage cannot erase a verified holding. */
    }
  }
  if (metadata && metadata.mint !== mint) metadata = undefined;
  const fallback = `${mint.slice(0, 5)}…${mint.slice(-5)}`;
  const imageUrl = safeImage(metadata?.imageUrl) || safeImage(legacy?.imageUrl);
  const coingeckoId = metadata?.coingeckoId
    ? text(metadata.coingeckoId, "", 160)
    : legacy?.id;
  const asset = verifiedAsset({
    id: assetIdForMint(mint),
    mint,
    decimals: identity.decimals,
    tokenProgram: identity.tokenProgram,
    tokenExtensions: identity.tokenExtensions,
    verifiedAt: identity.verifiedAt,
    name: text(metadata?.name, legacy?.name || `Token ${fallback}`, 120),
    symbol: text(metadata?.symbol, legacy?.symbol || fallback, 32),
    canSell:
      identity.tokenProgram === SPL_TOKEN_PROGRAM &&
      identity.tokenExtensions.length === 0 &&
      legacy?.id !== "usd-coin",
    ...(imageUrl ? { imageUrl } : {}),
    ...(coingeckoId ? { coingeckoId } : {}),
  });
  if (!asset)
    throw new AppError(502, "The token metadata could not be safely verified.");
  await db.query(
    `INSERT INTO ${table("token_assets")}(id,mint,asset) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET mint=EXCLUDED.mint,asset=EXCLUDED.asset,updated_at=now()`,
    [asset.id, mint, JSON.stringify(asset)],
  );
  return asset;
}

/** Only server-verified catalog records and known bootstrap assets enter execution state. */
export async function loadCatalogAssets(
  ids: string[],
  db: Pick<PoolClient, "query"> = pool,
): Promise<Asset[]> {
  const wanted = [...new Set(ids)];
  if (
    wanted.length > 3000 ||
    wanted.some((id) => typeof id !== "string" || id.length > 120)
  )
    throw new AppError(400, "Too many token identities were requested.");
  if (!wanted.length) return [];
  const result = await db.query(
    `SELECT id,mint,asset FROM ${table("token_assets")} WHERE id=ANY($1::text[])`,
    [wanted],
  );
  const catalog = new Map<string, Asset>();
  for (const row of result.rows) {
    const asset = verifiedAsset(row.asset);
    if (asset && asset.id === row.id && asset.mint === row.mint)
      catalog.set(asset.id, asset);
  }
  return wanted.flatMap((id) => {
    const asset = catalog.get(id) || ASSETS.find((asset) => asset.id === id);
    return asset ? [{ ...asset }] : [];
  });
}
export async function mergeCatalogAssets(
  state: AppState,
  ids: string[],
  db: Pick<PoolClient, "query"> = pool,
): Promise<void> {
  const loaded = await loadCatalogAssets(ids, db);
  const merged = new Map(ASSETS.map((asset) => [asset.id, { ...asset }]));
  for (const asset of state.assets)
    if (!merged.has(asset.id)) merged.set(asset.id, asset);
  for (const asset of loaded) merged.set(asset.id, asset);
  state.assets = [...merged.values()];
}
