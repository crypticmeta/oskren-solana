import { randomUUID } from "node:crypto";
import { address, getTransactionDecoder } from "@solana/kit";
import { z } from "zod";
import { pool, table } from "./db";
import { lockedState } from "./session";
import { AppError } from "./errors";
import { solanaRpc } from "./wallet";
import {
  assertAutomationNetwork,
  executorAddress,
  executorKeypair,
  unsignedVaultTransaction,
  signExecutorTransaction,
} from "./vault-transport";
import { decodeSwapTransaction, verifySignedSwap } from "./live-transaction";
import {
  DEFAULT_EXECUTION_BUDGET_LAMPORTS,
  executionBudgetTransfer,
  listExecutionBudgets,
  reserveExecutionFee,
  bindExecutionFeeSignature,
  settleExecutionFee,
} from "./execution-budget";
const schema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("prepare"),
      scopeId: z.string().max(100),
      operation: z.enum(["topup", "refund"]),
    })
    .strict(),
  z
    .object({
      type: z.literal("submit"),
      requestId: z.string().uuid(),
      signedTransaction: z.string().min(100).max(1800),
    })
    .strict(),
  z
    .object({ type: z.literal("refund"), requestId: z.string().uuid() })
    .strict(),
]);
export async function executionBudgetState(owner: string) {
  await lockedState(owner, async (_state, db) => {
    await db.query(
      `UPDATE ${table("execution_budget_requests")} SET status='failed' WHERE account_id=$1 AND status='ready' AND (payload->>'expiresAt')::numeric < $2`,
      [owner, Date.now()],
    );
  });
  const budgets = await listExecutionBudgets(owner);
  const r = await pool.query(
    `SELECT id,scope_id,kind,status,signature,payload,broadcast_admitted FROM ${table("execution_budget_requests")} WHERE account_id=$1 ORDER BY CASE WHEN status IN ('authorized','submitted','outcome_unknown') THEN 0 ELSE 1 END,created_at DESC LIMIT 100`,
    [owner],
  );
  return {
    ...budgets,
    requests: r.rows.map((r) => ({
      requestId: r.id,
      scopeId: r.scope_id,
      operation: r.kind,
      status: r.status,
      signature:
        r.kind === "refund" && !r.broadcast_admitted ? undefined : r.signature,
      amountLamports: r.payload.amountLamports,
      feeLamports: r.payload.feeLamports,
      expiresAt: r.payload.expiresAt,
    })),
  };
}
export async function executionBudgetCommand(owner: string, input: unknown) {
  const c = schema.parse(input);
  const result = await lockedState(owner, async (state, db) => {
    if (!state.walletAddress)
      throw new AppError(403, "Connect and verify your wallet first.");
    await assertAutomationNetwork();
    if (c.type === "prepare") {
      const b = await db.query(
        `SELECT * FROM ${table("execution_budgets")} WHERE scope_id=$1 AND account_id=$2 FOR UPDATE`,
        [c.scopeId, owner],
      );
      if (!b.rowCount || b.rows[0].owner_address !== state.walletAddress)
        throw new AppError(404, "Execution reserve not found.");
      const budget = b.rows[0];
      if ((await executorAddress()) !== budget.executor_address)
        throw new AppError(
          409,
          "Execution service identity changed; contact support.",
        );
      const pending = await db.query(
        `SELECT id FROM ${table("execution_budget_requests")} WHERE scope_id=$1 AND status IN ('authorized','submitted','outcome_unknown')`,
        [c.scopeId],
      );
      if (pending.rowCount)
        throw new AppError(
          409,
          "An execution reserve transaction is still reconciling.",
        );
      const id = randomUUID();
      let n = BigInt(DEFAULT_EXECUTION_BUDGET_LAMPORTS),
        fee = 0n;
      if (c.operation === "refund") {
        await assertRefundTerminal(state, db, c.scopeId, owner);
        if (BigInt(budget.reserved) > 0n)
          throw new AppError(
            409,
            "Wait for pending transaction costs to reconcile before refunding.",
          );
        const [kind, sid] = c.scopeId.split(":");
        if (kind === "graph") {
          const plan = state.plans.find((p) => p.id === sid);
          if (!plan || !["completed", "cancelled"].includes(plan.status))
            throw new AppError(
              409,
              "Stop this plan before refunding its execution reserve.",
            );
        } else {
          const s = await db.query(
            `SELECT runtime FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2`,
            [sid, owner],
          );
          if (
            !s.rowCount ||
            !["completed", "stopped", "expired"].includes(
              s.rows[0].runtime.status,
            )
          )
            throw new AppError(
              409,
              "Stop this plan before refunding its execution reserve.",
            );
        }
        n =
          BigInt(budget.deposited) -
          BigInt(budget.spent) -
          BigInt(budget.refunded);
        if (n <= 5000n)
          throw new AppError(
            409,
            "The remaining reserve does not cover a refund transaction fee.",
          );
      }
      const payer =
        c.operation === "topup"
          ? budget.owner_address
          : budget.executor_address;
      const destination =
        c.operation === "topup"
          ? budget.executor_address
          : budget.owner_address;
      const memo = {
        programAddress: address("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"),
        data: Buffer.from(`oskren:execution-budget:${id}:${c.scopeId}`),
      };
      let built = await unsignedVaultTransaction(payer, [
        memo,
        executionBudgetTransfer(payer, destination, n.toString()),
      ]);
      if (c.operation === "refund") {
        const decoded = decodeSwapTransaction(built.transactionBase64, payer);
        const q = await solanaRpc("getFeeForMessage", [
          decoded.messageBytes.toString("base64"),
          { commitment: "confirmed" },
        ]);
        if (!Number.isSafeInteger(q?.value) || q.value <= 0 || q.value > 50000)
          throw new AppError(503, "A bounded refund fee is unavailable.");
        fee = BigInt(q.value);
        if (n <= fee)
          throw new AppError(
            409,
            "The remaining reserve cannot cover its refund fee.",
          );
        n -= fee;
        built = await unsignedVaultTransaction(payer, [
          memo,
          executionBudgetTransfer(payer, destination, n.toString()),
        ]);
      }
      if (c.operation === "refund") {
        const exact = decodeSwapTransaction(built.transactionBase64, payer);
        const finalFee = await solanaRpc("getFeeForMessage", [
          exact.messageBytes.toString("base64"),
          { commitment: "confirmed" },
        ]);
        if (
          !Number.isSafeInteger(finalFee?.value) ||
          BigInt(finalFee.value) !== fee
        )
          throw new AppError(
            409,
            "Network fee changed. Review this refund again.",
          );
      }
      const payload = {
        ...built,
        transaction: undefined,
        ownerAddress: budget.owner_address,
        executorAddress: budget.executor_address,
        amountLamports: n.toString(),
        feeLamports: fee.toString(),
        expiresAt: Date.now() + 60000,
      };
      await db.query(
        `INSERT INTO ${table("execution_budget_requests")}(id,scope_id,account_id,kind,payload) VALUES($1,$2,$3,$4,$5)`,
        [id, c.scopeId, owner, c.operation, JSON.stringify(payload)],
      );
      return {
        requestId: id,
        operation: c.operation,
        amountLamports: n.toString(),
        feeLamports: fee.toString(),
        expiresAt: payload.expiresAt,
        ...(c.operation === "topup"
          ? { transactionBase64: built.transactionBase64 }
          : {}),
      };
    }
    const q = await db.query(
      `SELECT * FROM ${table("execution_budget_requests")} WHERE id=$1 AND account_id=$2 FOR UPDATE`,
      [c.requestId, owner],
    );
    if (!q.rowCount) throw new AppError(404, "Reserve request not found.");
    const r = q.rows[0],
      p = r.payload;
    await db.query(
      `SELECT scope_id FROM ${table("execution_budgets")} WHERE scope_id=$1 FOR UPDATE`,
      [r.scope_id],
    );
    if (p.ownerAddress !== state.walletAddress)
      throw new AppError(403, "Use the verified reserve owner.");
    if (r.status !== "ready") {
      if (c.type === "submit" && r.signed_transaction !== c.signedTransaction)
        throw new AppError(409, "This request was already submitted.");
      return null;
    }
    if (Date.now() > p.expiresAt)
      throw new AppError(409, "This review expired. Prepare it again.");
    let signed: string, signature: string;
    if (c.type === "submit") {
      if (r.kind !== "topup") throw new AppError(400, "Invalid operation.");
      signed = c.signedTransaction;
      signature = verifySignedSwap(
        p.transactionBase64,
        signed,
        p.ownerAddress,
        decodeSwapTransaction(p.transactionBase64, p.ownerAddress).messageHash,
      );
    } else {
      if (r.kind !== "refund") throw new AppError(400, "Invalid operation.");
      await assertRefundTerminal(state, db, r.scope_id, owner);
      const b = await db.query(
        `SELECT * FROM ${table("execution_budgets")} WHERE scope_id=$1`,
        [r.scope_id],
      );
      const available =
        BigInt(b.rows[0].deposited) -
        BigInt(b.rows[0].spent) -
        BigInt(b.rows[0].reserved) -
        BigInt(b.rows[0].refunded);
      if (available !== BigInt(p.amountLamports) + BigInt(p.feeLamports))
        throw new AppError(409, "Reserve changed. Review the refund again.");
      await reserveExecutionFee(db, {
        accountId: owner,
        scopeId: r.scope_id,
        reservationId: r.id,
        maxFeeLamports: p.feeLamports,
        kind: "refund",
        refundLamports: p.amountLamports,
      });
      await db.query(
        `UPDATE ${table("execution_budgets")} SET reserved=reserved+$2 WHERE scope_id=$1`,
        [r.scope_id, p.amountLamports],
      );
      const simulation = await solanaRpc("simulateTransaction", [
        p.transactionBase64,
        { encoding: "base64", sigVerify: false, commitment: "confirmed" },
      ]);
      if (!simulation?.value || simulation.value.err)
        throw new AppError(
          409,
          "Refund could not simulate. Your reserve remains unchanged.",
        );
      await db.query(
        `UPDATE ${table("execution_budget_requests")} SET status='authorized' WHERE id=$1`,
        [r.id],
      );
      return null;
    }
    await db.query(
      `UPDATE ${table("execution_budget_requests")} SET status='submitted',signature=$2,signed_transaction=$3 WHERE id=$1`,
      [r.id, signature, signed],
    );
    return null;
  });
  return result || executionBudgetState(owner);
}
export async function processExecutionBudgetRequests(limit = 2) {
  await reconcilePendingExecutionFees(limit);
  const rows = await pool.query(
    `SELECT id,account_id FROM ${table("execution_budget_requests")} WHERE status IN ('authorized','submitted','outcome_unknown') AND (lease_until IS NULL OR lease_until<now()) ORDER BY created_at LIMIT $1`,
    [limit],
  );
  for (const row of rows.rows) {
    try {
      const outgoing = await lockedState(row.account_id, async (state, db) => {
        await assertAutomationNetwork();
        const q = await db.query(
          `SELECT * FROM ${table("execution_budget_requests")} WHERE id=$1 AND status IN ('authorized','submitted','outcome_unknown') FOR UPDATE`,
          [row.id],
        );
        if (!q.rowCount) return null;
        const r = q.rows[0],
          p = r.payload;
        if (r.status === "authorized") {
          if (Date.now() > p.expiresAt) {
            await releaseUnpublishedRefund(db, r);
            return null;
          }
          await assertRefundTerminal(state, db, r.scope_id, r.account_id);
          const simulation = await solanaRpc("simulateTransaction", [
            p.transactionBase64,
            { encoding: "base64", sigVerify: false, commitment: "confirmed" },
          ]);
          if (!simulation?.value || simulation.value.err)
            throw new AppError(409, "Refund cannot currently simulate.");
          const exact = decodeSwapTransaction(
            p.transactionBase64,
            p.executorAddress,
          );
          const feeQuote = await solanaRpc("getFeeForMessage", [
            exact.messageBytes.toString("base64"),
            { commitment: "confirmed" },
          ]);
          if (
            !Number.isSafeInteger(feeQuote?.value) ||
            BigInt(feeQuote.value) !== BigInt(p.feeLamports)
          )
            throw new AppError(
              409,
              "Refund network fee could not be verified.",
            );
          const key = await executorKeypair();
          if (key.address !== p.executorAddress)
            throw new AppError(503, "Executor identity mismatch.");
          const signed = signExecutorTransaction(
            getTransactionDecoder().decode(
              Buffer.from(p.transactionBase64, "base64"),
            ),
            key,
          );
          await bindExecutionFeeSignature(db, r.id, signed.signature);
          await db.query(
            `UPDATE ${table("execution_budget_requests")} SET status='submitted',signature=$2,signed_transaction=$3,lease_until=NULL WHERE id=$1`,
            [r.id, signed.signature, signed.signedTransaction],
          );
          return null; // Signed bytes commit here; a later pass may admit a broadcast.
        }
        const chain = await solanaRpc("getTransaction", [
          r.signature,
          {
            encoding: "base64",
            commitment: "finalized",
            maxSupportedTransactionVersion: 0,
          },
        ]);
        if (chain?.meta && Array.isArray(chain.transaction)) {
          const payer = r.kind === "topup" ? p.ownerAddress : p.executorAddress;
          if (
            verifySignedSwap(
              r.signed_transaction,
              chain.transaction[0],
              payer,
              decodeSwapTransaction(r.signed_transaction, payer).messageHash,
            ) !== r.signature
          )
            throw new AppError(503, "Reserve receipt mismatch.");
          if (r.kind === "topup" && chain.meta.err === null) {
            const { creditExecutionDeposit } =
              await import("./execution-budget");
            await creditExecutionDeposit(db, {
              accountId: r.account_id,
              scopeId: r.scope_id,
              depositId: r.signature,
              lamports: p.amountLamports,
              ownerAddress: p.ownerAddress,
              executorAddress: p.executorAddress,
            });
          }
          if (r.kind === "refund") {
            if (!Number.isSafeInteger(chain.meta.fee) || chain.meta.fee < 0)
              throw new AppError(503, "Refund fee evidence unavailable.");
            await settleExecutionFee(db, {
              reservationId: r.id,
              signature: r.signature,
              actualFeeLamports: String(chain.meta.fee),
              evidence: { slot: chain.slot, error: chain.meta.err },
            });
            await db.query(
              `UPDATE ${table("execution_budgets")} SET reserved=reserved-$2,refunded=refunded+$3 WHERE scope_id=$1`,
              [
                r.scope_id,
                p.amountLamports,
                chain.meta.err === null ? p.amountLamports : "0",
              ],
            );
          }
          await db.query(
            `UPDATE ${table("execution_budget_requests")} SET status=$2,lease_until=NULL WHERE id=$1`,
            [r.id, chain.meta.err === null ? "confirmed" : "failed"],
          );
          return null;
        }
        const height = await solanaRpc("getBlockHeight", [
          { commitment: "finalized" },
        ]);
        if (
          Number.isSafeInteger(height) &&
          height > p.lastValidBlockHeight &&
          r.kind === "refund" &&
          !r.broadcast_admitted
        ) {
          await releaseUnpublishedRefund(db, r);
          return null;
        }
        await db.query(
          `UPDATE ${table("execution_budget_requests")} SET status='outcome_unknown',lease_until=now()+interval '30 seconds' WHERE id=$1`,
          [r.id],
        );
        if (Number.isSafeInteger(height) && height <= p.lastValidBlockHeight) {
          await db.query(
            `UPDATE ${table("execution_budget_requests")} SET broadcast_admitted=true WHERE id=$1`,
            [r.id],
          );
          return { signature: r.signature, bytes: r.signed_transaction };
        }
        return null;
      });
      // The admission and exact signed bytes are durable before touching sendTransaction.
      if (outgoing) {
        const ack = await solanaRpc("sendTransaction", [
          outgoing.bytes,
          { encoding: "base64", skipPreflight: false, maxRetries: 0 },
        ]);
        if (ack !== outgoing.signature)
          throw new AppError(503, "Network acknowledgement was uncertain.");
      }
    } catch {
      await pool.query(
        `UPDATE ${table("execution_budget_requests")} SET lease_until=now()+interval '30 seconds' WHERE id=$1 AND status IN ('authorized','submitted','outcome_unknown')`,
        [row.id],
      );
    }
  }
}
async function releaseUnpublishedRefund(
  db: import("pg").PoolClient,
  r: {
    id: string;
    scope_id: string;
    kind: string;
    broadcast_admitted: boolean;
    payload: { amountLamports: string };
  },
) {
  if (r.kind !== "refund" || r.broadcast_admitted)
    throw new AppError(
      409,
      "Published refund cannot be released without a receipt.",
    );
  const f = await db.query(
    `SELECT * FROM ${table("execution_fee_reservations")} WHERE id=$1 FOR UPDATE`,
    [r.id],
  );
  if (f.rows[0]?.status !== "reserved")
    throw new AppError(409, "Refund reservation unavailable.");
  await db.query(
    `UPDATE ${table("execution_budgets")} SET reserved=reserved-$2 WHERE scope_id=$1`,
    [
      r.scope_id,
      (BigInt(r.payload.amountLamports) + BigInt(f.rows[0].amount)).toString(),
    ],
  );
  await db.query(
    `UPDATE ${table("execution_fee_reservations")} SET status='released',evidence=$2 WHERE id=$1`,
    [
      r.id,
      JSON.stringify({
        reason: "server-only refund expired before broadcast admission",
      }),
    ],
  );
  await db.query(
    `UPDATE ${table("execution_budget_requests")} SET status='failed',lease_until=NULL WHERE id=$1`,
    [r.id],
  );
}

