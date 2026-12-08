import { randomUUID } from "node:crypto";
import {
  evaluateCondition,
  simulatePaperSale,
  simulatePaperPurchase,
  type AppState,
  type ExitRun,
  type Prices,
} from "../core";
import { event } from "./commands";
import { pool, table } from "./db";
import { lockedState, upgradeDemoMarket } from "./session";
import { AppError } from "./errors";
import { observationMaxAgeSeconds } from "./config";

import { evaluateFlow } from "../core/flow";
import {
  checkedFlow,
  flowActions,
  triggeredFlowActions,
  updateFlowPlanStatus,
} from "./flow-plan";

export async function evaluateSession(
  sessionId: string,
  livePrices?: Prices,
  liveError?: string,
) {
  await lockedState(sessionId, async (state, db) => {
    const now = new Date().toISOString();
    upgradeDemoMarket(state);
    if (state.market.mode === "live") {
      if (
        livePrices &&
        Object.values(livePrices).every((value) => value.source === "coingecko")
      ) {
        state.prices = livePrices;
        state.market.updatedAt =
          Object.values(livePrices)[0]?.fetchedAt || null;
        delete state.market.error;
      } else if (livePrices) {
        state.prices = {};
        state.market.error =
          "Live market prices are unavailable. Please try again shortly.";
      } else if (liveError) state.market.error = liveError;
    }
    for (const plan of state.plans) {
      if (plan.status !== "active") continue;
      if (plan.flow) {
        try {
          const flow = checkedFlow(plan.flow);
          const evaluation = evaluateFlow(
            flow,
            state.prices,
            Date.now(),
            observationMaxAgeSeconds(),
          );
          plan.actionEvaluations = evaluation.actions;
          if (state.market.mode === "live" && state.market.error) {
            for (const action of flowActions(flow))
              plan.actionEvaluations[action.id] = {
                outcome: "unknown",
                reason:
                  "The live data source is unavailable. No trade can trigger.",
                evaluatedAt: now,
              };
          }
          const consumed = triggeredFlowActions(state, plan);
          const pending = flowActions(flow).filter(
            (action) => !consumed.has(action.id),
          );
          plan.lastEvaluation =
            pending
              .map((action) => plan.actionEvaluations![action.id])
              .find((value) => value.outcome === "true") ||
            pending
              .map((action) => plan.actionEvaluations![action.id])
              .find((value) => value.outcome === "unknown") ||
            pending.map((action) => plan.actionEvaluations![action.id])[0] ||
            plan.lastEvaluation;
          plan.actionRunIds ||= {};
          for (const action of pending) {
            const trigger = plan.actionEvaluations[action.id];
            if (trigger.outcome !== "true") continue;
            const allocations = plan.allocations.filter(
              (allocation) =>
                allocation.actionNodeId === action.id &&
                BigInt(allocation.saleAtomic) > 0n,
            );
            if (!allocations.length) continue;
            const run: ExitRun = {
              id: randomUUID(),
              planId: plan.id,
              actionNodeId: action.id,
              dataSource: state.market.mode,
              executionMode: plan.executionMode || "paper",
              direction: action.type === "buy" ? "entry" : "exit",
              ...(plan.executionMode === "wallet"
                ? { walletAddress: state.walletAddress }
                : {}),
              status:
                plan.executionMode === "wallet"
                  ? "awaiting_approval"
                  : "queued",
              trigger,
              createdAt: now,
              updatedAt: now,
              items: allocations.map((allocation) => ({
                id: randomUUID(),
                actionNodeId: action.id,
                assetId: allocation.assetId,
                direction: allocation.direction,
                ...(allocation.inputAssetId
                  ? { inputAssetId: allocation.inputAssetId }
                  : {}),
                quantityAtomic: allocation.saleAtomic,
                status:
                  plan.executionMode === "wallet"
                    ? "awaiting_approval"
                    : "queued",
                attempts: [],
              })),
            };
            state.runs.unshift(run);
            plan.actionRunIds[action.id] = run.id;
            plan.runId = run.id;
            await db.query(
              `INSERT INTO ${table("exit_jobs")}(id,session_id,run_id) VALUES($1,$2,$3) ON CONFLICT(run_id) DO NOTHING`,
              [randomUUID(), sessionId, run.id],
            );
            event(
              state,
              "exit.triggered",
              `${action.type === "buy" ? "Buy" : "Sell"} action met its connected condition. ${plan.executionMode === "wallet" ? "Review and approve each live swap in your wallet." : "Your practice trade is queued."}`,
              { planId: plan.id, runId: run.id },
            );
          }
          updateFlowPlanStatus(state, plan);
        } catch (cause) {
          delete plan.actionEvaluations;
          plan.lastEvaluation = {
            outcome: "unknown",
            reason:
              cause instanceof AppError
                ? cause.message
                : "The flow could not be evaluated. No action triggered.",
            evaluatedAt: now,
          };
        }
        plan.updatedAt = now;
        continue;
      }
      plan.lastEvaluation = evaluateCondition(
        plan,
        state.prices[plan.signalId],
        Date.now(),
        observationMaxAgeSeconds(),
      );
      plan.updatedAt = now;
      if (state.market.mode === "live" && state.market.error) {
        plan.lastEvaluation = {
          outcome: "unknown",
          reason: "The live data source is unavailable. No trade can trigger.",
          evaluatedAt: now,
        };
        continue;
      }
      if (plan.lastEvaluation.outcome !== "true" || plan.runId) continue;
      const run: ExitRun = {
        id: randomUUID(),
        planId: plan.id,
        dataSource: state.market.mode,
        executionMode: plan.executionMode || "paper",
        direction: plan.direction || "exit",
        ...(plan.executionMode === "wallet"
          ? { walletAddress: state.walletAddress }
          : {}),
        status:
          plan.executionMode === "wallet" ? "awaiting_approval" : "queued",
        trigger: plan.lastEvaluation,
        createdAt: now,
        updatedAt: now,
        items: plan.allocations
          .filter((a) => BigInt(a.saleAtomic) > 0n)
          .map((a) => ({
            id: randomUUID(),
            assetId: a.assetId,
            ...(a.direction ? { direction: a.direction } : {}),
            ...(a.inputAssetId ? { inputAssetId: a.inputAssetId } : {}),
            quantityAtomic: a.saleAtomic,
            status:
              plan.executionMode === "wallet" ? "awaiting_approval" : "queued",
            attempts: [],
          })),
      };
      state.runs.unshift(run);
      plan.status = "triggered";
      plan.runId = run.id;
      await db.query(
        `INSERT INTO ${table("exit_jobs")}(id,session_id,run_id) VALUES($1,$2,$3) ON CONFLICT(run_id) DO NOTHING`,
        [randomUUID(), sessionId, run.id],
      );
      event(
        state,
        "exit.triggered",
        `“${plan.name}” met its condition. ${plan.executionMode === "wallet" ? "Review and approve each live swap in your wallet." : "Your practice trade is queued."}`,
        { planId: plan.id, runId: run.id },
      );
    }
  });
}

