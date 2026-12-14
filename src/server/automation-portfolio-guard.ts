import type { PoolClient } from "pg";
import { table } from "./db";
import { AppError } from "./errors";

/** Wallet vaults are independent; shared Demo holdings must not be replaced mid-strategy. */
export async function requireMutablePaperPortfolio(
  accountId: string,
  db: Pick<PoolClient, "query">,
) {
  const held = await db.query(
    `SELECT 1 FROM ${table("automation_strategies")} WHERE account_id=$1 AND execution_mode='paper' AND (
    runtime->>'status' IN ('armed','running','paused') OR runtime->'pendingIntent' <> 'null'::jsonb OR
    COALESCE(runtime->>'positionAtomic','0') <> '0'
  ) LIMIT 1`,
    [accountId],
  );
  if (held.rowCount)
    throw new AppError(
      409,
      "Stop active Demo strategies and exit their acquired positions before replacing this practice portfolio. Your Live vault strategies continue independently.",
    );
}