/** Reconcile every retained signed attempt, including superseded trade retries. */
export async function reconcilePendingExecutionFees(limit = 20) {
  const pending = await pool.query(
    `SELECT r.*,b.account_id,a.execution FROM ${table("execution_fee_reservations")} r JOIN ${table("execution_budgets")} b ON b.scope_id=r.scope_id JOIN LATERAL(SELECT execution FROM ${table("automation_execution_attempts")} WHERE signature=r.signature AND event_type='signed' LIMIT 1) a ON true WHERE r.status='reserved' AND r.kind='trade' AND r.signature IS NOT NULL AND (r.checked_at IS NULL OR r.checked_at<now()-interval '15 seconds') ORDER BY r.checked_at NULLS FIRST,r.created_at LIMIT $1`,
    [limit],
  );
  for (const r of pending.rows) {
    try {
      await lockedState(r.account_id, async (_state, db) => {
        await assertAutomationNetwork();
        await db.query(
          `UPDATE ${table("execution_fee_reservations")} SET checked_at=now() WHERE id=$1`,
          [r.id],
        );
        const chain = await solanaRpc("getTransaction", [
          r.signature,
          {
            encoding: "base64",
            commitment: "finalized",
            maxSupportedTransactionVersion: 0,
          },
        ]);
        if (
          !chain?.meta ||
          !Array.isArray(chain.transaction) ||
          !Number.isSafeInteger(chain.meta.fee) ||
          chain.meta.fee < 0
        )
          return;
        const signed = r.execution.signedTransaction;
        const b = await db.query(
          `SELECT executor_address FROM ${table("execution_budgets")} WHERE scope_id=$1`,
          [r.scope_id],
        );
        const payer = b.rows[0].executor_address;
        if (
          verifySignedSwap(
            signed,
            chain.transaction[0],
            payer,
            decodeSwapTransaction(signed, payer).messageHash,
          ) !== r.signature
        )
          throw new AppError(503, "Fee receipt mismatch.");
        await settleExecutionFee(db, {
          reservationId: r.id,
          signature: r.signature,
          actualFeeLamports: String(chain.meta.fee),
          evidence: { slot: chain.slot, error: chain.meta.err },
        });
      });
    } catch {
      await pool.query(
        `UPDATE ${table("execution_fee_reservations")} SET checked_at=now() WHERE id=$1`,
        [r.id],
      );
    }
  }
}

