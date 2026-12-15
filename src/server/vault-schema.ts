import type { PoolClient } from "pg";
import { table } from "./db";

export async function migrateVaultExecution(db: PoolClient) {
  await db.query(
    `CREATE INDEX IF NOT EXISTS automation_strategies_owner_mode ON ${table("automation_strategies")}(account_id,execution_mode,created_at)`,
  );
  await db.query(
    `ALTER TABLE ${table("automation_intents")} ADD COLUMN IF NOT EXISTS lease_until timestamptz, ADD COLUMN IF NOT EXISTS lease_token text, ADD COLUMN IF NOT EXISTS signed_attempts integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now()`,
  );
  await db.query(
    `UPDATE ${table("automation_intents")} SET signed_attempts=1 WHERE execution IS NOT NULL AND signed_attempts=0`,
  );
  await db.query(`CREATE TABLE IF NOT EXISTS ${table("automation_execution_attempts")} (
    id bigserial PRIMARY KEY, intent_id text NOT NULL REFERENCES ${table("automation_intents")}(id),
    signature text NOT NULL, event_type text NOT NULL CHECK(event_type IN ('signed','failed','confirmed')),
    execution jsonb NOT NULL, evidence jsonb,
    created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(intent_id,signature,event_type)
  )`);
  await db.query(`CREATE TABLE IF NOT EXISTS ${table("automation_vault_requests")} (
    id text PRIMARY KEY, strategy_id text NOT NULL REFERENCES ${table("automation_strategies")}(id),
    account_id text NOT NULL REFERENCES ${table("sessions")}(id), payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','submitted','outcome_unknown','confirmed','failed')),
    execution jsonb, lease_until timestamptz,
    next_attempt_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await db.query(
    `ALTER TABLE ${table("automation_vault_requests")} ADD COLUMN IF NOT EXISTS lease_token text, ADD COLUMN IF NOT EXISTS activation jsonb`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS automation_vault_activation_pending ON ${table("automation_vault_requests")}(updated_at) WHERE status='confirmed' AND activation->>'status'='pending'`,
  );
  await db.query(
    `CREATE INDEX IF NOT EXISTS automation_vault_requests_pending ON ${table("automation_vault_requests")}(next_attempt_at) WHERE status IN ('submitted','outcome_unknown')`,
  );
}
