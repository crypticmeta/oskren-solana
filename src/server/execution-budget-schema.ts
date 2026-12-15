import type { PoolClient } from "pg";
import { table } from "./db";
export async function migrateExecutionBudgets(db: PoolClient) {
  await db.query(
    `ALTER TABLE ${table("automation_intents")} ADD COLUMN IF NOT EXISTS preparation_failures integer NOT NULL DEFAULT 0`,
  );
  await db.query(
    `CREATE TABLE IF NOT EXISTS ${table("execution_budgets")} (scope_id text PRIMARY KEY,account_id text NOT NULL REFERENCES ${table("sessions")}(id),owner_address text NOT NULL,executor_address text NOT NULL,deposited numeric(30,0) NOT NULL DEFAULT 0,spent numeric(30,0) NOT NULL DEFAULT 0,reserved numeric(30,0) NOT NULL DEFAULT 0,refunded numeric(30,0) NOT NULL DEFAULT 0,CHECK(deposited>=0 AND spent>=0 AND reserved>=0 AND refunded>=0 AND spent+reserved+refunded<=deposited))`,
  );
  await db.query(
    `CREATE TABLE IF NOT EXISTS ${table("execution_budget_deposits")} (deposit_id text PRIMARY KEY,scope_id text NOT NULL REFERENCES ${table("execution_budgets")}(scope_id),lamports numeric(30,0) NOT NULL CHECK(lamports>0))`,
  );
  await db.query(
    `CREATE TABLE IF NOT EXISTS ${table("execution_fee_reservations")} (id text PRIMARY KEY,scope_id text NOT NULL REFERENCES ${table("execution_budgets")}(scope_id),amount numeric(30,0) NOT NULL CHECK(amount>0),kind text NOT NULL,signature text UNIQUE,status text NOT NULL DEFAULT 'reserved',actual_fee numeric(30,0),evidence jsonb,created_at timestamptz NOT NULL DEFAULT now(), checked_at timestamptz)`,
  );
  await db.query(
    `CREATE TABLE IF NOT EXISTS ${table("execution_budget_requests")} (id text PRIMARY KEY,scope_id text NOT NULL REFERENCES ${table("execution_budgets")}(scope_id),account_id text NOT NULL,kind text NOT NULL,payload jsonb NOT NULL,status text NOT NULL DEFAULT 'ready',signature text UNIQUE,signed_transaction text,lease_until timestamptz,created_at timestamptz NOT NULL DEFAULT now(), checked_at timestamptz)`,
  );
  await db.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS execution_budget_one_pending ON ${table("execution_budget_requests")}(scope_id) WHERE status IN ('authorized','submitted','outcome_unknown')`,
  );
  await db.query(
    `ALTER TABLE ${table("execution_budgets")} ADD COLUMN IF NOT EXISTS protected_lamports numeric(30,0) NOT NULL DEFAULT 940880`,
  );
  await db.query(
    `ALTER TABLE ${table("execution_fee_reservations")} ADD COLUMN IF NOT EXISTS checked_at timestamptz`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS execution_budgets_owner ON ${table("execution_budgets")}(account_id)`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS execution_budget_dispatch ON ${table("execution_budget_requests")}(created_at) WHERE status IN ('authorized','submitted','outcome_unknown')`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS execution_fee_pending ON ${table("execution_fee_reservations")}(checked_at,created_at) WHERE status='reserved'`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS automation_execution_attempts_signature ON ${table("automation_execution_attempts")}(signature)`,
  );
  await db.query(
    `ALTER TABLE ${table("execution_budget_requests")} ADD COLUMN IF NOT EXISTS broadcast_admitted boolean NOT NULL DEFAULT false`,
  );
  await db.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS execution_budget_one_authorized ON ${table("execution_budget_requests")}(scope_id) WHERE status IN ('authorized','submitted','outcome_unknown')`,
  );
}
