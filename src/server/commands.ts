import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import Decimal from "decimal.js";
import type { PoolClient } from "pg";
import {
  ruleLabel,
  allocatePlan,
  allocateEntryPlan,
  prepareEntryFunding,
  entryBudgetSchema,
  assetIdSchema,
  basketInputSchema,
  createReplayState,
  createReplayPrices,
  planInputSchema,
  releaseAllocations,
  reserveAllocations,
  type AppState,
  type Plan,
} from "../core";
import { createInitialState, lockedState, readState } from "./session";
import { table } from "./db";
import { isSolanaMint, getAsset } from "../core/registry";
import { resolveSolanaToken, mergeCatalogAssets } from "./token-catalog";
import { fetchSolanaTokenPrices } from "./solana-data";
import { AppError } from "./errors";
import { requireMutablePaperPortfolio } from "./automation-portfolio-guard";
import { replayFixturesEnabled } from "./replay-policy";
import {
  hasUnresolvedTransactions,
  requirePlanLiveSignals,
  requireWalletExecution,
} from "./live-policy";

import { flowGraphSchema, flowRuleLabel, type FlowGraph } from "../core/flow";
import {
  allocateFlow,
  checkedFlow,
  flowActions,
  remainingFlowAllocations,
  updateFlowPlanStatus,
} from "./flow-plan";

const id = z.string().min(1).max(100);
const editRevision = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER - 1);
export const commandSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("loadTokens"),
      assetIds: z.array(assetIdSchema).min(1).max(500),
    })
    .strict(),
  z
    .object({
      type: z.literal("beginPlanEdit"),
      planId: id,
      expectedRevision: editRevision,
    })
    .strict(),
  z
    .object({
      type: z.literal("updateFlowPlan"),
      planId: id,
      expectedRevision: editRevision,
      flow: flowGraphSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("registerToken"),
      mint: z
        .string()
        .refine(isSolanaMint, "Enter a complete Solana token mint address."),
    })
    .strict(),
  z
    .object({
      type: z.literal("createFlowPlan"),
      draftId: z.string().uuid().optional(),
      flow: flowGraphSchema,
      executionMode: z.enum(["paper", "wallet"]),
    })
    .strict(),
  basketInputSchema.extend({ type: z.literal("createBasket") }).strict(),
  planInputSchema
    .omit({ basketVersion: true })
    .extend({ type: z.literal("createPlan") })
    .strict(),
  z
    .object({
      type: z.literal("activate"),
      planId: id,
      expectedRevision: editRevision.optional(),
    })
    .strict(),
  ...(["pause", "resume", "cancel"] as const).map((type) =>
    z.object({ type: z.literal(type), planId: id }).strict(),
  ),
  z.object({ type: z.literal("retry"), runId: id }).strict(),
  z.object({ type: z.literal("reset") }).strict(),
  z
    .object({
      type: z.literal("replayTick"),
      scenario: z.enum(["calm", "trigger", "recover", "partial"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("setMarketMode"),
      mode: z.enum(["live", "replay"]),
    })
    .strict(),
]);

export function event(
  state: AppState,
  type: string,
  message: string,
  extra: { planId?: string; runId?: string } = {},
) {
  state.activity.unshift({
    id: randomUUID(),
    at: new Date().toISOString(),
    type,
    message,
    ...extra,
  });
  state.activity = state.activity.slice(0, 250);
}

export function hasUnsettled(state: AppState, except?: string) {
  return state.plans.some(
    (p) =>
      p.id !== except &&
      ["active", "paused", "triggered", "partial", "failed"].includes(p.status),
  );
}

async function validatedFlow(
  state: AppState,
  input: FlowGraph,
  db: PoolClient,
) {
  const flow = checkedFlow(input);
  const referenced = flow.nodes.flatMap((node) =>
    node.type === "signal"
      ? [node.assetId]
      : node.type === "buy" || node.type === "sell"
        ? node.assetIds
        : [],
  );
  await mergeCatalogAssets(state, referenced, db);
  for (const node of flow.nodes) {
    if (node.type === "signal" && !getAsset(node.assetId, state.assets))
      throw new AppError(
        400,
        "Select the signal token before saving this flow.",
      );
    if (
      (node.type === "buy" || node.type === "sell") &&
      node.assetIds.some((assetId) => !getAsset(assetId, state.assets)?.canSell)
    )
      throw new AppError(
        400,
        "A selected token is not available for trading yet.",
      );
  }
  return flow;
}

