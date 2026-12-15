import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { z } from "zod";
import type { PoolClient } from "pg";
import {
  automationDefinitionSchema,
  automationAssetIds,
  automationMetricKey,
  armAutomation,
  controlAutomation,
  createAutomationRuntime,
  settleAutomationIntent,
  cancelAutomationIntent,
  evaluateAutomationPredicate,
  unknownAutomationControls,
  transitionAutomation,
  type AutomationDefinition,
  type AutomationRuntime,
  type AutomationIntent,
  type AutomationContext,
  type AutomationPredicate,
} from "../core/automation";
import {
  simulatePaperPurchase,
  simulatePaperSale,
  prepareEntryFunding,
  evaluateCondition,
} from "../core/engine";
import { getAsset } from "../core/registry";
import type { AppState } from "../core/types";
import { pool, table, transaction } from "./db";
import { lockedState } from "./session";
import { AppError } from "./errors";
import { observationMaxAgeSeconds } from "./config";
import { mergeCatalogAssets } from "./token-catalog";

export interface StoredAutomation {
  id: string;
  definition: AutomationDefinition;
  runtime: AutomationRuntime;
  executionMode: "paper" | "wallet";
  revision: number;
  createdAt: string;
  sourcePlanId?: string;
}
const idSchema = z.string().uuid();
const Money = Decimal.clone({ precision: 100, rounding: Decimal.ROUND_DOWN });
const requestSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("create"),
      mode: z.enum(["paper", "wallet"]).optional(),
      id: idSchema.optional(),
      definition: automationDefinitionSchema,
      executionMode: z.enum(["paper", "wallet"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("update"),
      mode: z.enum(["paper", "wallet"]).optional(),
      id: idSchema,
      revision: z.number().int().nonnegative(),
      definition: automationDefinitionSchema,
    })
    .strict(),
  z
    .object({
      type: z.enum(["arm", "pause", "resume", "stop", "exit"]),
      mode: z.enum(["paper", "wallet"]).optional(),
      id: idSchema,
      revision: z.number().int().nonnegative(),
    })
    .strict(),
]);
function asAutomation(row: Record<string, unknown>): StoredAutomation {
  return {
    id: String(row.id),
    definition: row.definition as AutomationDefinition,
    runtime: row.runtime as AutomationRuntime,
    executionMode: (row.execution_mode ?? "paper") as "paper" | "wallet",
    revision: Number(row.revision),
    createdAt: String(row.created_at),
    sourcePlanId: row.source_plan_id ? String(row.source_plan_id) : undefined,
  };
}
export { automationAssetIds } from "../core/automation";

