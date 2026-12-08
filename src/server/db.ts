import "dotenv/config";
import { Pool, type PoolClient } from "pg";

const schema = process.env.DB_SCHEMA || "exit_engine";
if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema))
  throw new Error("Invalid DB_SCHEMA");
export const table = (
  name:
    "sessions" | "exit_jobs" | "worker_status" | "live_quotes" | "token_assets",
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
      updated_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
    )`);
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
    await db.query(`CREATE TABLE IF NOT EXISTS ${table("token_assets")} (
      id text PRIMARY KEY, mint text UNIQUE NOT NULL, asset jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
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
