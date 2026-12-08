import type { PoolClient } from "pg";
import type { AppState, Prices } from "../core/types";
import { pool, table } from "./db";

const UNAVAILABLE =
  "Live market prices are temporarily unavailable. Your trades will wait for fresh prices.";

/** One shared provider snapshot; independent of session count and evaluation rotation. */
export async function publishMarketSnapshot(
  prices?: Prices,
  error?: string,
  refreshStartedAt?: string,
): Promise<void> {
  const invalid =
    prices &&
    Object.values(prices).some((value) => value.source !== "coingecko");
  const failed = !!error || !!invalid;
  const snapshot = failed ? {} : prices || {};
  const fetchedAt = Object.values(snapshot)[0]?.fetchedAt || null;
  const preserveSince =
    !failed && refreshStartedAt && Number.isFinite(Date.parse(refreshStartedAt))
      ? refreshStartedAt
      : null;
  await pool.query(
    `INSERT INTO ${table("worker_status")}(id,last_seen_at,market_prices,market_error,market_fetched_at)
     VALUES(1,now(),$1,$2,$3) ON CONFLICT(id) DO UPDATE SET
     market_prices=EXCLUDED.market_prices || CASE WHEN $4::text IS NULL THEN '{}'::jsonb ELSE
       COALESCE((SELECT jsonb_object_agg(key,value) FROM jsonb_each(${table("worker_status")}.market_prices)
         WHERE key LIKE 'solana:%' AND value->>'source'='coingecko' AND value->>'fetchedAt'>$4::text), '{}'::jsonb) END,
     market_error=EXCLUDED.market_error,market_fetched_at=EXCLUDED.market_fetched_at`,
    [
      JSON.stringify(snapshot),
      failed ? UNAVAILABLE : null,
      fetchedAt,
      preserveSince,
    ],
  );
}

/** Replace session quotes, never holdings/history or replay fixtures. No provider calls on reads. */
export async function overlayMarketSnapshot(
  state: AppState,
  db: Pick<PoolClient, "query"> = pool,
): Promise<void> {
  if (state.market.mode !== "live") return;
  const result = await db.query(
    `SELECT market_prices,market_error,market_fetched_at FROM ${table("worker_status")} WHERE id=1`,
  );
  const row = result.rows[0];
  const snapshot = row?.market_prices;
  const prices: Prices = {};
  if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)) {
    for (const asset of state.assets) {
      const observation = snapshot[asset.id];
      if (
        observation?.source === "coingecko" &&
        observation.assetId === asset.id
      )
        prices[asset.id] = { ...observation };
    }
  }
  state.prices = prices;
  state.market.updatedAt = row?.market_fetched_at?.toISOString() || null;
  if (row?.market_error) state.market.error = UNAVAILABLE;
  else delete state.market.error;
}
