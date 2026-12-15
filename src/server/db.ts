import "dotenv/config";
import { Pool, type PoolClient } from "pg";
import { migrateAutomation } from "./automation-schema";
import { migrateGraphVault } from "./graph-vault-schema";
import { migrateExecutionBudgets } from "./execution-budget-schema";
import { migrateVaultExecution } from "./vault-schema";

const schema = process.env.DB_SCHEMA || "exit_engine";
if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
  throw new Error("Invalid DB_SCHEMA");
export const table = (
  name:
    | "execution_budgets"
    | "execution_budget_deposits"
    | "execution_fee_reservations"
    | "execution_budget_requests"
    | "sessions"
    | "browser_credentials"
    | "wallet_accounts"
    | "wallet_account_conflicts"
    | "exit_jobs"
    | "worker_status"
    | "live_quotes"
    | "token_assets"
    | "graph_vault_groups"
    | "automation_strategies"
    | "automation_intents"
    | "automation_events"
    | "automation_vault_requests"
    | "automation_price_history"
    | "automation_execution_attempts",
) => `"${schema}"."${name}"`;
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
  connectionTimeoutMillis: 4000,
});

export async function migrate() {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${table("sessions")} (
      id text PRIMARY KEY, token_hash text UNIQUE NOT NULL, state jsonb NOT NULL,
      wallet_challenge jsonb, created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT 'infinity'
    )`);
    // sessions.id remains the durable account ID so existing jobs, quotes and
    // strategy history retain their foreign keys. Browser access is separate.
    await db.query(`ALTER TABLE ${table("sessions")}
      ADD COLUMN IF NOT EXISTS credentials_migrated boolean NOT NULL DEFAULT false,
      ALTER COLUMN expires_at SET DEFAULT 'infinity'`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${table("browser_credentials")} (
      id text PRIMARY KEY, account_id text NOT NULL REFERENCES ${table("sessions")}(id),
      token_hash text NOT NULL UNIQUE, previous_token_hash text,
      previous_valid_until timestamptz, revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now(),
      rotated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.query(`CREATE INDEX IF NOT EXISTS browser_credentials_account
      ON ${table("browser_credentials")}(account_id)`);
    // Import valid legacy credentials only once. Force their first request to
    // rotate and renew the old seven-day browser cookie, without reviving
    // expired credentials or resetting credentials already migrated.
    await db.query(`INSERT INTO ${table("browser_credentials")}(id,account_id,token_hash,rotated_at)
      SELECT id,id,token_hash,'epoch'::timestamptz FROM ${table("sessions")}
      WHERE NOT credentials_migrated AND expires_at > now()
      ON CONFLICT DO NOTHING`);
    await db.query(`UPDATE ${table("sessions")}
      SET credentials_migrated=true,expires_at='infinity'
      WHERE NOT credentials_migrated`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${table("wallet_accounts")} (
      wallet_address text PRIMARY KEY, account_id text UNIQUE NOT NULL REFERENCES ${table("sessions")}(id),
      verified_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${table("wallet_account_conflicts")} (
      wallet_address text PRIMARY KEY, account_ids jsonb NOT NULL,
      detected_at timestamptz NOT NULL DEFAULT now()
    )`);
    // Duplicate historical workspaces may contain independent reservations and
    // fills. Quarantine recovery rather than picking one or merging balances.
    await db.query(`INSERT INTO ${table("wallet_account_conflicts")}(wallet_address,account_ids)
      SELECT state->>'walletAddress',jsonb_agg(id ORDER BY id)
      FROM ${table("sessions")}
      WHERE state->>'walletAddress' IS NOT NULL
      GROUP BY state->>'walletAddress' HAVING count(*) > 1
      ON CONFLICT (wallet_address) DO UPDATE SET account_ids=EXCLUDED.account_ids`);
    await db.query(`INSERT INTO ${table("wallet_accounts")}(wallet_address,account_id)
      SELECT state->>'walletAddress',min(id)
      FROM ${table("sessions")}
      WHERE state->>'walletAddress' IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ${table("wallet_account_conflicts")} conflict
          WHERE conflict.wallet_address=state->>'walletAddress')
      GROUP BY state->>'walletAddress' HAVING count(*) = 1
      ON CONFLICT DO NOTHING`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${table("exit_jobs")} (
      id text PRIMARY KEY, session_id text NOT NULL REFERENCES ${table("sessions")}(id) ON DELETE CASCADE,
      run_id text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','done','cancelled')),
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.query(
      `CREATE INDEX IF NOT EXISTS exit_jobs_pending ON ${table("exit_jobs")}(created_at) WHERE status = 'queued'`,
    );
    await db.query(`CREATE TABLE IF NOT EXISTS ${table("worker_status")} (
      id integer PRIMARY KEY CHECK(id = 1), last_seen_at timestamptz NOT NULL, last_evaluated_at timestamptz, error text
    )`);
    await db.query(`ALTER TABLE ${table("worker_status")}
      ADD COLUMN IF NOT EXISTS market_prices jsonb NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS market_error text,
      ADD COLUMN IF NOT EXISTS market_fetched_at timestamptz`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${table("live_quotes")} (
      id text PRIMARY KEY, session_id text NOT NULL REFERENCES ${table("sessions")}(id) ON DELETE CASCADE,
      run_id text NOT NULL, item_id text NOT NULL, payload jsonb NOT NULL,
      status text NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','superseded','submitted','outcome_unknown','confirmed','failed')),
      transaction_signature text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await db.query(
      `CREATE INDEX IF NOT EXISTS live_quotes_owner ON ${table("live_quotes")}(session_id,run_id,item_id)`,
    );
    await db.query(`ALTER TABLE ${table("live_quotes")}
      ADD COLUMN IF NOT EXISTS signed_transaction text,
      ADD COLUMN IF NOT EXISTS dispatch_attempts integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS next_dispatch_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS dispatch_lease_token text,
      ADD COLUMN IF NOT EXISTS dispatch_lease_until timestamptz,
      ADD COLUMN IF NOT EXISTS last_dispatch_at timestamptz`);
    await db.query(`CREATE INDEX IF NOT EXISTS live_quotes_pending_dispatch
      ON ${table("live_quotes")}(next_dispatch_at)
      WHERE status IN ('submitted','outcome_unknown')`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${table("token_assets")} (
      id text PRIMARY KEY, mint text UNIQUE NOT NULL, asset jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await migrateAutomation(db);
    await migrateVaultExecution(db);
    await migrateGraphVault(db);
    await migrateExecutionBudgets(db);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export async function transaction<T>(
  fn: (db: PoolClient) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
