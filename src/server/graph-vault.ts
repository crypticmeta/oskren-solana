import { listExecutionBudgets } from "./execution-budget";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { pool, table } from "./db";
import { lockedState } from "./session";
import { AppError } from "./errors";
import { allocateFlow } from "./flow-plan";
import { readWalletTokenBalances } from "./wallet";
import { requireAutomationExecutorReady } from "./vault-transport";
import type {
  GraphVaultResponse,
  GraphVaultGroup,
} from "../core/graph-vault-types";
import { reserveAllocations, releaseAllocations } from "../core/engine";
import {
  createAutomationRuntime,
  armAutomation,
  controlAutomation,
} from "../core/automation";
import { compileFlowVaultMembers } from "../core/flow-vault";
import {
  requireAutomationAuthority,
  requireAutomationFunding,
  requireStrategyExecutionBudget,
  stageSignedVaultRequest,
  vaultCommand,
} from "./automation-execution";
import type { StoredAutomation } from "./automation";

type Member = {
  strategyId: string;
  actionNodeId: string;
  assetId: string;
  allocation?: import("../core/types").PlanAllocation;
};
function strategy(row: {
  id: string;
  definition: StoredAutomation["definition"];
  runtime: StoredAutomation["runtime"];
  execution_mode: "paper" | "wallet";
  revision: number;
  created_at: unknown;
}): StoredAutomation {
  return {
    id: row.id,
    definition: row.definition,
    runtime: row.runtime,
    executionMode: row.execution_mode,
    revision: row.revision,
    createdAt: String(row.created_at),
  };
}
export async function listGraphVaultGroups(
  owner: string,
  mode = "wallet",
): Promise<GraphVaultResponse> {
  if (mode !== "wallet") return { groups: [] };
  const groups = await pool.query(
    `SELECT * FROM ${table("graph_vault_groups")} WHERE account_id=$1 ORDER BY created_at DESC LIMIT 200`,
    [owner],
  );
  const ids = groups.rows.flatMap((g) =>
    (g.members as Member[]).map((m) => m.strategyId),
  );
  if (!ids.length) return { groups: [] };
  const rows = await pool.query(
    `SELECT s.*,r.id request_id,r.status request_status,r.payload->>'vaultAddress' vault_address FROM ${table("automation_strategies")} s LEFT JOIN LATERAL (SELECT id,status,payload FROM ${table("automation_vault_requests")} WHERE strategy_id=s.id ORDER BY created_at DESC LIMIT 1) r ON true WHERE s.account_id=$1 AND s.id=ANY($2::text[])`,
    [owner, ids],
  );
  const accepted = await pool.query(
    `SELECT DISTINCT strategy_id FROM ${table("automation_vault_requests")} WHERE strategy_id=ANY($1::text[]) AND (execution IS NOT NULL OR status IN ('submitted','outcome_unknown','confirmed'))`,
    [ids],
  );
  const acceptedIds = new Set(accepted.rows.map((r) => r.strategy_id));
  const byId = new Map(rows.rows.map((row) => [row.id, row]));
  const { budgets } = await listExecutionBudgets(owner);
  return {
    groups: groups.rows.map((g) => ({
      id: g.id,
      planId: g.plan_id,
      executionBudget: budgets.find((b) => b.scopeId === `graph:${g.plan_id}`),
      revision: g.revision,
      status: g.status,
      preparationOnly:
        ["awaiting_approval", "cancelled"].includes(g.status) &&
        (g.members as Member[]).every(
          (m) =>
            byId.has(m.strategyId) &&
            !acceptedIds.has(m.strategyId) &&
            ["draft", "stopped"].includes(
              byId.get(m.strategyId).runtime.status,
            ),
        ),
      error: g.error || undefined,
      members: (g.members as Member[]).flatMap((member) => {
        const row = byId.get(member.strategyId);
        return row
          ? [
              {
                ...member,
                ...strategy(row),
                strategyId: member.strategyId,
                requestId: row.request_id || undefined,
                requestStatus: row.request_status || undefined,
                vaultAddress: row.vault_address || undefined,
              },
            ]
          : [];
      }),
    })) as GraphVaultGroup[],
  };
}