async function log(
  db: PoolClient,
  owner: string,
  strategy: string,
  type: string,
  message: string,
) {
  await db.query(
    `INSERT INTO ${table("automation_events")}(account_id,strategy_id,type,message) VALUES($1,$2,$3,$4)`,
    [owner, strategy, type, message],
  );
}
export async function listAutomations(
  owner: string,
  db: Pick<PoolClient, "query"> = pool,
  mode?: "paper" | "wallet",
) {
  const strategies = await db.query(
    `SELECT * FROM ${table("automation_strategies")} WHERE account_id=$1 AND ($2::text IS NULL OR COALESCE(execution_mode,'paper')=$2) ORDER BY created_at DESC LIMIT 200`,
    [owner, mode ?? null],
  );
  const intents = await db.query(
    `SELECT id,strategy_id,payload,status,result,created_at FROM ${table("automation_intents")} WHERE account_id=$1 AND ($2::text IS NULL OR strategy_id IN (SELECT id FROM ${table("automation_strategies")} WHERE account_id=$1 AND COALESCE(execution_mode,'paper')=$2)) ORDER BY created_at DESC LIMIT 100`,
    [owner, mode ?? null],
  );
  const events = await db.query(
    `SELECT id,strategy_id,type,message,created_at FROM ${table("automation_events")} WHERE account_id=$1 AND ($2::text IS NULL OR strategy_id IN (SELECT id FROM ${table("automation_strategies")} WHERE account_id=$1 AND COALESCE(execution_mode,'paper')=$2)) ORDER BY id DESC LIMIT 100`,
    [owner, mode ?? null],
  );
  const vaultRequests = await db.query(
    `SELECT id,strategy_id,status,execution->>'signature' AS signature,payload->'summary' AS summary,activation,created_at FROM ${table("automation_vault_requests")} WHERE account_id=$1 AND ($2::text IS NULL OR strategy_id IN (SELECT id FROM ${table("automation_strategies")} WHERE account_id=$1 AND COALESCE(execution_mode,'paper')=$2)) ORDER BY created_at DESC LIMIT 30`,
    [owner, mode ?? null],
  );
  return {
    strategies: strategies.rows.map(asAutomation),
    intents: intents.rows,
    events: events.rows,
    vaultRequests: vaultRequests.rows,
  };
}
export async function automationCommand(owner: string, input: unknown) {
  const command = requestSchema.parse(input);
  await lockedState(owner, async (state, db) => {
    if (command.type === "create") {
      if (command.mode && command.mode !== command.executionMode)
        throw new AppError(
          409,
          "The selected mode does not match this strategy.",
        );
      if (command.id) {
        const existing = await db.query(
          `SELECT * FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
          [command.id, owner],
        );
        if (existing.rowCount) {
          const saved = asAutomation(existing.rows[0]);
          if (
            saved.runtime.status === "draft" &&
            saved.executionMode === command.executionMode &&
            isDeepStrictEqual(saved.definition, command.definition)
          )
            return;
          throw new AppError(
            409,
            "This draft changed. Refresh before trying again.",
          );
        }
      }
      const count = await db.query(
        `SELECT count(*)::integer AS total FROM ${table("automation_strategies")} WHERE account_id=$1`,
        [owner],
      );
      if (count.rows[0].total >= 200)
        throw new AppError(409, "This account already has 200 strategies.");
      await validateDefinition(state, command.definition, db);
      state.hasAutomations = true;
      const id = command.id ?? randomUUID();
      const inserted = await db.query(
        `INSERT INTO ${table("automation_strategies")}(id,account_id,definition,runtime,execution_mode) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING RETURNING id`,
        [
          id,
          owner,
          JSON.stringify(command.definition),
          JSON.stringify(createAutomationRuntime(id)),
          command.executionMode,
        ],
      );
      if (!inserted.rowCount)
        throw new AppError(
          409,
          "This draft identifier is unavailable. Start a new draft.",
        );
      await log(
        db,
        owner,
        id,
        "created",
        "Strategy saved as a draft. It has no expiry unless you set an end date.",
      );
      return;
    }
    const selected = await db.query(
      `SELECT * FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
      [command.id, owner],
    );
    if (!selected.rowCount) throw new AppError(404, "Strategy not found.");
    const strategy = asAutomation(selected.rows[0]);
    if (strategy.sourcePlanId)
      throw new AppError(
        409,
        "Use the parent graph controls for this allocation. Vault withdrawal and revocation remain available.",
      );
    if (command.mode && command.mode !== strategy.executionMode)
      throw new AppError(409, "This strategy belongs to a different mode.");
    const replayedUpdate =
      command.type === "update" &&
      strategy.revision === command.revision + 1 &&
      isDeepStrictEqual(strategy.definition, command.definition);
    // A confirmation may win the lock just before Cancel arrives. Honour the
    // exact activation revision so cancellation still stops that new monitor.
    const confirmedActivation =
      command.type === "stop" && strategy.revision === command.revision + 1
        ? await db.query(
            `SELECT 1 FROM ${table("automation_vault_requests")} WHERE strategy_id=$1 AND activation->>'status'='activated' AND (activation->>'revision')::integer=$2 LIMIT 1`,
            [strategy.id, command.revision],
          )
        : null;
    if (
      strategy.revision !== command.revision &&
      !replayedUpdate &&
      !confirmedActivation?.rowCount
    )
      throw new AppError(
        409,
        "This strategy changed. Refresh before trying again.",
      );
    let runtime = strategy.runtime;
    if (command.type === "stop") {
      // Strategy lock serializes cancellation with confirmation-driven activation.
      await db.query(
        `UPDATE ${table("automation_vault_requests")} SET activation=activation || '{"status":"cancelled"}'::jsonb,updated_at=now() WHERE strategy_id=$1 AND activation->>'status'='pending'`,
        [strategy.id],
      );
    }
    if (command.type === "update") {
      if (runtime.status !== "draft")
        throw new AppError(
          409,
          "Create a new draft to change an armed strategy's trading permissions.",
        );
      const approval = await db.query(
        `SELECT 1 FROM ${table("automation_vault_requests")} WHERE strategy_id=$1 AND payload->'summary'->>'operation'='initialize' LIMIT 1`,
        [strategy.id],
      );
      if (approval.rowCount)
        throw new AppError(
          409,
          "This strategy already has a prepared vault permission. Create a new draft to change it; the existing vault can still be revoked or withdrawn.",
        );
      if (replayedUpdate) return;
      await validateDefinition(state, command.definition, db);
      await db.query(
        `UPDATE ${table("automation_strategies")} SET definition=$2,revision=revision+1,updated_at=now() WHERE id=$1`,
        [strategy.id, JSON.stringify(command.definition)],
      );
      return;
    }
    if (command.type === "arm" || command.type === "resume") {
      if (!state.portfolio && strategy.executionMode === "paper")
        throw new AppError(
          409,
          "Load a Demo portfolio before starting a Demo strategy.",
        );
      if (strategy.executionMode === "wallet") {
        // Custody-specific authorisation is checked by the execution adapter before arming.
        const { requireAutomationAuthority, requireStrategyExecutionBudget } =
          await import("./automation-execution");
        if (command.type === "arm") {
          const { requireAutomationFunding } =
            await import("./automation-execution");
          await requireAutomationFunding(owner, strategy, db);
        } else await requireAutomationAuthority(owner, strategy, db);
        await requireStrategyExecutionBudget(db, owner, strategy.id);
      }
    }
    try {
      if (command.type === "arm") runtime = armAutomation(runtime);
      else if (command.type === "exit") {
        if (BigInt(runtime.positionAtomic) === 0n)
          throw new AppError(
            409,
            "This strategy has no acquired position to exit.",
          );
        if (strategy.executionMode === "wallet") {
          const { requireAutomationAuthority, requireStrategyExecutionBudget } =
            await import("./automation-execution");
          await requireAutomationAuthority(owner, strategy, db);
          await requireStrategyExecutionBudget(db, owner, strategy.id);
        }
        runtime = {
          ...runtime,
          status: "stopped",
          exitRequested: true,
          nextDueAt: null,
        };
      } else runtime = controlAutomation(runtime, command.type);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        409,
        error instanceof Error ? error.message : "This action is unavailable.",
      );
    }
    if (
      command.type === "stop" ||
      command.type === "pause" ||
      command.type === "exit"
    ) {
      // Submitted transactions always reconcile. A control may cancel only unsent work.
      const cancelled = await db.query(
        `UPDATE ${table("automation_intents")} SET status='cancelled',updated_at=now() WHERE strategy_id=$1 AND status='queued' RETURNING id`,
        [strategy.id],
      );
      if (cancelled.rows.some((row) => row.id === runtime.pendingIntent?.id))
        runtime.pendingIntent = null;
    }
    await db.query(
      `UPDATE ${table("automation_strategies")} SET runtime=$2,revision=revision+1,updated_at=now() WHERE id=$1`,
      [strategy.id, JSON.stringify(runtime)],
    );
    await log(
      db,
      owner,
      strategy.id,
      command.type,
      command.type === "stop"
        ? "Stopped future trades. Holdings remain; submitted transactions still reconcile."
        : `Strategy ${command.type === "arm" ? "armed" : command.type === "exit" ? "scheduled to exit its acquired position" : command.type === "pause" ? "paused" : "resumed"}.`,
    );
  });
  return listAutomations(owner, pool, command.mode);
}
async function validateDefinition(
  state: AppState,
  definition: AutomationDefinition,
  db: PoolClient,
) {
  await mergeCatalogAssets(state, automationAssetIds(definition), db);
  const target = getAsset(definition.action.assetId, state.assets);
  if (!target?.canSell || !target.mint)
    throw new AppError(400, "Choose a supported Solana token to trade.");
  for (const predicate of definitionPredicates(definition)) {
    if (predicate.type === "metric" && predicate.metric === "liquidityUsd")
      throw new AppError(
        400,
        "Liquidity conditions are unavailable until a pool-specific liquidity data source is configured.",
      );
    if (
      predicate.type === "metric" &&
      predicate.metric === "strategyPnlPct" &&
      (definition.action.type === "sell" ||
        (definition.action.type === "dca" &&
          definition.action.direction === "sell"))
    )
      throw new AppError(
        400,
        "Strategy P&L requires holdings acquired by this strategy. A sell-only strategy has no verified purchase cost basis.",
      );
  }
  if (definition.expiresAt && Date.parse(definition.expiresAt) <= Date.now())
    throw new AppError(400, "Choose a future end date or leave it unset.");
}

function definitionPredicates(
  definition: AutomationDefinition,
): AutomationPredicate[] {
  const predicates: AutomationPredicate[] = [];
  function visit(predicate: AutomationPredicate) {
    predicates.push(predicate);
    if (predicate.type === "and" || predicate.type === "or")
      predicate.conditions.forEach(visit);
    else if (predicate.type === "not") visit(predicate.condition);
  }
  for (const key of ["start", "pause", "resume", "stop", "exit"] as const) {
    const trigger = definition[key];
    if (trigger) visit(trigger.condition);
  }
  if (definition.runWhile) visit(definition.runWhile);
  return predicates;
}

/** Price history records observed provider data; missing intervals stay missing. */
async function priceHistoryFor(
  state: AppState,
  strategy: StoredAutomation,
  nowMs: number,
  db: Pick<PoolClient, "query">,
): Promise<NonNullable<AutomationContext["priceHistory"]>> {
  const requested = new Map<
    string,
    { asset_id: string; source: string; target_at: string }
  >();
  for (const predicate of definitionPredicates(strategy.definition))
    if (predicate.type === "price_change") {
      const source = state.prices[predicate.assetId]?.source;
      if (source)
        requested.set(`${predicate.assetId}:${predicate.windowSeconds}`, {
          asset_id: predicate.assetId,
          source,
          target_at: new Date(
            nowMs - predicate.windowSeconds * 1000,
          ).toISOString(),
        });
    }
  if (!requested.size) return {};
  const wantedAssets = new Set(
    [...requested.values()].map((value) => value.asset_id),
  );
  const observations = Object.entries(state.market.error ? {} : state.prices)
    .filter(
      ([assetId, value]) =>
        wantedAssets.has(assetId) &&
        value.assetId === assetId &&
        value.priceUsd !== null &&
        value.observedAt &&
        Number.isFinite(Date.parse(value.observedAt)) &&
        Date.parse(value.observedAt) <= nowMs + 5000,
    )
    .map(([, value]) => value);
  if (observations.length)
    await db.query(
      `INSERT INTO ${table("automation_price_history")}(asset_id,source,observed_at,observation)
     SELECT observation->>'assetId',observation->>'source',(observation->>'observedAt')::timestamptz,observation
     FROM jsonb_array_elements($1::jsonb) AS observation ON CONFLICT DO NOTHING`,
      [JSON.stringify(observations)],
    );
  const result = await db.query(
    `SELECT recent.observation FROM jsonb_to_recordset($1::jsonb)
       AS wanted(asset_id text,source text,target_at timestamptz)
     JOIN LATERAL (
       SELECT observation FROM ${table("automation_price_history")} h
       WHERE h.asset_id=wanted.asset_id AND h.source=wanted.source
         AND h.observed_at<=wanted.target_at
         AND h.observed_at>=wanted.target_at-make_interval(secs => $2::int)
       ORDER BY h.observed_at DESC LIMIT 1
     ) recent ON true`,
    [JSON.stringify([...requested.values()]), observationMaxAgeSeconds()],
  );
  const history: NonNullable<AutomationContext["priceHistory"]> = {};
  for (const row of result.rows)
    (history[row.observation.assetId] ||= []).push(row.observation);
  return history;
}

async function strategyPnl(
  state: AppState,
  strategy: StoredAutomation,
  nowMs: number,
  db: Pick<PoolClient, "query">,
): Promise<string | null> {
  const rows = await db.query(
    `SELECT payload,result FROM ${table("automation_intents")} WHERE strategy_id=$1 AND account_id=$2 AND status='confirmed'`,
    [strategy.id, state.ownerId],
  );
  let cost = 0n,
    acquired = 0n,
    sold = 0n,
    proceeds = 0n;
  const atomicValue = (value: unknown): bigint | null =>
    typeof value === "string" &&
    /^(0|[1-9]\d{0,19})$/.test(value) &&
    BigInt(value) <= 18_446_744_073_709_551_615n
      ? BigInt(value)
      : null;
  for (const row of rows.rows) {
    const payload = row.payload as AutomationIntent;
    if (payload.assetId !== strategy.definition.action.assetId) return null;
    const spent = atomicValue(row.result?.spentAtomic ?? payload.inputAtomic);
    const received = atomicValue(
      row.result?.receivedAtomic ?? row.result?.outputAtomic,
    );
    if (spent === null || received === null) return null;
    if (payload.kind === "buy") {
      cost += spent;
      acquired += received;
    } else {
      sold += spent;
      proceeds += received;
    }
  }
  if (cost <= 0n || sold > acquired) return null;
  const holding = acquired - sold;
  let marked = 0n;
  if (holding > 0n) {
    for (const assetId of [strategy.definition.action.assetId, "usd-coin"])
      if (
        evaluateCondition(
          {
            signalId: assetId,
            operator: "gte",
            threshold:
              "0.000000000000000000000000000000000000000000000000000000000001",
          },
          state.prices[assetId],
          nowMs,
          observationMaxAgeSeconds(),
        ).outcome === "unknown"
      )
        return null;
    const mark = simulatePaperSale(
      strategy.definition.action.assetId,
      holding.toString(),
      state.prices,
      nowMs,
      state.assets,
    );
    if (!mark.ok) return null;
    marked = BigInt(mark.proceedsUsdcAtomic);
  }
  // The ledger is denominated in USDC input/output. Network fees are excluded.
  return new Money((marked + proceeds - cost).toString())
    .div(cost.toString())
    .times(100)
    .toFixed(12);
}

export async function contextFor(
  state: AppState,
  nowMs: number,
  db: Pick<PoolClient, "query"> = pool,
  strategy?: StoredAutomation,
): Promise<AutomationContext> {
  const metrics: NonNullable<AutomationContext["metrics"]> = {};
  for (const observation of Object.values(state.prices)) {
    if (observation.source !== "coingecko") continue;
    for (const [field, metric] of [
      ["market_cap_usd", "marketCapUsd"],
      ["volume_24h_usd", "volume24hUsd"],
    ] as const) {
      const value = observation.metrics?.[field];
      if (value !== undefined)
        metrics[automationMetricKey(metric, observation.assetId)] = {
          value,
          observedAt: observation.observedAt,
          source: "coingecko",
        };
    }
  }
  let priceHistory: AutomationContext["priceHistory"];
  if (strategy) {
    priceHistory = await priceHistoryFor(state, strategy, nowMs, db);
    if (
      definitionPredicates(strategy.definition).some(
        (predicate) =>
          predicate.type === "metric" && predicate.metric === "strategyPnlPct",
      )
    ) {
      const value = await strategyPnl(state, strategy, nowMs, db);
      if (value !== null)
        metrics[automationMetricKey("strategyPnlPct")] = {
          value,
          observedAt: new Date(nowMs).toISOString(),
          source: "ledger",
        };
    }
  }
  return {
    nowMs,
    prices: state.market.error ? {} : state.prices,
    metrics: state.market.error ? {} : metrics,
    priceHistory,
    maxObservationAgeSeconds: observationMaxAgeSeconds(),
  };
}
export async function automationTick(
  nowMs = Date.now(),
  limit = 100,
  executionMode?: "wallet" | "paper",
) {
  if (
    !Number.isFinite(nowMs) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new Error("Invalid automation evaluation batch.");
  const selected = await pool.query(
    `SELECT id,account_id FROM ${table("automation_strategies")} WHERE ($2::text IS NULL OR execution_mode=$2) AND (
      runtime->>'status' IN ('armed','running','paused')
      OR jsonb_typeof(runtime->'pendingIntent')='object'
      OR runtime->>'exitRequested'='true'
      OR (runtime->>'positionAtomic'<>'0' AND definition ? 'exit')
      OR (runtime->>'status'='completed' AND definition ? 'repeat'
        AND runtime->'cycle'<definition->'repeat'->'maxCycles'
        AND runtime->>'spentAtomic'<>COALESCE(definition->>'lifetimeBudgetAtomic','')))
      ORDER BY updated_at,id LIMIT $1`,
    [limit, executionMode ?? null],
  );
  let failed = 0;
  for (const row of selected.rows) {
    try {
      await lockedState(row.account_id, async (state, db) => {
        const current = await db.query(
          `SELECT * FROM ${table("automation_strategies")} WHERE id=$1 FOR UPDATE`,
          [row.id],
        );
        const strategy = asAutomation(current.rows[0]);
        const context = await contextFor(state, nowMs, db, strategy);
        const transition = transitionAutomation(
          strategy.definition,
          strategy.runtime,
          context,
        );
        let runtime = transition.runtime;
        for (const intent of transition.intents) {
          await db.query(
            `INSERT INTO ${table("automation_intents")}(id,strategy_id,account_id,payload) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING`,
            [intent.id, strategy.id, row.account_id, JSON.stringify(intent)],
          );
        }
        let pending = runtime.pendingIntent;
        if (
          pending &&
          pending.reason !== "exit" &&
          ["stopped", "paused"].includes(runtime.status)
        ) {
          const cancelled = await db.query(
            `UPDATE ${table("automation_intents")} SET status='cancelled',updated_at=now() WHERE id=$1 AND status='queued' RETURNING id`,
            [pending.id],
          );
          if (cancelled.rowCount) {
            runtime = cancelAutomationIntent(runtime, pending.id, nowMs);
            pending = null;
          }
        }
        if (pending) {
          const stored = await db.query(
            `SELECT status FROM ${table("automation_intents")} WHERE id=$1 FOR UPDATE`,
            [pending.id],
          );
          const unknownControls = unknownAutomationControls(
            strategy.definition,
            context,
            runtime,
          );
          const runnable =
            pending.reason === "exit" ||
            (unknownControls.length === 0 &&
              (!strategy.definition.runWhile ||
                evaluateAutomationPredicate(
                  strategy.definition.runWhile,
                  context,
                ) === "true"));
          const fresh = [
            pending.kind === "buy" ? "usd-coin" : pending.assetId,
            pending.kind === "buy" ? pending.assetId : "usd-coin",
          ].every(
            (assetId) =>
              evaluateCondition(
                {
                  signalId: assetId,
                  operator: "gte",
                  threshold:
                    "0.000000000000000000000000000000000000000000000000000000000001",
                },
                context.prices[assetId],
                nowMs,
                observationMaxAgeSeconds(),
              ).outcome !== "unknown",
          );
          if (stored.rows[0]?.status === "queued" && (!fresh || !runnable))
            runtime.blockedReason = !fresh
              ? "Trade prices are missing or stale; waiting for fresh observations"
              : unknownControls.length
                ? `Waiting for fresh ${unknownControls.join("/")} condition data before trading`
                : "Waiting for the installment condition";
          if (
            stored.rows[0]?.status === "queued" &&
            runnable &&
            fresh &&
            strategy.executionMode === "paper"
          ) {
            const result = settlePaper(state, pending, nowMs);
            runtime = settleAutomationIntent(
              runtime,
              pending.id,
              result.ok
                ? {
                    status: "confirmed",
                    spentAtomic: pending.inputAtomic,
                    receivedAtomic: result.outputAtomic,
                  }
                : { status: "failed" },
              nowMs,
            );
            await db.query(
              `UPDATE ${table("automation_intents")} SET status=$2,result=$3,updated_at=now() WHERE id=$1`,
              [
                pending.id,
                result.ok ? "confirmed" : "failed",
                JSON.stringify({
                  ...result,
                  ...(result.ok
                    ? {
                        spentAtomic: pending.inputAtomic,
                        receivedAtomic: result.outputAtomic,
                      }
                    : {}),
                  simulated: true,
                  source: state.market.mode,
                }),
              ],
            );
            await log(
              db,
              row.account_id,
              strategy.id,
              result.ok ? "simulated" : "failed",
              result.ok
                ? `Demo ${pending.kind} simulated. Wallet funds were not moved.`
                : result.reason!,
            );
          }
        }
        if (runtime.status !== strategy.runtime.status)
          await log(
            db,
            row.account_id,
            strategy.id,
            runtime.status,
            `Strategy ${runtime.status}.`,
          );
        await db.query(
          `UPDATE ${table("automation_strategies")} SET runtime=$2,updated_at=now() WHERE id=$1`,
          [strategy.id, JSON.stringify(runtime)],
        );
      });
    } catch (error) {
      failed++;
      console.error("Automation evaluation failed", {
        strategyId: row.id,
        error: error instanceof Error ? error.name : "Unknown",
      });
      const message =
        "This strategy could not finish its latest evaluation. Automatic recovery will retry; existing transaction reservations remain in place.";
      try {
        await transaction(async (db) => {
          const stored = await db.query(
            `SELECT runtime FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
            [row.id, row.account_id],
          );
          if (!stored.rowCount) return;
          if (stored.rows[0].runtime.blockedReason !== message)
            await log(db, row.account_id, row.id, "evaluation_error", message);
          await db.query(
            `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{blockedReason}',to_jsonb($2::text)),updated_at=now() WHERE id=$1`,
            [row.id, message],
          );
        });
      } catch {
        console.error("Automation evaluation error could not be persisted", {
          strategyId: row.id,
        });
      }
    }
  }
  return { processed: selected.rowCount ?? 0, failed };
}
function settlePaper(
  state: AppState,
  intent: AutomationIntent,
  nowMs: number,
): { ok: boolean; outputAtomic?: string; reason?: string } {
  if (!state.portfolio)
    return { ok: false, reason: "Demo portfolio unavailable." };
  if (state.market.error)
    return {
      ok: false,
      reason:
        "Market observations are unavailable. Resume after fresh data returns.",
    };
  const portfolio =
    intent.kind === "buy"
      ? prepareEntryFunding(state.portfolio)
      : state.portfolio;
  const inputAssetId = intent.kind === "buy" ? "usd-coin" : intent.assetId;
  const available =
    BigInt(portfolio.balances[inputAssetId] || "0") -
    BigInt(portfolio.reserved[inputAssetId] || "0");
  if (available < BigInt(intent.inputAtomic))
    return { ok: false, reason: "Insufficient unreserved Demo balance." };
  const result =
    intent.kind === "buy"
      ? simulatePaperPurchase(
          intent.assetId,
          intent.inputAtomic,
          state.prices,
          nowMs,
          state.assets,
        )
      : simulatePaperSale(
          intent.assetId,
          intent.inputAtomic,
          state.prices,
          nowMs,
          state.assets,
        );
  if (!result.ok) return { ok: false, reason: result.reason };
  const outputAtomic =
    "receivedAtomic" in result
      ? result.receivedAtomic
      : result.proceedsUsdcAtomic;
  const outputAssetId = intent.kind === "buy" ? intent.assetId : "usd-coin";
  const output =
    BigInt(portfolio.balances[outputAssetId] || "0") + BigInt(outputAtomic);
  if (output > 18_446_744_073_709_551_615n)
    return { ok: false, reason: "Result exceeds the token integer limit." };
  portfolio.balances = {
    ...portfolio.balances,
    [inputAssetId]: (
      BigInt(portfolio.balances[inputAssetId] || "0") -
      BigInt(intent.inputAtomic)
    ).toString(),
    [outputAssetId]: output.toString(),
  };
  portfolio.paperModified = true;
  state.portfolio = portfolio;
  return { ok: true, outputAtomic };
}