function flowPlanFields(state: AppState, flow: FlowGraph, planId: string) {
  const condition = flow.nodes.find((node) => node.type === "condition")!;
  const signal = flow.nodes.find((node) => node.type === "signal")!;
  if (condition.type !== "condition" || signal.type !== "signal")
    throw new AppError(400, "A flow needs a signal and condition.");
  const actions = flowActions(flow);
  const buy = actions.find((node) => node.type === "buy");
  const sell = actions.find((node) => node.type === "sell");
  return {
    flow,
    name: flowRuleLabel(flow, state.assets),
    signalId: signal.assetId,
    operator: condition.operator,
    threshold: condition.threshold,
    direction:
      buy && sell
        ? ("both" as const)
        : buy
          ? ("entry" as const)
          : ("exit" as const),
    basketId: `flow:${planId}`,
    basketVersion: 1,
    sellBps: sell?.type === "sell" ? sell.sellBps : (5000 as const),
    ...(buy?.type === "buy" ? { budgetUsdc: buy.budgetUsdc } : {}),
  };
}

function requireUnstartedPlan(state: AppState, plan: Plan) {
  if (plan.vaultGroupId)
    throw new AppError(
      409,
      "This graph has a prepared vault allocation. Edit a copy instead.",
    );
  if (
    plan.runId ||
    Object.keys(plan.actionRunIds || {}).length ||
    state.runs.some((run) => run.planId === plan.id)
  )
    throw new AppError(
      409,
      "This plan has already started trading. Edit a copy to keep its trade history unchanged.",
    );
}

function requireEditRevision(plan: Plan, expected: number) {
  const revision = plan.revision ?? 0;
  if (
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    revision >= Number.MAX_SAFE_INTEGER ||
    revision !== expected
  )
    throw new AppError(
      409,
      "This plan changed in another tab. Reload its latest settings before saving.",
    );
  return revision;
}

function clearPlanMonitoring(plan: Plan) {
  delete plan.activatedAt;
  delete plan.lastEvaluation;
  delete plan.actionEvaluations;
  delete plan.actionRunIds;
  delete plan.runId;
}

