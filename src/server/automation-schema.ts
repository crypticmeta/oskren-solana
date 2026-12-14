import type { PoolClient } from "pg";
import { table } from "./db";

/** Kept in the application's migration transaction with the legacy account FKs. */
export async function migrateAutomation(db: PoolClient) {
  await db.query(`CREATE TABLE IF NOT EXISTS ${table("automation_price_history")} (
    asset_id text NOT NULL, source text NOT NULL CHECK(source IN ('coingecko','replay')),
    observed_at timestamptz NOT NULL, observation jsonb NOT NULL,
    PRIMARY KEY(asset_id,source,observed_at)
  )`);
  await db.query(`CREATE TABLE IF NOT EXISTS ${table("automation_strategies")} (
    id text PRIMARY KEY,
    account_id text NOT NULL REFERENCES ${table("sessions")}(id),
    definition jsonb NOT NULL, runtime jsonb NOT NULL,
    execution_mode text NOT NULL CHECK(execution_mode IN ('paper','wallet')),
    revision integer NOT NULL DEFAULT 0 CHECK(revision >= 0),
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await db.query(`CREATE INDEX IF NOT EXISTS automation_strategies_owner
    ON ${table("automation_strategies")}(account_id,created_at)`);
  await db.query(`UPDATE ${table("sessions")} accounts SET state=jsonb_set(state,'{hasAutomations}','true'::jsonb)
    WHERE state->>'hasAutomations' IS DISTINCT FROM 'true'
      AND EXISTS (SELECT 1 FROM ${table("automation_strategies")} strategy WHERE strategy.account_id=accounts.id)`);
  await db.query(`CREATE TABLE IF NOT EXISTS ${table("automation_intents")} (
    id text PRIMARY KEY, strategy_id text NOT NULL REFERENCES ${table("automation_strategies")}(id),
    account_id text NOT NULL REFERENCES ${table("sessions")}(id),
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','submitted','outcome_unknown','confirmed','failed','cancelled')),
    result jsonb, execution jsonb,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  await db.query(`CREATE INDEX IF NOT EXISTS automation_intents_pending
    ON ${table("automation_intents")}(created_at) WHERE status IN ('queued','submitted','outcome_unknown')`);
  await db.query(`CREATE TABLE IF NOT EXISTS ${table("automation_events")} (
    id bigserial PRIMARY KEY, account_id text NOT NULL REFERENCES ${table("sessions")}(id),
    strategy_id text NOT NULL REFERENCES ${table("automation_strategies")}(id),
    type text NOT NULL, message text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await db.query(`CREATE INDEX IF NOT EXISTS automation_events_owner
    ON ${table("automation_events")}(account_id,id DESC)`);
}