async function assertRefundTerminal(
  state: import("../core/types").AppState,
  db: import("pg").PoolClient,
  scopeId: string,
  owner: string,
) {
  const [kind, id] = scopeId.split(":");
  if (kind === "graph") {
    const plan = state.plans.find((p) => p.id === id);
    if (!plan || !["completed", "cancelled"].includes(plan.status))
      throw new AppError(
        409,
        "Stop this plan before refunding its execution reserve.",
      );
    const members = await db.query(
      `SELECT runtime FROM ${table("automation_strategies")} WHERE source_plan_id=$1 AND account_id=$2`,
      [id, owner],
    );
    if (
      members.rows.some(
        (row) => row.runtime.pendingIntent || row.runtime.exitRequested,
      )
    )
      throw new AppError(
        409,
        "Wait for this plan’s pending actions before refunding.",
      );
    return;
  }
  if (kind !== "strategy")
    throw new AppError(409, "Invalid execution reserve scope.");
  const q = await db.query(
    `SELECT runtime,definition FROM ${table("automation_strategies")} WHERE id=$1 AND account_id=$2`,
    [id, owner],
  );
  const s = q.rows[0];
  if (
    !s ||
    !["completed", "stopped", "expired"].includes(s.runtime.status) ||
    s.runtime.pendingIntent ||
    s.runtime.exitRequested ||
    (s.runtime.status === "completed" &&
      s.definition.repeat &&
      s.runtime.cycle < s.definition.repeat.maxCycles)
  )
    throw new AppError(
      409,
      "Stop this plan before refunding its execution reserve.",
    );
}
