import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  ASSETS,
  createDemoState,
  createReplayState,
  type AppState,
} from "../core";
import { pool, table, transaction } from "./db";
import { AppError } from "./errors";
import { observationMaxAgeSeconds } from "./config";
import { canonicalOrigin } from "./config";
import { replayFixturesEnabled } from "./replay-policy";
import { overlayMarketSnapshot } from "./market-snapshot";
import { loadCatalogAssets } from "./token-catalog";
import { automationAssetIds } from "../core/automation";

const COOKIE = "exit_engine_session";
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const ROTATION_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
export type SessionContext = {
  /** Permanent account/state ID. It is never a browser credential ID. */
  id: string;
  credentialId: string;
  setCookie?: string;
};

export function createInitialState(
  ownerId: string,
  nowMs = Date.now(),
): AppState {
  return replayFixturesEnabled()
    ? createReplayState(ownerId, nowMs)
    : createDemoState(ownerId, nowMs);
}

/** Keep the portfolio and its history while retiring the former public replay mode. */
export function upgradeDemoMarket(state: AppState): boolean {
  if (state.market.mode !== "replay" || replayFixturesEnabled()) return false;
  const at = new Date().toISOString();
  state.prices = {};
  state.market = { mode: "live", updatedAt: null };
  for (const run of state.runs) {
    const plan = state.plans.find((value) => value.id === run.planId);
    if (
      run.executionMode === "wallet" ||
      plan?.executionMode === "wallet" ||
      !["queued", "processing", "partial", "failed"].includes(run.status)
    )
      continue;
    let unfinished = false;
    for (const item of run.items) {
      if (!["queued", "simulating", "failed"].includes(item.status)) continue;
      item.status = "failed";
      item.error =
        "This practice exit used sample prices. Create a new rule to use live prices.";
      unfinished = true;
    }
    if (!unfinished) continue;
    run.status = run.items.some((item) => item.status === "simulated")
      ? "partial"
      : "failed";
    run.updatedAt = at;
    if (plan) {
      plan.status = run.status;
      plan.updatedAt = at;
    }
  }
  state.activity.push({
    id: randomUUID(),
    at,
    type: "market.live-upgrade",
    message:
      "Your practice portfolio now uses live market prices. Practice trades do not move wallet funds.",
  });
  return true;
}

function tokenHash(token: string) {
  const secret = process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === "production" && (!secret || secret.length < 32))
    throw new Error("SESSION_SECRET must be configured");
  return secret
    ? createHmac("sha256", secret).update(token).digest("hex")
    : createHash("sha256").update(token).digest("hex");
}

