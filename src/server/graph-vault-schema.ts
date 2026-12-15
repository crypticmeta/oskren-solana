import type { PoolClient } from "pg";
import { table } from "./db";
export async function migrateGraphVault(db: PoolClient) {
  await db.query(
    `CREATE TABLE IF NOT EXISTS ${table("graph_vault_groups")} (id text PRIMARY KEY, account_id text NOT NULL REFERENCES ${table("sessions")}(id), plan_id text NOT NULL, revision integer NOT NULL, status text NOT NULL, members jsonb NOT NULL, error text, created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(account_id,plan_id))`,
  );
  await db.query(
    `ALTER TABLE ${table("automation_strategies")} ADD COLUMN IF NOT EXISTS source_plan_id text`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS automation_vault_requests_strategy_latest ON ${table("automation_vault_requests")}(strategy_id,created_at DESC)`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS graph_vault_groups_pending ON ${table("graph_vault_groups")}(updated_at) WHERE status IN ('confirming','awaiting_approval','needs_attention','monitoring','paused')`,
  );
}