export function settleRun(state: AppState, run: ExitRun) {
  const now = new Date().toISOString();
  const maxAgeMs = observationMaxAgeSeconds() * 1000;
  const valuationPrices: Prices = Object.fromEntries(
    Object.entries(state.prices).map(([id, observation]) => [
      id,
      observation.observedAt &&
      Date.now() - Date.parse(observation.observedAt) > maxAgeMs
        ? { ...observation, observedAt: null }
        : observation,
    ]),
  );
  const plan = state.plans.find((p) => p.id === run.planId);
  if (!plan || plan.status === "cancelled" || !state.portfolio) {
    run.status = "cancelled";
    return;
  }
  if (plan.executionMode === "wallet" || run.executionMode === "wallet") {
    run.status = "awaiting_approval";
    for (const item of run.items)
      if (item.status === "queued") item.status = "awaiting_approval";
    return;
  }
  const monitoringPaused = plan.status === "paused";
  run.status = "processing";
  for (const item of run.items) {
    if (item.status !== "queued") continue;
    const quantity = BigInt(item.quantityAtomic);
    const direction = item.direction || run.direction || "exit";
    const validDirection = direction === "entry" || direction === "exit";
    const entry = direction === "entry";
    const inputAssetId = item.inputAssetId || item.assetId;
    const balance = BigInt(state.portfolio.balances[inputAssetId] || "0");
    const held = BigInt(state.portfolio.reserved[inputAssetId] || "0");
    const result = !validDirection
      ? {
          ok: false as const,
          reason:
            "This trade has no valid frozen Buy or Sell direction. Cancel the unfinished rule and create it again.",
        }
      : (run.dataSource && run.dataSource !== state.market.mode) ||
          (state.market.mode === "live" && !run.dataSource)
        ? {
            ok: false as const,
            reason:
              "This practice exit used sample prices. Create a new rule to use live prices.",
          }
        : state.market.mode === "live" && state.market.error
          ? { ok: false as const, reason: "Live market data is unavailable." }
          : balance < quantity || held < quantity
            ? { ok: false as const, reason: "Reserved balance is unavailable." }
            : entry
              ? simulatePaperPurchase(
                  item.assetId,
                  item.quantityAtomic,
                  valuationPrices,
                  Date.now(),
                  state.assets,
                )
              : simulatePaperSale(
                  item.assetId,
                  item.quantityAtomic,
                  valuationPrices,
                  Date.now(),
                  state.assets,
                );
    if (!result.ok) {
      item.status = "failed";
      item.error = result.reason;
      item.attempts.push({
        at: now,
        outcome: "failed",
        dataSource: state.market.mode,
        reason: result.reason,
      });
      continue;
    }
    state.portfolio.balances[inputAssetId] = (balance - quantity).toString();
    state.portfolio.reserved[inputAssetId] = (held - quantity).toString();
    if ("receivedAtomic" in result) {
      state.portfolio.balances[item.assetId] = (
        BigInt(state.portfolio.balances[item.assetId] || "0") +
        BigInt(result.receivedAtomic)
      ).toString();
      item.receivedAtomic = result.receivedAtomic;
    } else {
      state.portfolio.paperUsdcAtomic = (
        BigInt(state.portfolio.paperUsdcAtomic) +
        BigInt(result.proceedsUsdcAtomic)
      ).toString();
      item.proceedsUsdcAtomic = result.proceedsUsdcAtomic;
    }
    state.portfolio.paperModified = true;
    item.status = "simulated";
    delete item.error;
    item.attempts.push({
      at: now,
      outcome: "simulated",
      dataSource: state.market.mode,
      tokenPriceUsd: result.tokenPriceUsd,
      usdcPriceUsd: result.usdcPriceUsd,
      tokenObservedAt: result.tokenObservedAt,
      usdcObservedAt: result.usdcObservedAt,
      ...("receivedAtomic" in result
        ? {
            receivedAtomic: result.receivedAtomic,
            spentUsdcAtomic: result.spentUsdcAtomic,
          }
        : { proceedsUsdcAtomic: result.proceedsUsdcAtomic }),
    });
  }
  const done = run.items.filter((i) => i.status === "simulated").length;
  const failed = run.items.some((i) => i.status === "failed");
  run.status = failed ? (done ? "partial" : "failed") : "simulated";
  run.updatedAt = now;
  plan.status = failed ? (done ? "partial" : "failed") : "completed";
  updateFlowPlanStatus(state, plan, monitoringPaused);
  plan.updatedAt = now;
  event(
    state,
    `exit.${run.status}`,
    failed
      ? `${done} of ${run.items.length} practice trades completed. Review the unfinished items before trying again.`
      : `${run.items.length === 1 ? "Your practice trade is complete" : `All ${run.items.length} practice trades completed`}. Your wallet funds were not moved.`,
    { planId: plan.id, runId: run.id },
  );
}