function sessionCookie(token: string, origin: string) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}${origin.startsWith("https:") ? "; Secure" : ""}`;
}

/** Revoke browser access without changing account, strategy or execution state. */
export async function revokeCredential(
  accountId: string,
  credentialId: string,
) {
  const result = await pool.query(
    `UPDATE ${table("browser_credentials")} SET revoked_at=now()
      WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL`,
    [credentialId, accountId],
  );
  return Boolean(result.rowCount);
}

export async function revokeAllCredentials(accountId: string) {
  await pool.query(
    `UPDATE ${table("browser_credentials")} SET revoked_at=now()
      WHERE account_id=$1 AND revoked_at IS NULL`,
    [accountId],
  );
}

export async function getSession(request: Request): Promise<SessionContext> {
  const origin = canonicalOrigin(request);
  const cookie = (request.headers.get("cookie") || "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(COOKIE + "="));
  const token = cookie?.slice(COOKIE.length + 1);
  if (token && TOKEN_PATTERN.test(token)) {
    const hash = tokenHash(token);
    const result = await pool.query(
      `SELECT account.id,account.state->'market'->>'mode' AS market_mode,
        credential.id AS credential_id,credential.rotated_at,
        credential.token_hash=$1 AS current_token
      FROM ${table("browser_credentials")} credential
      JOIN ${table("sessions")} account ON account.id=credential.account_id
      WHERE credential.revoked_at IS NULL AND
        (credential.token_hash=$1 OR
          (credential.previous_token_hash=$1 AND credential.previous_valid_until>now()))`,
      [hash],
    );
    if (result.rowCount) {
      const row = result.rows[0];
      if (row.market_mode === "replay" && !replayFixturesEnabled()) {
        await lockedState(row.id, async (state) => {
          upgradeDemoMarket(state);
        });
      }
      let setCookie: string | undefined;
      if (
        row.current_token &&
        Date.now() - new Date(row.rotated_at).getTime() >= ROTATION_INTERVAL_MS
      ) {
        const rotated = randomBytes(32).toString("hex");
        // Only one concurrent request rotates. Requests already in flight can
        // finish with the previous token during a short, bounded grace period.
        const changed = await pool.query(
          `UPDATE ${table("browser_credentials")}
          SET previous_token_hash=token_hash,previous_valid_until=now()+interval '5 minutes',
            token_hash=$3,rotated_at=now(),last_seen_at=now()
          WHERE id=$1 AND token_hash=$2 AND revoked_at IS NULL`,
          [row.credential_id, hash, tokenHash(rotated)],
        );
        if (changed.rowCount) setCookie = sessionCookie(rotated, origin);
      } else {
        await pool.query(
          `UPDATE ${table("browser_credentials")} SET last_seen_at=now()
          WHERE id=$1 AND last_seen_at<now()-interval '1 day'`,
          [row.credential_id],
        );
      }
      return {
        id: row.id,
        credentialId: row.credential_id,
        ...(setCookie ? { setCookie } : {}),
      };
    }
  }
  const nextToken = randomBytes(32).toString("hex");
  const id = randomUUID();
  const credentialId = randomUUID();
  await transaction(async (db) => {
    await db.query(
      `INSERT INTO ${table("sessions")}(id, token_hash, state,credentials_migrated) VALUES ($1,$2,$3,true)`,
      [id, tokenHash(nextToken), JSON.stringify(createInitialState(id))],
    );
    await db.query(
      `INSERT INTO ${table("browser_credentials")}(id,account_id,token_hash) VALUES ($1,$2,$3)`,
      [credentialId, id, tokenHash(nextToken)],
    );
  });
  return {
    id,
    credentialId,
    setCookie: sessionCookie(nextToken, origin),
  };
}

/** Rehydrate metadata from the authoritative catalog, never a persisted client label. */
async function hydrateAssets(
  state: AppState,
  db: Pick<PoolClient, "query"> = pool,
) {
  const ids = new Set(ASSETS.map((asset) => asset.id));
  if (state.hasAutomations) {
    const automations = await db.query(
      `SELECT definition FROM ${table("automation_strategies")} WHERE account_id=$1`,
      [state.ownerId],
    );
    for (const row of automations.rows)
      for (const id of automationAssetIds(row.definition)) ids.add(id);
  }
  for (const asset of state.assets || []) ids.add(asset.id);
  for (const id of Object.keys(state.portfolio?.balances || {})) ids.add(id);
  for (const basket of state.baskets)
    for (const id of basket.assetIds) ids.add(id);
  for (const plan of state.plans) {
    ids.add(plan.signalId);
    for (const node of plan.flow?.nodes || []) {
      if (node.type === "signal") ids.add(node.assetId);
      if (node.type === "buy" || node.type === "sell")
        for (const id of node.assetIds) ids.add(id);
    }
  }
  const wanted = [...ids];
  state.assets = wanted.some((id) => id.startsWith("solana:"))
    ? await loadCatalogAssets(wanted, db)
    : ASSETS.map((asset) => ({ ...asset }));
}

export async function lockedState<T>(
  sessionId: string,
  fn: (state: AppState, db: PoolClient) => Promise<T>,
): Promise<T> {
  return transaction(async (db) => {
    const result = await db.query(
      `SELECT state FROM ${table("sessions")} WHERE id=$1 FOR UPDATE`,
      [sessionId],
    );
    if (!result.rowCount)
      throw new AppError(
        401,
        "Workspace not found. Reconnect your wallet to recover access.",
      );
    const state = result.rows[0].state as AppState;
    await hydrateAssets(state, db);
    await overlayMarketSnapshot(state, db);
    const outcome = await fn(state, db);
    await db.query(
      `UPDATE ${table("sessions")} SET state=$2, updated_at=now() WHERE id=$1`,
      [sessionId, JSON.stringify(state)],
    );
    return outcome;
  });
}

export async function readState(sessionId: string): Promise<AppState> {
  const result = await pool.query(
    `SELECT state FROM ${table("sessions")} WHERE id=$1`,
    [sessionId],
  );
  if (!result.rowCount)
    throw new AppError(
      401,
      "Workspace not found. Reconnect your wallet to recover access.",
    );
  const state = result.rows[0].state as AppState;
  // Display metadata and capabilities come from the registry, including for old sessions.
  await hydrateAssets(state);
  await overlayMarketSnapshot(state);
  state.market.maxObservationAgeSeconds = observationMaxAgeSeconds();
  const heartbeat = await pool.query(
    `SELECT last_seen_at, last_evaluated_at, error FROM ${table("worker_status")} WHERE id=1`,
  );
  if (heartbeat.rowCount) {
    const row = heartbeat.rows[0];
    state.worker = {
      lastSeenAt: row.last_seen_at.toISOString(),
      lastEvaluatedAt: row.last_evaluated_at?.toISOString() || null,
      status:
        row.error || Date.now() - row.last_seen_at.getTime() > 15000
          ? "error"
          : "healthy",
      ...(row.error ? { error: row.error } : {}),
    };
  }
  return state;
}