const schema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("prepare"),
      planId: z.string().uuid(),
      revision: z.number().int().nonnegative(),
      mode: z.literal("wallet"),
    })
    .strict(),
  z
    .object({
      type: z.literal("submit"),
      groupId: z.string().uuid(),
      mode: z.literal("wallet"),
      signedTransactions: z
        .array(
          z
            .object({
              strategyId: z.string().uuid(),
              requestId: z.string().uuid(),
              signedTransaction: z.string().min(100).max(1800),
            })
            .strict(),
        )
        .min(1)
        .max(200),
    })
    .strict(),
  z
    .object({
      type: z.literal("control"),
      groupId: z.string().uuid(),
      operation: z.enum(["cancel", "pause", "resume"]),
      mode: z.literal("wallet"),
    })
    .strict(),
]);
export async function graphVaultCommand(owner: string, input: unknown) {
  const cmd = schema.parse(input);
  if (cmd.type === "prepare") {
    await requireAutomationExecutorReady();
    const id = await lockedState(owner, async (state, db) => {
      const plan = state.plans.find((p) => p.id === cmd.planId);
      if (!plan || plan.executionMode !== "wallet" || !plan.flow)
        throw new AppError(404, "Live graph not found.");
      if ((plan.revision ?? 0) !== cmd.revision)
        throw new AppError(409, "Review the current draft revision.");
      const old = await db.query(
        `SELECT * FROM ${table("graph_vault_groups")} WHERE account_id=$1 AND plan_id=$2 FOR UPDATE`,
        [owner, plan.id],
      );
      if (old.rowCount) {
        const prior = old.rows[0];
        const oldIds = (prior.members as Member[]).map((m) => m.strategyId);
        const durable = await db.query(
          `SELECT id FROM ${table("automation_vault_requests")} WHERE strategy_id=ANY($1::text[]) AND (execution IS NOT NULL OR status IN ('submitted','outcome_unknown','confirmed'))`,
          [oldIds],
        );
        if (
          prior.status === "awaiting_approval" &&
          !durable.rowCount &&
          plan.status === "draft" &&
          !plan.activatedAt &&
          plan.vaultGroupId === prior.id
        ) {
          if (state.portfolio)
            state.portfolio = releaseAllocations(
              state.portfolio,
              plan.allocations,
            );
          delete plan.vaultGroupId;
          delete plan.executionModel;
          plan.allocations = [];
        }
        if (
          plan.vaultGroupId ||
          !["awaiting_approval", "cancelled"].includes(prior.status)
        ) {
          if (prior.revision !== cmd.revision)
            throw new AppError(409, "Review the current graph revision.");
          return prior.id as string;
        }
        if (
          prior.revision === cmd.revision &&
          prior.status === "awaiting_approval" &&
          (prior.members as Member[]).every((m) => !!m.allocation)
        )
          return prior.id as string;
        const ids = (prior.members as Member[]).map((m) => m.strategyId);
        const accepted = await db.query(
          `SELECT id FROM ${table("automation_vault_requests")} WHERE strategy_id=ANY($1::text[]) AND (execution IS NOT NULL OR status IN ('submitted','outcome_unknown','confirmed'))`,
          [ids],
        );
        if (accepted.rowCount)
          throw new AppError(
            409,
            "Funding is already being reconciled. Recover the existing vaults before changing this activation.",
          );
        await db.query(
          `UPDATE ${table("automation_vault_requests")} SET activation=jsonb_build_object('status','cancelled','revision',0),updated_at=now() WHERE strategy_id=ANY($1::text[]) AND status='ready'`,
          [ids],
        );
        await db.query(
          `UPDATE ${table("automation_strategies")} SET runtime=jsonb_set(runtime,'{status}','"stopped"'::jsonb),updated_at=now() WHERE id=ANY($1::text[])`,
          [ids],
        );
      }
      if (
        plan.status !== "draft" ||
        (plan.revision ?? 0) !== cmd.revision ||
        state.runs.some((r) => r.planId === plan.id)
      )
        throw new AppError(
          409,
          "Only the reviewed unstarted draft can receive vault funding.",
        );
      if (
        !state.walletAddress ||
        !state.portfolio ||
        state.portfolio.source !== "wallet" ||
        state.portfolio.paperModified ||
        state.portfolio.walletAddress !== state.walletAddress
      )
        throw new AppError(409, "Refresh the verified wallet before funding.");
      const fresh = await readWalletTokenBalances(state.walletAddress, db);
      state.assets = [
        ...new Map(
          [...state.assets, ...fresh.assets].map((a) => [a.id, a]),
        ).values(),
      ];
      state.portfolio = {
        ...state.portfolio,
        balances: fresh.balances,
        tokenRestrictions: fresh.tokenRestrictions,
        snapshotAt: new Date().toISOString(),
      };
      let allocations;
      try {
        allocations = allocateFlow(plan.flow, state.portfolio, state.assets);
        reserveAllocations(state.portfolio, allocations);
      } catch (error) {
        throw error instanceof AppError
          ? error
          : new AppError(
              409,
              error instanceof Error
                ? error.message
                : "The wallet cannot fund every graph allocation.",
            );
      }
      const compiled = compileFlowVaultMembers(
        plan.flow,
        allocations,
        state.assets,
        plan.name,
      );
      const count = await db.query(
        `SELECT count(*)::int n FROM ${table("automation_strategies")} s WHERE s.account_id=$1 AND NOT (s.source_plan_id IS NOT NULL AND s.runtime->>'status'='stopped' AND NOT EXISTS(SELECT 1 FROM ${table("automation_vault_requests")} r WHERE r.strategy_id=s.id AND (r.execution IS NOT NULL OR r.status IN ('submitted','outcome_unknown','confirmed'))))`,
        [owner],
      );
      if (count.rows[0].n + compiled.length > 200)
        throw new AppError(
          409,
          "This account supports at most 200 active trade allocations.",
        );
      const members: Member[] = [];
      for (const item of compiled) {
        const strategyId = randomUUID();
        await db.query(
          `INSERT INTO ${table("automation_strategies")}(id,account_id,definition,runtime,execution_mode,source_plan_id) VALUES($1,$2,$3,$4,'wallet',$5)`,
          [
            strategyId,
            owner,
            JSON.stringify(item.definition),
            JSON.stringify(createAutomationRuntime(strategyId)),
            plan.id,
          ],
        );
        members.push({
          strategyId,
          actionNodeId: item.actionNodeId,
          assetId: item.assetId,
          allocation: allocations.find(
            (a) =>
              a.actionNodeId === item.actionNodeId &&
              a.assetId === item.assetId,
          ),
        });
      }
      const groupId = randomUUID();
      const createdGroup = await db.query(
        `INSERT INTO ${table("graph_vault_groups")}(id,account_id,plan_id,revision,status,members) VALUES($1,$2,$3,$4,'awaiting_approval',$5) ON CONFLICT(account_id,plan_id) DO UPDATE SET revision=EXCLUDED.revision,status='awaiting_approval',members=EXCLUDED.members,error=NULL,updated_at=now() RETURNING id`,
        [groupId, owner, plan.id, cmd.revision, JSON.stringify(members)],
      );
      // An unsigned review is not a plan activation or a portfolio reservation.
      state.hasAutomations = true;
      return createdGroup.rows[0].id as string;
    });
    const row = await pool.query(
      `SELECT * FROM ${table("graph_vault_groups")} WHERE id=$1 AND account_id=$2`,
      [id, owner],
    );
    const group = row.rows[0];
    if (group.status === "cancelled")
      throw new AppError(
        409,
        "This activation was cancelled. Edit a new copy.",
      );
    const transactions = [];
    if (
      ["awaiting_approval", "needs_attention", "confirming"].includes(
        group.status,
      )
    )
      for (const member of group.members as Member[]) {
        const s = await pool.query(
          `SELECT * FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2`,
          [member.strategyId, owner],
        );
        try {
          await requireAutomationFunding(owner, strategy(s.rows[0]));
          const recovered = await requireAutomationAuthority(
            owner,
            strategy(s.rows[0]),
          );
          // Reconcile an initialized vault without requesting a second deposit.
          await pool.query(
            `INSERT INTO ${table("automation_vault_requests")}(id,strategy_id,account_id,payload,status) SELECT $1,$2,$3,$4,'confirmed' WHERE NOT EXISTS (SELECT 1 FROM ${table("automation_vault_requests")} WHERE strategy_id=$2 AND status='confirmed' AND payload->'summary'->>'operation'='initialize')`,
            [
              randomUUID(),
              member.strategyId,
              owner,
              JSON.stringify({
                owner: recovered.owner,
                vaultAddress: recovered.vaultAddress,
                summary: { operation: "initialize", recovered: true },
              }),
            ],
          );
          continue;
        } catch {}
        const existing = await pool.query(
          `SELECT status FROM ${table("automation_vault_requests")} WHERE strategy_id=$1 ORDER BY created_at DESC LIMIT 1`,
          [member.strategyId],
        );
        if (
          ["submitted", "outcome_unknown", "confirmed"].includes(
            existing.rows[0]?.status,
          )
        )
          continue;
        const prepared = await vaultCommand(owner, {
          type: "prepare",
          id: member.strategyId,
          mode: "wallet",
          operation: "initialize",
        });
        if ("transactionBase64" in prepared)
          transactions.push({ ...prepared, strategyId: member.strategyId });
      }
    const result = await listGraphVaultGroups(owner);
    return {
      ...result,
      group: result.groups.find((g) => g.id === id),
      transactions,
    };
  }
  await lockedState(owner, async (state, db) => {
    const found = await db.query(
      `SELECT * FROM ${table("graph_vault_groups")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
      [cmd.groupId, owner],
    );
    if (!found.rowCount) throw new AppError(404, "Graph activation not found.");
    const group = found.rows[0];
    const members = group.members as Member[];
    const plan = state.plans.find((p) => p.id === group.plan_id);
    if (!plan) throw new AppError(409, "Graph record unavailable.");
    const children = [];
    for (const m of [...members].sort((a, b) =>
      a.strategyId.localeCompare(b.strategyId),
    )) {
      const r = await db.query(
        `SELECT * FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
        [m.strategyId, owner],
      );
      if (!r.rowCount) throw new AppError(409, "Graph allocation unavailable.");
      children.push(strategy(r.rows[0]));
    }
    if (cmd.type === "submit") {
      if ((plan.revision ?? 0) !== group.revision)
        throw new AppError(
          409,
          "This draft changed. Review its current version before funding.",
        );
      if (!plan.vaultGroupId && plan.status !== "draft")
        throw new AppError(
          409,
          "Only an unstarted draft can accept this funding review.",
        );
      if (
        !["awaiting_approval", "confirming", "needs_attention"].includes(
          group.status,
        )
      ) {
        // A lost HTTP response can be retried after the worker has already
        // activated or completed the group. Only the exact persisted bytes replay.
        for (const signed of cmd.signedTransactions) {
          if (!members.some((m) => m.strategyId === signed.strategyId))
            throw new AppError(
              403,
              "Funding allocation belongs to another graph.",
            );
          const existing = await db.query(
            `SELECT status,execution FROM ${table("automation_vault_requests")} WHERE id=$1 AND strategy_id=$2 AND account_id=$3 FOR UPDATE`,
            [signed.requestId, signed.strategyId, owner],
          );
          if (
            !existing.rowCount ||
            existing.rows[0].status === "ready" ||
            existing.rows[0].execution?.signedTransaction !==
              signed.signedTransaction
          )
            throw new AppError(
              409,
              "This graph is no longer awaiting funding.",
            );
        }
        return;
      }
      if (
        new Set(cmd.signedTransactions.map((t) => t.strategyId)).size !==
        cmd.signedTransactions.length
      )
        throw new AppError(400, "Duplicate funding allocation.");
      // Require every ready member in this batch; committed earlier submissions
      // may be omitted during safe recovery after a partial on-chain failure.
      const currentRequests = new Map<string, string>();
      for (const member of members) {
        const latest = await db.query(
          `SELECT id,status FROM ${table("automation_vault_requests")} WHERE strategy_id=$1 AND payload->'summary'->>'operation'='initialize' ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [member.strategyId],
        );
        const req = latest.rows[0];
        if (req) currentRequests.set(member.strategyId, req.id);
        if (
          !req ||
          !["ready", "submitted", "outcome_unknown", "confirmed"].includes(
            req.status,
          )
        )
          throw new AppError(
            409,
            "Prepare every remaining allocation before submitting this graph.",
          );
        if (
          req.status === "ready" &&
          !cmd.signedTransactions.some(
            (t) => t.strategyId === member.strategyId && t.requestId === req.id,
          )
        )
          throw new AppError(409, "Approve the complete graph funding batch.");
      }
      for (const signed of cmd.signedTransactions) {
        if (currentRequests.get(signed.strategyId) !== signed.requestId)
          throw new AppError(
            409,
            "Review the current funding request for every graph allocation.",
          );
        if (!members.some((m) => m.strategyId === signed.strategyId))
          throw new AppError(
            403,
            "Funding allocation belongs to another graph.",
          );
        await stageSignedVaultRequest(db, owner, {
          id: signed.strategyId,
          requestId: signed.requestId,
          signedTransaction: signed.signedTransaction,
          mode: "wallet",
          graphGroup: true,
        });
      }
      if (!plan.vaultGroupId) {
        const frozen = members
          .map((m) => m.allocation)
          .filter((a): a is import("../core/types").PlanAllocation => !!a);
        if (frozen.length !== members.length || !state.portfolio)
          throw new AppError(
            409,
            "Prepare a fresh funding review before signing.",
          );
        state.portfolio = reserveAllocations(state.portfolio, frozen);
        plan.allocations = frozen;
        plan.executionModel = "vault";
        plan.vaultGroupId = group.id;
      }
      // Entire signed batch commits before the worker may broadcast any member.
      await db.query(
        `UPDATE ${table("graph_vault_groups")} SET status='confirming',error=NULL,updated_at=now() WHERE id=$1`,
        [group.id],
      );
    } else {
      if (cmd.operation === "resume" && !plan.activatedAt)
        throw new AppError(
          409,
          "Complete graph funding before starting monitoring.",
        );
      if (
        cmd.operation === "resume" &&
        children.some((c) => c.runtime.status === "stopped")
      )
        throw new AppError(
          409,
          "An allocation was stopped or its vault permission was revoked. Create a new graph copy to restart.",
        );
      if (
        cmd.operation === "resume" &&
        !["paused", "needs_attention"].includes(group.status)
      )
        throw new AppError(409, "Only a paused graph can resume.");
      if (cmd.operation === "pause" && group.status !== "monitoring")
        throw new AppError(409, "Only a monitoring graph can pause.");
      if (["cancelled", "completed"].includes(group.status)) {
        if (cmd.operation === "cancel") return;
        throw new AppError(409, "This graph has ended.");
      }
      for (const child of children) {
        if (["completed", "stopped", "expired"].includes(child.runtime.status))
          continue;
        if (cmd.operation === "pause" && child.runtime.status === "paused")
          continue;
        if (cmd.operation === "resume" && child.runtime.status !== "paused")
          continue;
        if (cmd.operation === "resume") {
          await requireAutomationAuthority(owner, child, db);
          await requireStrategyExecutionBudget(db, owner, child.id);
        }
        let runtime = controlAutomation(
          child.runtime,
          cmd.operation === "cancel" ? "stop" : cmd.operation,
        );
        if (cmd.operation !== "resume") {
          const r = await db.query(
            `UPDATE ${table("automation_intents")} SET status='cancelled' WHERE strategy_id=$1 AND status='queued' RETURNING id`,
            [child.id],
          );
          if (r.rows.some((x) => x.id === runtime.pendingIntent?.id))
            runtime = { ...runtime, pendingIntent: null };
        }
        await db.query(
          `UPDATE ${table("automation_strategies")} SET runtime=$2,revision=revision+1,updated_at=now() WHERE id=$1`,
          [child.id, JSON.stringify(runtime)],
        );
      }
      const status =
        cmd.operation === "cancel"
          ? "cancelled"
          : cmd.operation === "pause"
            ? "paused"
            : "monitoring";
      await db.query(
        `UPDATE ${table("graph_vault_groups")} SET status=$2,error=NULL,updated_at=now() WHERE id=$1`,
        [group.id, status],
      );
      if (
        cmd.operation === "cancel" &&
        !plan.activatedAt &&
        plan.status === "draft"
      ) {
        const accepted = await db.query(
          `SELECT id FROM ${table("automation_vault_requests")} WHERE strategy_id=ANY($1::text[]) AND (execution IS NOT NULL OR status IN ('submitted','outcome_unknown','confirmed'))`,
          [members.map((m) => m.strategyId)],
        );
        if (!accepted.rowCount) {
          if (state.portfolio)
            state.portfolio = releaseAllocations(
              state.portfolio,
              plan.allocations,
            );
          delete plan.vaultGroupId;
          delete plan.executionModel;
          plan.allocations = [];
        }
      }
      plan.status =
        cmd.operation === "cancel"
          ? plan.vaultGroupId
            ? "cancelled"
            : "draft"
          : cmd.operation === "pause"
            ? "paused"
            : "active";
      if (cmd.operation === "cancel" && !plan.activatedAt && state.portfolio)
        state.portfolio = releaseAllocations(state.portfolio, plan.allocations);
    }
  });
  return listGraphVaultGroups(owner);
}
export async function processGraphVaultGroups(limit = 20) {
  const rows = await pool.query(
    `SELECT id,account_id FROM ${table("graph_vault_groups")} WHERE status IN ('confirming','needs_attention','monitoring','paused') ORDER BY updated_at LIMIT $1`,
    [limit],
  );
  for (const candidate of rows.rows)
    await lockedState(candidate.account_id, async (state, db) => {
      const q = await db.query(
        `SELECT * FROM ${table("graph_vault_groups")} WHERE id=$1 FOR UPDATE`,
        [candidate.id],
      );
      const group = q.rows[0];
      if (
        !group ||
        !["confirming", "needs_attention", "monitoring", "paused"].includes(
          group.status,
        )
      )
        return;
      const plan = state.plans.find((p) => p.id === group.plan_id);
      if (!plan) return;
      if (!plan.activatedAt && group.status === "awaiting_approval") return;
      if (plan.vaultGroupId !== group.id || plan.executionModel !== "vault")
        return;
      await db.query(
        `UPDATE ${table("graph_vault_groups")} SET updated_at=now() WHERE id=$1`,
        [group.id],
      );
      const children: StoredAutomation[] = [];
      for (const m of [...(group.members as Member[])].sort((a, b) =>
        a.strategyId.localeCompare(b.strategyId),
      )) {
        const r = await db.query(
          `SELECT * FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
          [m.strategyId, candidate.account_id],
        );
        if (!r.rowCount) return;
        children.push(strategy(r.rows[0]));
      }
      if (plan.activatedAt) {
        if (
          children.every((c) =>
            ["completed", "expired"].includes(c.runtime.status),
          )
        ) {
          plan.status = "completed";
          await db.query(
            `UPDATE ${table("graph_vault_groups")} SET status='completed',error=NULL,updated_at=now() WHERE id=$1`,
            [group.id],
          );
          return;
        }
        if (
          children.some(
            (c) =>
              c.runtime.status === "stopped" ||
              (c.runtime.status === "paused" && group.status !== "paused"),
          )
        ) {
          // Parent Paused is a group promise: stop all still-unsubmitted work.
          // Transactions already submitted retain their reconciliation path.
          for (const child of children) {
            if (!["armed", "running"].includes(child.runtime.status)) continue;
            let runtime = controlAutomation(child.runtime, "pause");
            const cancelled = await db.query(
              `UPDATE ${table("automation_intents")} SET status='cancelled' WHERE strategy_id=$1 AND status='queued' RETURNING id`,
              [child.id],
            );
            if (
              cancelled.rows.some((row) => row.id === runtime.pendingIntent?.id)
            )
              runtime = { ...runtime, pendingIntent: null };
            await db.query(
              `UPDATE ${table("automation_strategies")} SET runtime=$2,revision=revision+1,updated_at=now() WHERE id=$1`,
              [child.id, JSON.stringify(runtime)],
            );
          }
          plan.status = "paused";
          await db.query(
            `UPDATE ${table("graph_vault_groups")} SET status='needs_attention',error='An allocation stopped monitoring. All remaining actions are paused; submitted trades still reconcile. Review vault permissions and execution results.',updated_at=now() WHERE id=$1`,
            [group.id],
          );
        }
        return;
      }
      try {
        if ((plan.revision ?? 0) !== group.revision || plan.status !== "draft")
          throw new AppError(409, "The graph changed before activation.");
        for (const child of children) {
          const req = await db.query(
            `SELECT status FROM ${table("automation_vault_requests")} WHERE strategy_id=$1 AND payload->'summary'->>'operation'='initialize' ORDER BY created_at DESC LIMIT 1`,
            [child.id],
          );
          if (["failed", "expired", "cancelled"].includes(req.rows[0]?.status))
            throw new AppError(
              409,
              "A funding transaction failed. Review Activate again to prepare only the remaining allocation.",
            );
          if (req.rows[0]?.status !== "confirmed") return;
          await requireAutomationFunding(candidate.account_id, child, db);
          await requireStrategyExecutionBudget(
            db,
            candidate.account_id,
            child.id,
          );
        }
        for (const child of children)
          await db.query(
            `UPDATE ${table("automation_strategies")} SET runtime=$2,revision=revision+1,updated_at=now() WHERE id=$1`,
            [child.id, JSON.stringify(armAutomation(child.runtime))],
          );
        await db.query(
          `UPDATE ${table("graph_vault_groups")} SET status='monitoring',error=NULL,updated_at=now() WHERE id=$1`,
          [group.id],
        );
        plan.status = "active";
        plan.activatedAt = new Date().toISOString();
        if (state.portfolio)
          state.portfolio = releaseAllocations(
            state.portfolio,
            plan.allocations,
          );
      } catch (e) {
        await db.query(
          `UPDATE ${table("graph_vault_groups")} SET status='needs_attention',error=$2,updated_at=now() WHERE id=$1`,
          [
            group.id,
            e instanceof AppError
              ? e.message
              : "Could not verify graph funding. Monitoring has not started.",
          ],
        );
      }
    });
}

export { requireAutomationExecutorReady as requireGraphExecutorReady } from "./vault-transport";