export async function processQueuedJobs(limit = 30) {
  await pool.query(
    `UPDATE ${table("exit_jobs")} j SET status='cancelled',updated_at=now() FROM ${table("sessions")} s WHERE j.session_id=s.id AND j.status='queued' AND s.expires_at<=now()`,
  );
  const jobs = await pool.query(
    `SELECT j.id,j.session_id,j.run_id FROM ${table("exit_jobs")} j JOIN ${table("sessions")} s ON s.id=j.session_id WHERE j.status='queued' AND s.expires_at>now() ORDER BY j.created_at LIMIT $1`,
    [limit],
  );
  for (const job of jobs.rows) {
    try {
      await lockedState(job.session_id, async (state, db) => {
        const current = await db.query(
          `SELECT status FROM ${table("exit_jobs")} WHERE id=$1 FOR UPDATE`,
          [job.id],
        );
        if (current.rows[0]?.status !== "queued") return;
        const run = state.runs.find((r) => r.id === job.run_id);
        if (run && run.status === "queued") settleRun(state, run);
        await db.query(
          `UPDATE ${table("exit_jobs")} SET status=$2,updated_at=now() WHERE id=$1`,
          [job.id, run?.status === "cancelled" ? "cancelled" : "done"],
        );
      });
    } catch (error) {
      if (error instanceof AppError && error.status === 401)
        await pool.query(
          `UPDATE ${table("exit_jobs")} SET status='cancelled',updated_at=now() WHERE id=$1`,
          [job.id],
        );
      else
        console.error(
          "Paper exit job remains queued after an unsuccessful attempt:",
          job.id,
        );
    }
  }
}

export async function workerTick(livePrices?: Prices, liveError?: string) {
  // Idle workspaces read the shared market snapshot. Only active plans need
  // evaluation writes; oldest-first still rotates bounded active-plan batches.
  const sessions = await pool.query(
    `SELECT id FROM ${table("sessions")} WHERE expires_at>now()
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(state->'plans') AS plan
                 WHERE plan->>'status'='active')
     ORDER BY updated_at ASC,id ASC LIMIT 500`,
  );
  for (const { id } of sessions.rows)
    await evaluateSession(id, livePrices, liveError);
  await processQueuedJobs();
  await pool.query(
    `INSERT INTO ${table("worker_status")}(id,last_seen_at,last_evaluated_at,error) VALUES(1,now(),now(),NULL) ON CONFLICT(id) DO UPDATE SET last_seen_at=now(),last_evaluated_at=now(),error=NULL`,
  );
}