export async function command(sessionId: string, input: unknown) {
  const cmd = commandSchema.parse(input);
  await lockedState(sessionId, async (state, db) => {
    const now = new Date().toISOString();
    if (cmd.type === "loadTokens") {
      const ids = [...new Set(cmd.assetIds)];
      if (
        new Set([...state.assets.map((asset) => asset.id), ...ids]).size > 1200
      )
        throw new AppError(409, "This workspace has reached its token limit.");
      await mergeCatalogAssets(state, ids, db);
      return;
    }
    if (cmd.type === "registerToken") {
      if (
        state.assets.length >= 1200 &&
        !state.assets.some((asset) => asset.mint === cmd.mint)
      )
        throw new AppError(409, "This workspace has reached its token limit.");
      const asset = await resolveSolanaToken(cmd.mint, db);
      state.assets = [
        ...state.assets.filter((item) => item.id !== asset.id),
        asset,
      ];
      if (state.market.mode === "live") {
        try {
          const prices = await fetchSolanaTokenPrices([cmd.mint]);
          // A server-fetched observation is immediately available after selection.
          // Merge atomically with the shared snapshot; browser search data never enters execution.
          await db.query(
            `INSERT INTO ${table("worker_status")}(id,last_seen_at,market_prices,market_fetched_at)
            VALUES(1,now(),$1,now()) ON CONFLICT(id) DO UPDATE SET
            market_prices=${table("worker_status")}.market_prices || EXCLUDED.market_prices,
            market_fetched_at=now()`,
            [JSON.stringify(prices)],
          );
        } catch {
          /* Identity remains selectable while unavailable prices fail closed. */
        }
      }
      return;
    }
    if (cmd.type === "reset") {
      await requireMutablePaperPortfolio(sessionId, db);
      if (hasUnresolvedTransactions(state))
        throw new AppError(
          409,
          "Reconcile submitted transactions before resetting the portfolio.",
        );
      await db.query(
        `UPDATE ${table("exit_jobs")} SET status='cancelled',updated_at=now() WHERE session_id=$1 AND status='queued'`,
        [sessionId],
      );
      for (const plan of state.plans)
        if (!["completed", "cancelled"].includes(plan.status)) {
          plan.status = "cancelled";
          plan.updatedAt = now;
        }
      for (const run of state.runs)
        if (!["simulated", "confirmed", "cancelled"].includes(run.status)) {
          for (const item of run.items)
            if (item.status !== "simulated" && item.status !== "confirmed")
              item.status = "cancelled";
          run.status = "cancelled";
          run.updatedAt = now;
        }
      const sample = createInitialState(sessionId);
      state.portfolio = sample.portfolio;
      state.prices = sample.prices;
      state.market = sample.market;
      delete state.walletAddress;
      delete state.walletImport;
      await db.query(
        `UPDATE ${table("sessions")} SET wallet_challenge=NULL WHERE id=$1`,
        [sessionId],
      );
      event(
        state,
        "reset",
        "Started a fresh practice portfolio with live price updates. Unfinished plans were cancelled; your earlier results are kept.",
      );
      return;
    }
    if (cmd.type === "createBasket") {
      if (state.baskets.length >= 20)
        throw new AppError(
          409,
          "This MVP supports up to 20 baskets per session.",
        );
      const assetIds = [...new Set(cmd.assetIds)];
      await mergeCatalogAssets(state, assetIds, db);
      if (
        assetIds.some(
          (assetId) => !state.assets.some((a) => a.id === assetId && a.canSell),
        )
      )
        throw new AppError(400, "Choose supported Solana target tokens.");
      state.baskets.push({
        id: randomUUID(),
        name: cmd.name,
        version: 1,
        assetIds,
        createdAt: now,
      });
      event(
        state,
        "basket.created",
        `Created “${cmd.name}” with ${assetIds.length} target tokens.`,
      );
      return;
    }
    if (cmd.type === "createFlowPlan") {
      const flow = await validatedFlow(state, cmd.flow, db);
      const existing =
        cmd.draftId && state.plans.find((p) => p.id === cmd.draftId);
      if (existing) {
        requireUnstartedPlan(state, existing);
        if (
          existing.status === "draft" &&
          !existing.allocations.length &&
          existing.executionMode === cmd.executionMode &&
          isDeepStrictEqual(existing.flow, flow)
        )
          return;
        throw new AppError(
          409,
          "This draft changed. Reload its latest version before saving.",
        );
      }
      if (state.plans.length >= 40)
        throw new AppError(409, "This workspace supports up to 40 plans.");
      const planId = cmd.draftId ?? randomUUID();
      const plan = {
        id: planId,
        ...flowPlanFields(state, flow, planId),
        executionMode: cmd.executionMode,
        revision: 0,
        status: "draft" as const,
        createdAt: now,
        updatedAt: now,
        allocations: [],
      };
      state.plans.push(plan);
      event(
        state,
        "plan.created",
        `Created “${plan.name}” as a ${cmd.executionMode === "wallet" ? "Live" : "Demo"} flow.`,
        { planId },
      );
      return;
    }
    if (cmd.type === "createPlan") {
      if (state.plans.length >= 40)
        throw new AppError(
          409,
          "This MVP supports up to 40 plans per session.",
        );
      if (
        (cmd.direction === "entry" || cmd.direction === "both") &&
        !entryBudgetSchema.safeParse(cmd.budgetUsdc).success
      )
        throw new AppError(
          400,
          "Enter a USDC budget above zero and at most 10,000, with up to six decimal places.",
        );
      const legacyIds = [
        cmd.signalId,
        ...[cmd.basketId, cmd.entryBasketId].flatMap((value) =>
          value?.startsWith("token:") ? [value.slice(6)] : [],
        ),
      ];
      await mergeCatalogAssets(state, legacyIds, db);
      const resolveBasket = (basketId: string | undefined) => {
        if (!basketId) throw new AppError(400, "Choose a Buy target.");
        let basket = state.baskets.find((b) => b.id === basketId);
        if (basketId.startsWith("token:")) {
          const assetId = basketId.slice(6);
          const asset = state.assets.find((a) => a.id === assetId && a.canSell);
          if (!asset)
            throw new AppError(400, "Choose a supported target token.");
          basket = state.baskets.find(
            (b) => b.assetIds.length === 1 && b.assetIds[0] === assetId,
          );
          if (!basket) {
            if (state.baskets.length >= 20)
              throw new AppError(
                409,
                "This workspace supports up to 20 baskets.",
              );
            basket = {
              id: randomUUID(),
              name: asset.symbol,
              version: 1,
              assetIds: [assetId],
              createdAt: now,
            };
            state.baskets.push(basket);
          }
        }
        if (!basket) throw new AppError(404, "Basket not found.");
        return basket;
      };
      const basket = resolveBasket(cmd.basketId);
      const entryBasket =
        cmd.direction === "both" ? resolveBasket(cmd.entryBasketId) : undefined;
      if (!state.assets.some((a) => a.id === cmd.signalId))
        throw new AppError(400, "Unsupported signal asset.");
      const { type, name: _legacyName, ...fields } = cmd;
      const label = ruleLabel(
        cmd,
        basket.name,
        entryBasket?.name,
        state.assets,
      );
      const plan = {
        ...fields,
        basketId: basket.id,
        name: label,
        id: randomUUID(),
        basketVersion: basket.version,
        ...(entryBasket
          ? {
              entryBasketId: entryBasket.id,
              entryBasketVersion: entryBasket.version,
            }
          : {}),
        status: "draft" as const,
        createdAt: now,
        updatedAt: now,
        allocations: [],
      };
      state.plans.push(plan);
      event(
        state,
        "plan.created",
        `Created “${label}” for ${cmd.executionMode === "wallet" ? "wallet-approved live" : "simulated"} ${cmd.direction === "both" ? "buys and sells" : cmd.direction === "entry" ? "entries" : "exits"}.`,
        {
          planId: plan.id,
        },
      );
      return;
    }
    if (cmd.type === "setMarketMode") {
      if (cmd.mode !== state.market.mode)
        await requireMutablePaperPortfolio(sessionId, db);
      if (cmd.mode === "replay" && !replayFixturesEnabled())
        throw new AppError(
          409,
          "Demo uses live market prices. Sample-price scenarios are not available here.",
        );
      if (hasUnsettled(state))
        throw new AppError(
          409,
          "Cancel or finish unsettled plans before changing market source.",
        );
      if (cmd.mode === "live" && !process.env.COINGECKO_API_KEY)
        throw new AppError(
          409,
          "Live market data is temporarily unavailable. Your rules will wait for fresh prices.",
        );
      state.market = { mode: cmd.mode, updatedAt: null };
      state.prices = cmd.mode === "replay" ? createReplayPrices() : {};
      if (cmd.mode === "replay") {
        const sample = createReplayState(sessionId);
        state.portfolio = sample.portfolio;
        delete state.walletAddress;
        delete state.walletImport;
      }
      event(
        state,
        "market.changed",
        cmd.mode === "live"
          ? "Live CoinGecko prices requested. New observations are pending."
          : "Switched to explicitly labelled sample replay data.",
      );
      return;
    }
    if (cmd.type === "replayTick") {
      if (!replayFixturesEnabled())
        throw new AppError(
          409,
          "Demo uses live market prices. Sample-price scenarios are not available here.",
        );
      if (state.market.mode !== "replay")
        throw new AppError(
          409,
          "Demo scenarios are available only with replay data.",
        );
      state.prices = createReplayPrices();
      const plan =
        state.plans.find((p) => p.status === "active") ||
        state.plans.find(
          (p) => p.status === "partial" || p.status === "failed",
        );
      if ((cmd.scenario === "trigger" || cmd.scenario === "partial") && plan) {
        const price = new Decimal(plan.threshold).mul(
          plan.operator === "lte" ? "0.95" : "1.05",
        );
        const observation = state.prices[plan.signalId];
        if (observation) observation.priceUsd = price.toFixed();
        if (cmd.scenario === "partial") {
          const target = plan.allocations.find(
            (a) => a.assetId !== plan.signalId,
          );
          if (target && state.prices[target.assetId])
            state.prices[target.assetId].priceUsd = null;
        }
      }
      state.market.updatedAt = now;
      event(
        state,
        "replay.advanced",
        `Applied the “${cmd.scenario}” replay scenario. These are synthetic prices.`,
      );
      return;
    }
    if (cmd.type === "retry") {
      const run = state.runs.find((r) => r.id === cmd.runId);
      if (!run) throw new AppError(404, "Trade not found.");
      if (
        run.executionMode !== "wallet" &&
        run.dataSource !== state.market.mode
      )
        throw new AppError(
          409,
          "This practice exit used sample prices. Create a new rule to use live prices. Your earlier results are kept.",
        );
      if (run.executionMode === "wallet")
        throw new AppError(
          409,
          "Request a fresh wallet quote for a definitively failed item. Reconcile uncertain transactions first.",
        );
      if (!["partial", "failed"].includes(run.status))
        throw new AppError(409, "Only unfinished failed items can be retried.");
      let count = 0;
      for (const item of run.items)
        if (item.status === "failed") {
          item.status = "queued";
          delete item.error;
          count++;
        }
      if (!count)
        throw new AppError(409, "There are no failed items to retry.");
      run.status = "queued";
      run.updatedAt = now;
      const plan = state.plans.find((p) => p.id === run.planId);
      if (plan) {
        const monitoringPaused = plan.status === "paused";
        plan.status = "triggered";
        updateFlowPlanStatus(state, plan, monitoringPaused);
        plan.updatedAt = now;
      }
      await db.query(
        `UPDATE ${table("exit_jobs")} SET status='queued',updated_at=now() WHERE run_id=$1 AND session_id=$2`,
        [run.id, sessionId],
      );
      event(
        state,
        "exit.retry",
        `Queued ${count} unfinished practice trade item${count === 1 ? "" : "s"} for retry.`,
        { runId: run.id, planId: run.planId },
      );
      return;
    }
    const plan = state.plans.find((p) => p.id === cmd.planId);
    if (!plan) throw new AppError(404, "Plan not found.");
    if (
      plan.vaultGroupId &&
      ["activate", "pause", "resume", "cancel"].includes(cmd.type)
    )
      throw new AppError(409, "Use the graph vault controls for this plan.");
    if (cmd.type === "beginPlanEdit" || cmd.type === "updateFlowPlan") {
      requireUnstartedPlan(state, plan);
      // A response may be lost after commit. Replaying that exact update must
      // not increment revisions or overwrite a subsequent edit.
      if (
        cmd.type === "updateFlowPlan" &&
        plan.status === "draft" &&
        !plan.allocations.length &&
        (plan.revision ?? 0) === cmd.expectedRevision + 1 &&
        isDeepStrictEqual(plan.flow, checkedFlow(cmd.flow))
      )
        return;
      const revision = requireEditRevision(plan, cmd.expectedRevision);
      if (cmd.type === "beginPlanEdit") {
        if (plan.status === "draft") {
          if (plan.allocations.length)
            throw new AppError(
              409,
              "This draft still has reserved inputs. Resolve them before editing.",
            );
          return;
        }
        if (plan.status !== "active" && plan.status !== "paused")
          throw new AppError(
            409,
            "Only a draft or untriggered monitoring plan can be edited. Edit a copy instead.",
          );
        if (plan.allocations.length && !state.portfolio)
          throw new AppError(
            409,
            "The portfolio is unavailable. Your reserved inputs are unchanged.",
          );
        if (plan.allocations.length)
          state.portfolio = releaseAllocations(
            state.portfolio!,
            plan.allocations,
          );
        plan.allocations = [];
        plan.status = "draft";
        clearPlanMonitoring(plan);
        plan.revision = revision + 1;
        plan.updatedAt = now;
        event(
          state,
          "plan.editing",
          `Stopped monitoring “${plan.name}” for editing. Its reserved inputs were released.`,
          { planId: plan.id },
        );
        return;
      }
      if (plan.status !== "draft" || plan.allocations.length)
        throw new AppError(
          409,
          "Stop monitoring before saving changes to this plan.",
        );
      const flow = await validatedFlow(state, cmd.flow, db);
      // A saved edit is still a draft. Activation independently revalidates and reserves new inputs.
      clearPlanMonitoring(plan);
      delete plan.budgetUsdc;
      delete plan.entryBasketId;
      delete plan.entryBasketVersion;
      Object.assign(plan, flowPlanFields(state, flow, plan.id));
      plan.revision = revision + 1;
      plan.updatedAt = now;
      event(
        state,
        "plan.updated",
        `Updated “${plan.name}”. Activate the draft when you are ready.`,
        { planId: plan.id },
      );
      return;
    }
    if (cmd.type === "activate") {
      if (plan.flow && plan.executionMode === "wallet")
        throw new AppError(
          409,
          "Use the graph vault activation review to fund and start this Live graph.",
        );
      if (plan.status !== "draft")
        throw new AppError(409, "Only a draft plan can be activated.");
      if (cmd.expectedRevision !== undefined)
        requireEditRevision(plan, cmd.expectedRevision);
      else if ((plan.revision ?? 0) !== 0)
        throw new AppError(
          409,
          "Reload this plan and review its updated settings before activating it.",
        );
      if (hasUnsettled(state, plan.id))
        throw new AppError(
          409,
          "Finish or cancel the other unsettled plan before activating this one.",
        );
      if (
        state.walletAddress &&
        (!state.portfolio ||
          state.portfolio.source !== "wallet" ||
          state.portfolio.walletAddress !== state.walletAddress ||
          (state.walletImport && state.walletImport.status !== "ready"))
      )
        throw new AppError(
          409,
          state.walletImport?.status === "pending"
            ? "Your wallet balances are still loading. Try again when they’re ready."
            : "Refresh your wallet balances before activating this rule.",
        );
      const basket = state.baskets.find(
        (b) => b.id === plan.basketId && b.version === plan.basketVersion,
      );
      const entryBasket =
        plan.direction === "both"
          ? state.baskets.find(
              (b) =>
                b.id === plan.entryBasketId &&
                b.version === plan.entryBasketVersion,
            )
          : undefined;
      if (
        (!plan.flow &&
          (!basket || (plan.direction === "both" && !entryBasket))) ||
        !state.portfolio
      )
        throw new AppError(409, "The basket or portfolio is unavailable.");
      if (plan.executionMode === "wallet") {
        const wallet = requireWalletExecution(state);
        requirePlanLiveSignals(state, plan);
        const { readWalletTokenBalances } = await import("./wallet");
        const { balances, assets, tokenRestrictions } =
          await readWalletTokenBalances(wallet, db);
        state.assets = [
          ...new Map(
            [...state.assets, ...assets].map((asset) => [asset.id, asset]),
          ).values(),
        ];
        state.portfolio = {
          ...state.portfolio,
          balances,
          tokenRestrictions,
          snapshotAt: new Date().toISOString(),
        };
        requirePlanLiveSignals(state, plan);
      }
      try {
        const portfolio =
          (plan.direction === "entry" || plan.direction === "both") &&
          plan.executionMode !== "wallet"
            ? prepareEntryFunding(state.portfolio)
            : state.portfolio;
        const allocations = plan.flow
          ? allocateFlow(plan.flow, portfolio, state.assets)
          : plan.direction === "both"
            ? [
                ...allocatePlan(
                  basket!,
                  portfolio,
                  plan.sellBps,
                  state.assets,
                ).map((a) => ({
                  ...a,
                  direction: "exit" as const,
                })),
                ...allocateEntryPlan(
                  entryBasket!,
                  portfolio,
                  plan.budgetUsdc || "",
                  state.assets,
                ).map((a) => ({ ...a, direction: "entry" as const })),
              ]
            : plan.direction === "entry"
              ? allocateEntryPlan(
                  basket!,
                  portfolio,
                  plan.budgetUsdc || "",
                  state.assets,
                )
              : allocatePlan(basket!, portfolio, plan.sellBps, state.assets);
        if (
          plan.direction === "both" &&
          !allocations.some(
            (a) => a.direction === "exit" && BigInt(a.saleAtomic) > 0n,
          )
        )
          throw new Error(
            "No sellable balance is available for the Sell action.",
          );
        // Validate both actions before committing any reservations or funding changes.
        const reserved = reserveAllocations(portfolio, allocations);
        state.portfolio = reserved;
        plan.allocations = allocations;
      } catch (error) {
        throw new AppError(
          409,
          error instanceof Error
            ? error.message
            : "The allocation could not be reserved.",
        );
      }
      if (
        !plan.allocations.length ||
        plan.allocations.every((a) => BigInt(a.saleAtomic) === 0n)
      )
        throw new AppError(
          409,
          "No sellable balance is available in this basket.",
        );
      plan.status = "active";
      plan.activatedAt = now;
      event(
        state,
        "plan.activated",
        `Activated “${plan.name}”. Trade quantities are fixed to this portfolio snapshot.`,
        { planId: plan.id },
      );
    } else if (cmd.type === "pause") {
      if (plan.status !== "active")
        throw new AppError(409, "Only an active plan can be paused.");
      plan.status = "paused";
      event(
        state,
        "plan.paused",
        `Paused “${plan.name}”. Reserved quantities remain held.`,
        { planId: plan.id },
      );
    } else if (cmd.type === "resume") {
      if (plan.status !== "paused")
        throw new AppError(409, "Only a paused plan can be resumed.");
      if (hasUnsettled(state, plan.id))
        throw new AppError(409, "Another unsettled plan exists.");
      if (plan.executionMode === "wallet") {
        requireWalletExecution(state);
        requirePlanLiveSignals(state, plan);
      }
      plan.status = "active";
      event(state, "plan.resumed", `Resumed “${plan.name}”.`, {
        planId: plan.id,
      });
    } else if (cmd.type === "cancel") {
      if (hasUnresolvedTransactions(state))
        throw new AppError(
          409,
          "Reconcile submitted transactions before cancelling.",
        );
      if (["completed", "cancelled"].includes(plan.status))
        throw new AppError(409, "This plan has already finished.");
      const run = state.runs.find((r) => r.id === plan.runId);
      const remaining = plan.flow
        ? remainingFlowAllocations(state, plan)
        : run
          ? plan.allocations.filter((a) =>
              run.items.some(
                (i) =>
                  i.assetId === a.assetId &&
                  (i.inputAssetId || i.assetId) ===
                    (a.inputAssetId || a.assetId) &&
                  i.status !== "simulated" &&
                  i.status !== "confirmed",
              ),
            )
          : plan.allocations;
      if (state.portfolio)
        state.portfolio = releaseAllocations(state.portfolio, remaining);
      plan.status = "cancelled";
      for (const currentRun of plan.flow
        ? state.runs.filter((value) => value.planId === plan.id)
        : run
          ? [run]
          : []) {
        for (const item of currentRun.items)
          if (item.status !== "simulated" && item.status !== "confirmed")
            item.status = "cancelled";
        if (!["simulated", "confirmed"].includes(currentRun.status))
          currentRun.status = "cancelled";
        currentRun.updatedAt = now;
        await db.query(
          `UPDATE ${table("exit_jobs")} SET status='cancelled',updated_at=now() WHERE session_id=$1 AND run_id=$2 AND status='queued'`,
          [sessionId, currentRun.id],
        );
      }
      if (!plan.flow)
        await db.query(
          `UPDATE ${table("exit_jobs")} SET status='cancelled',updated_at=now() WHERE session_id=$1 AND run_id=$2`,
          [sessionId, plan.runId || ""],
        );
      event(
        state,
        "plan.cancelled",
        `Cancelled “${plan.name}” and released unfinished allocations. Completed exits remain recorded.`,
        { planId: plan.id },
      );
    }
    plan.updatedAt = now;
  });
  return readState(sessionId);
}
